import { PgDialect } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { initializeTransactionContext } from '../src/utils/db.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import { calculateTemplateSchema, type OrchestrationHandlerOptions } from '../src/utils/orchestration-schema.js'

const dialect = new PgDialect()
const expr = (template: string) => ({ template: `{{${template}}}` })
const call = (uuid: string, fragmentUuid: string, nextBlock: string | null = null, params = {}, extra = {}) => ({ uuid, functionName: 'executeFragment', inputs: { fragmentUuid, params }, outputs: ['result'], nextBlock, ...extra })
function fragment(uuid: string, blocks: unknown[] = [], extra: Record<string, unknown> = {}) {
  return { schemaVersion: 2, uuid, module: 'tasks', fragment: true, params: [], blocks: [{ uuid: 'starter', nextBlock: (blocks[0] as { uuid?: string })?.uuid ?? null }, ...blocks], response: { success: true }, ...extra }
}
function setup(apis: Record<string, unknown>, overrides: OrchestrationHandlerOptions = {}) {
  vi.stubEnv('Lark_DATABASE_URL', 'postgres://mock:mock@localhost/mock')
  const query = vi.fn(async (_statement: Parameters<PgDialect['sqlToQuery']>[0]) => ({ databaseType: 'postgres' as const, rows: [], affectedRows: 1 }))
  const transaction = vi.fn(async (_datasource, run, _options) => run(query))
  const load = vi.fn(async (uuid: string) => apis[uuid])
  const options = {
    context: createExecutionContext({ entrypoint: 'worker', principal: { tenantId: '42', memberId: '7' } }),
    resolveCapabilities: () => ({ blocks: ['executeFragment', 'update', 'read', 'assert', 'probe', 'sendEmail'], modules: ['tasks'], datasources: { Lark: { read: ['tasks'], write: ['tasks'] } } }),
    loadApiJson: load, executeSql: query, executeTransaction: transaction,
    ...overrides,
  }
  return { query, transaction, load, options, run: (params = {}) => executeFragmentCommand({ fragmentUuid: 'root', params }, options) }
}
afterEach(() => vi.unstubAllEnvs())
const update = { uuid: 'write', functionName: 'update', inputs: { datasource: 'Lark', table: 'tasks', fields: { title: 'changed' }, conditions: [{ group: false, fieldName: 'id', fieldValue: '1', conditionType: 'EQ' }] }, nextBlock: null }

describe('v2 per-table write capabilities', () => {
  const transaction = { datasource: 'Lark' }
  const denied = { data: { code: 'RUNTIME_CAPABILITY_DENIED' } }
  const blocks = ['read', 'create', 'update', 'upsert', 'delete', 'cascadeDelete', 'executeFragment']
  const tables = ['tasks', 'audit.events', 'notes', 'links']
  function policy(writeBlocksByTable: Readonly<Record<string, readonly string[]>>, write = tables) {
    return { blocks, modules: ['tasks'], datasources: { Lark: { read: tables, write, writeBlocksByTable } } }
  }
  const target = { datasource: 'Lark', table: 'audit.events' }
  const fields = { id: '1' }
  it.each([
    ['create', { fields, idField: 'id' }, []],
    ['create', { rows: [fields] }, ['update']],
    ['update', { fields, conditions: update.inputs.conditions }, ['create']],
    ['upsert', { fields, idField: 'id', conflictAction: 'doNothing' }, ['create', 'update']],
    ['delete', { conditions: update.inputs.conditions }, ['create', 'cascadeDelete']],
  ] as const)('preflights a forbidden %s in a nested Fragment before any SQL', async (functionName, input, allowed) => {
    const state = setup({
      root: fragment('root', [{ ...update, nextBlock: 'emit' }, call('emit', 'child')], { transaction }),
      child: fragment('child', [{ uuid: 'mutate', functionName, inputs: { ...target, ...input }, nextBlock: null }]),
    }, { resolveCapabilities: () => policy({ 'audit.events': allowed }) })
    await expect(state.run()).rejects.toMatchObject(denied)
    expect(state.transaction).not.toHaveBeenCalled()
    expect(state.query).not.toHaveBeenCalled()
  })
  it('does not create table or module grants, and a missing entry retains the previous write grant', async () => {
    const root = fragment('root', [update], { transaction })
    const direct = { tasks: ['update'] }
    for (const grant of [policy(direct, []), { ...policy(direct), blocks: [] }, policy({ tasks: [] })]) {
      const state = setup({ root }, { resolveCapabilities: () => grant })
      await expect(state.run()).rejects.toMatchObject(denied)
      expect(state.transaction).not.toHaveBeenCalled()
    }
    for (const grant of [policy(direct), policy({ 'audit.events': [] })]) {
      const state = setup({ root }, { resolveCapabilities: () => grant })
      await state.run()
      expect(state.query).toHaveBeenCalledOnce()
    }
    const create = { uuid: 'append', functionName: 'create', inputs: { ...target, rows: [fields] }, nextBlock: null }
    const append = setup({ root: fragment('root', [create], { transaction }) }, {
      resolveCapabilities: () => policy({ 'audit.events': ['create'] }),
    })
    await append.run()
    expect(dialect.sqlToQuery(append.query.mock.calls[0]![0]).sql).toContain('INSERT INTO "audit"."events"')
  })
  it('rechecks the current grant after preflight and before executing a Block', async () => {
    const grant = policy({ tasks: ['update'] })
    const state = setup({ root: fragment('root', [update], { transaction }) }, { resolveCapabilities: () => grant })
    state.transaction.mockImplementationOnce(async (_datasource, run) => {
      grant.datasources.Lark.writeBlocksByTable = { tasks: [] }
      return run(state.query)
    })
    await expect(state.run()).rejects.toMatchObject(denied)
    expect(state.transaction).toHaveBeenCalledOnce()
    expect(state.query).not.toHaveBeenCalled()
  })
  it('keeps normal read and row lock grants independent of the mutation allowlist', async () => {
    const read = { uuid: 'read', functionName: 'read', inputs: { ...target, fields: ['id'] }, nextBlock: 'lock' }
    const locked = { ...read, uuid: 'lock', inputs: { ...read.inputs, lock: 'update' }, nextBlock: null }
    const state = setup({ root: fragment('root', [read, locked], { transaction }) }, { resolveCapabilities: () => policy({ 'audit.events': [] }) })
    await state.run()
    const sql = state.query.mock.calls.map(([q]) => dialect.sqlToQuery(q).sql)
    expect(sql).toHaveLength(2)
    expect(sql[0]).not.toContain('FOR UPDATE')
    expect(sql[1]).toContain('FOR UPDATE')
  })
  const cascade = { uuid: 'remove', functionName: 'cascadeDelete', inputs: {
    datasource: 'Lark', root: { id: 'task', table: 'tasks', keyField: 'id', conditions: update.inputs.conditions },
    relations: [{ id: 'note', table: 'notes', parent: 'task', keyField: 'id', foreignKey: 'task_id' },
      { id: 'link', table: 'links', parent: 'note', keyField: 'id', foreignKey: 'note_id' }],
  }, nextBlock: null }
  it.each(['tasks', 'notes', 'links'])('checks cascadeDelete explicitly for every target including %s', async table => {
    const state = setup({ root: fragment('root', [cascade], { transaction }) }, { resolveCapabilities: () => policy({ [table]: ['delete'] }) })
    await expect(state.run()).rejects.toMatchObject(denied)
    expect(state.transaction).not.toHaveBeenCalled()
  })
  it('requires a static cascade graph but allows an authorized root and descendants', async () => {
    const resolveCapabilities = () => policy({ tasks: ['cascadeDelete'], notes: ['cascadeDelete'], links: ['cascadeDelete'] })
    for (const partial of [{ root: expr('params.dynamic') }, { relations: expr('params.dynamic') },
      { relations: [{ ...cascade.inputs.relations[0], table: expr('params.dynamic') }] }]) {
      const node = { ...cascade, inputs: { ...cascade.inputs, ...partial } }
      const state = setup({ root: fragment('root', [node], { transaction, params: ['dynamic'] }) }, { resolveCapabilities })
      await expect(state.run({ dynamic: [] })).rejects.toMatchObject(denied)
      expect(state.transaction).not.toHaveBeenCalled()
    }
    const state = setup({ root: fragment('root', [cascade], { transaction }) }, { resolveCapabilities })
    await state.run()
    expect(state.query).toHaveBeenCalledOnce()
  })
})

describe('v2 execution contract', () => {
  it('parses only actual template candidates while preserving nested JSON literals and processor results', async () => {
    const value = { ...expr('params.items'), processors: ['canonical_json'] }
    const literals = [null, false, 0, '', '{{params.items}}', { template: null }, { template: 0 }, { nested: [1, 'x'] }]
    const root = fragment('root', [], { params: ['items'], response: { values: [...literals, { nested: [value] }] } })
    const parse = vi.spyOn(calculateTemplateSchema, 'safeParse')
    try {
      expect((await setup({ root }).run({ items: [0, false] })).data).toEqual({ values: [...literals, { nested: ['[0,false]'] }] })
      expect(parse.mock.calls.map(([input]) => input)).toEqual([value])
    } finally {
      parse.mockRestore()
    }
  })
  it('preserves strict candidate errors for malformed processors, extra keys and unknown paths', async () => {
    for (const bad of [{ template: '', processors: [] }, { template: 'x', processors: false },
      { template: 'x', processors: [], extra: true }]) {
      const root = fragment('root', [], { response: { nested: [bad] } })
      await expect(setup({ root }).run()).rejects.toMatchObject({ data: { code: 'PROCESSOR_INVALID_CONFIG' } })
    }
    const root = fragment('root', [update], { transaction: { datasource: 'Lark' }, response: { nested: [expr('blocks.absent.outputs.data')] } })
    const state = setup({ root })
    await expect(state.run()).rejects.toMatchObject({ data: { code: 'TEMPLATE_VARIABLE_NOT_FOUND' } })
    expect(state.transaction).not.toHaveBeenCalled()
  })
  it('grants one exact cross-module call, without a module-wide delegation or implicit iteration', async () => {
    const grant = { callerUuid: 'root', blockUuid: 'handoff', module: 'messages', fragmentUuid: 'child' }
    const target = fragment('child', [], { module: 'messages' })
    const direct = call('handoff', 'child')
    function withGrant(edge: typeof grant, node: unknown = direct, child = target) {
      return setup({ root: fragment('root', [node], { transaction: { datasource: 'Lark' } }), child }, {
        resolveCapabilities: module => ({
          blocks: ['executeFragment'], modules: [module], datasources: { Lark: { read: [], write: [] } },
          additionalFragmentCalls: module === 'tasks' ? [edge] : [],
        }),
      })
    }
    expect((await withGrant(grant).run()).data).toEqual({ success: true })
    for (const key of ['callerUuid', 'blockUuid', 'module', 'fragmentUuid']) {
      const state = withGrant({ ...grant, [key]: 'other' })
      await expect(state.run()).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
      expect(state.transaction).not.toHaveBeenCalled()
    }
    const each = { uuid: 'handoff', type: 'controller', functionName: 'for_each_controller', inputs: {
      fragmentUuid: 'child', items: [1], params: {}, maxItems: 1,
    }, nodes: [{ uuid: 'done', value: 'done', nextBlock: null }] }
    await expect(withGrant(grant, each).run()).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
    const forbidden = fragment('child', [update], { module: 'messages' })
    await expect(withGrant(grant, direct, forbidden).run()).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
  })
  it('reused component contracts validate every node before writes and observe a changed host contract on the next compile', async () => {
    const executor = vi.fn(async () => ({}))
    const probe = (uuid: string, value: unknown, nextBlock: string | null = null) => ({ uuid, functionName: 'probe', inputs: { value }, nextBlock })
    const definition = { executor, allowedOutputs: [], effect: 'pure' as const, inputSchema: z.object({ value: z.string().min(1) }).strict() }
    const rejected = setup({ root: fragment('root', [{ ...update, nextBlock: 'first' }, probe('first', 'valid', 'last'), probe('last', 0)], { transaction: { datasource: 'Lark' } }) }, { blockDefinitions: { probe: definition } })
    await expect(rejected.run()).rejects.toMatchObject({ data: { code: 'API_JSON_INVALID_SCHEMA' } })
    expect(rejected.transaction).not.toHaveBeenCalled(); expect(executor).not.toHaveBeenCalled()
    const state = setup({ root: fragment('root', [probe('first', 'value')]) }, { blockDefinitions: { probe: definition } })
    await state.run(); expect(executor).toHaveBeenCalledTimes(1)
    definition.inputSchema = z.object({ value: z.string().min(10) }).strict()
    await expect(state.run()).rejects.toMatchObject({ data: { code: 'API_JSON_INVALID_SCHEMA' } })
    expect(executor).toHaveBeenCalledTimes(1)
  })
  it('preflights literal text options before writes, allowing only the query to be dynamic', async () => {
    for (const processor of ['text_match', {processor:'text_match',param:{query:'a',mode:expr('params.mode')}}, {processor:'text_match',param:{query:'a',phonetic:'regex'}}, {processor:'array_join',param:{separator:expr('params.query')}}]) {
      const state=setup({root:fragment('root',[update],{params:['input','query','mode'],transaction:{datasource:'Lark'},response:{value:{...expr('params.input'),processors:[processor]}}})})
      await expect(state.run({input:'x',query:'a',mode:'prefix'})).rejects.toMatchObject({data:{code:'PROCESSOR_INVALID_CONFIG'}})
      expect(state.transaction).not.toHaveBeenCalled(); expect(state.query).not.toHaveBeenCalled()
    }
    const root=fragment('root',[],{params:['input','query'],response:{value:{...expr('params.input'),processors:[{processor:'text_match',param:{query:expr('params.query'),mode:'prefix',phonetic:'pinyin_surname'}}]}}})
    expect((await setup({root}).run({input:'单田芳',query:'shan'})).data).toEqual({value:true})
  })
  it('preflights static array_join item budgets before any transaction and supports valid long text',async()=>{
    for(const maxItemCodepoints of [0,10001,1.5,'10000',expr('params.budget')]){
      const state=setup({root:fragment('root',[update],{params:['input','budget'],transaction:{datasource:'Lark'},response:{value:{...expr('params.input'),processors:[{processor:'array_join',param:{maxItemCodepoints}}]}}})})
      await expect(state.run({input:[],budget:10000})).rejects.toMatchObject({data:{code:'PROCESSOR_INVALID_CONFIG'}})
      expect(state.transaction).not.toHaveBeenCalled(); expect(state.query).not.toHaveBeenCalled()
    }
    const root=fragment('root',[],{params:['input'],response:{value:{...expr('params.input'),processors:[{processor:'array_join',param:{separator:'',maxItemCodepoints:10000}}]}}})
    expect((await setup({root}).run({input:['😀'.repeat(10000)]})).data).toEqual({value:'😀'.repeat(10000)})
  })
  it('joins projected string collections in response chains and rejects nonstrings',async()=>{
    for(const processor of ['array_join',{processor:'array_join',param:[]},{processor:'array_join',param:{separator:' / '}}]){
      const root=fragment('root',[],{params:['items'],response:{value:{...expr('params.items'),processors:[{processor:'array_map',param:'/name'},processor]}}})
      expect((await setup({root}).run({items:[{name:'研发'},{name:'平台'}]})).data).toEqual({value: typeof processor==='object'&&!Array.isArray(processor.param)?'研发 / 平台':'研发,平台'})
      await expect(setup({root}).run({items:[{name:'研发'},{name:null}]})).rejects.toMatchObject({data:{code:'PROCESSOR_VALIDATION_FAILED'}})
    }
  })
  it('composes optional response objects through registered string and object Processor forms', async () => {
    for (const processor of ['object_merge', { processor: 'object_merge' }, { processor: 'object_merge', param: [] }]) {
      const root = fragment('root', [], { params: ['parts'], response: { data: { ...expr('params.parts'), processors: [processor] } } })
      expect((await setup({ root }).run({ parts: [{ id: 'item' }, {}, { enabled: false, count: 0 }] })).data).toEqual({ data: { id: 'item', enabled: false, count: 0 } })
      await expect(setup({ root }).run({ parts: [{ id: 'first' }, { id: 'second' }] })).rejects.toMatchObject({ data: { code: 'PROCESSOR_VALIDATION_FAILED' } })
    }
  })
  it('rejects object composition parameters before an earlier transaction or write', async () => {
    for (const param of [null, { overwrite: true }, [true], expr('params.options')]) {
      const state = setup({ root: fragment('root', [update], { params: ['parts', 'options'], transaction: { datasource: 'Lark' }, response: { data: { ...expr('params.parts'), processors: [{ processor: 'object_merge', param }] } } }) })
      await expect(state.run({ parts: [] })).rejects.toMatchObject({ data: { code: 'PROCESSOR_INVALID_CONFIG' } })
      expect(state.transaction).not.toHaveBeenCalled()
      expect(state.query).not.toHaveBeenCalled()
    }
  })
  it('exposes array length without exposing methods or prototype properties', async () => {
    const definition = fragment('root', [], { params: ['items'], response: { count: expr('params.items.length') } })
    expect((await setup({ root: definition }).run({ items: [1, 2, 3] })).data).toEqual({ count: 3 })
    expect((await setup({ root: definition }).run({ items: [] })).data).toEqual({ count: 0 })
    for (const property of ['map', 'constructor', '__proto__']) {
      await expect(setup({ root: { ...definition, response: { value: expr('params.items.' + property) } } }).run({ items: [1] })).rejects.toBeDefined()
    }
  })
  it('shares the transaction and immutable identity through nested module fragments', async () => {
    const child = fragment('child', [update], { response: { tenant: expr('identity.tenantId') } })
    const s = setup({ root: fragment('root', [call('child_call', 'child')], { transaction: { datasource: 'Lark' }, response: { value: expr("blocks.child_call.outputs.result") } }), child })
    const result = await s.run()
    expect(result.data).toEqual({ value: { tenant: '42' } })
    expect(result.configDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(s.transaction).toHaveBeenCalledOnce()
    expect(s.transaction.mock.calls[0][2]).toMatchObject({ rls: true, context: { principal: { tenantId: '42' } } })
    expect(s.query).toHaveBeenCalledOnce()
    expect(s.load.mock.calls.filter(([uuid]) => uuid === 'child')).toHaveLength(1)
  })

  it('preflights every branch and dependency before the first write', async () => {
    const s = setup({ root: fragment('root', [{ ...update, nextBlock: 'late' }, call('late', 'child')], { transaction: { datasource: 'Lark' } }), child: fragment('child', [{ uuid: 'unknown', functionName: 'doesNotExist', inputs: {}, nextBlock: null }]) })
    await expect(s.run()).rejects.toMatchObject({ data: { code: 'BLOCK_UNSUPPORTED_FUNCTION' } })
    expect(s.transaction).not.toHaveBeenCalled()
  })
  it('preflights static CSV budgets before writes and returns a structured candidate with valid budgets', async () => {
    const options = { maxRows: 2000, maxColumns: 20, maxFieldLength: 2000, maxBytes: 2097152 }
    for (const processor of ['csv_parse', { processor: 'csv_parse', param: { ...options, maxRows: expr('params.csv') } }, { processor: 'csv_parse', param: { ...options, maxRows: 10001 } }]) {
      const state = setup({ root: fragment('root', [update], { params: ['csv'], transaction: { datasource: 'Lark' }, response: { candidate: { ...expr('params.csv'), processors: [processor] } } }) })
      await expect(state.run({ csv: 'a\nx' })).rejects.toMatchObject({ data: { code: 'PROCESSOR_INVALID_CONFIG' } })
      expect(state.transaction).not.toHaveBeenCalled()
    }
    const state = setup({ root: fragment('root', [], { params: ['csv'], response: { candidate: { ...expr('params.csv'), processors: [{ processor: 'csv_parse', param: options }] } } }) })
    expect((await state.run({ csv: 'a\n001' })).data).toEqual({ candidate: { headers: ['a'], rows: [{ row: 1, line: 2, values: { a: '001' } }] } })
  })
  it('rejects malformed array projections before an earlier write and resolves valid projection templates', async () => {
    const malformed = { ...expr('params.items'), processors: [{ processor: 'array_map', param: { fields: { x: { pointer: '/a', constant: 0 } } } }] }
    const state = setup({ root: fragment('root', [update], { params: ['items'], transaction: { datasource: 'Lark' }, response: { rows: malformed } }) })
    await expect(state.run({ items: [] })).rejects.toMatchObject({ data: { code: 'PROCESSOR_INVALID_CONFIG' } })
    expect(state.transaction).not.toHaveBeenCalled()
    const valid = { ...expr('params.items'), processors: [{ processor: 'array_map', param: { fields: { x: { pointer: expr('params.pointer') }, kind: { constant: expr('params.kind') } } } }] }
    expect((await setup({ root: fragment('root', [], { params: ['items', 'pointer', 'kind'], response: { rows: valid } }) }).run({ items: [{ a: false }], pointer: '/a', kind: 'member' })).data).toEqual({ rows: [{ x: false, kind: 'member' }] })
  })

  it('rejects ambiguous aggregate outputs and malformed filters before an earlier write', async () => {
    const aggregate = { uuid: 'totals', functionName: 'aggregate', inputs: { datasource: 'Lark', table: 'tasks', metrics: [{ operation: 'sum', field: 'amount', as: 'total' }], groupBy: ['total'] }, outputs: ['datas'], nextBlock: null }
    const capabilities = () => ({ blocks: ['update', 'aggregate'], modules: ['tasks'], datasources: { Lark: { read: ['tasks'], write: ['tasks'] } } })
    for (const inputs of [aggregate.inputs, { ...aggregate.inputs, groupBy: [], conditions: [{ group: false, fieldName: 'id', conditionType: 'INVALID', fieldValue: '1' }] }]) {
      const state = setup({ root: fragment('root', [{ ...update, nextBlock: 'totals' }, { ...aggregate, inputs }], { transaction: { datasource: 'Lark' } }) }, { resolveCapabilities: capabilities })
      await expect(state.run()).rejects.toMatchObject({ data: { code: 'API_JSON_INVALID_SCHEMA' } })
      expect(state.transaction).not.toHaveBeenCalled()
      expect(state.query).not.toHaveBeenCalled()
    }
  })

  it('authorizes nested aggregate tables before an earlier write, including untaken dependencies', async () => {
    const exists = [{ table: 'members', localFields: ['tenant_id', 'member_id'], foreignFields: ['tenant_id', 'id'],
      exists: [{ table: 'private_accounts', localFields: ['id'], foreignFields: ['member_id'] }] }]
    const aggregate = { uuid: 'totals', functionName: 'aggregate', inputs: { datasource: 'Lark', table: 'tasks', metrics: [{ operation: 'count', as: 'total' }], exists }, outputs: ['datas'], nextBlock: null }
    const state = setup({ root: fragment('root', [{ ...update, nextBlock: 'totals' }, aggregate], { transaction: { datasource: 'Lark' } }) }, {
      resolveCapabilities: () => ({ blocks: ['update', 'aggregate'], modules: ['tasks'], datasources: { Lark: { read: ['tasks', 'members'], write: ['tasks'] } } }),
    })
    await expect(state.run()).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
    expect(state.transaction).not.toHaveBeenCalled()
    expect(state.query).not.toHaveBeenCalled()
  })

  it('rejects dependency cycles, external side effects and RLS opt-out before opening a transaction', async () => {
    for (const [apis, code] of [
      [{ root: fragment('root', [call('cycle', 'root')]) }, 'FRAGMENT_CYCLE'],
      [{ root: fragment('root', [{ uuid: 'email', functionName: 'sendEmail', inputs: {}, nextBlock: null }], { transaction: { datasource: 'Lark', retries: 2 } }) }, 'TRANSACTION_SIDE_EFFECT_FORBIDDEN'],
      [{ root: fragment('root', [], { transaction: { datasource: 'Lark', rls: false } }) }, 'RUNTIME_CAPABILITY_DENIED'],
    ] as const) {
      const s = setup(apis)
      await expect(s.run()).rejects.toMatchObject({ data: { code } })
      expect(s.transaction).not.toHaveBeenCalled()
    }
  })

  it('recovers an explicit savepoint before taking its error branch', async () => {
    const s = setup({
      root: fragment('root', [call('attempt', 'child', null, {}, { errorNextBlock: 'after' }), { ...update, uuid: 'after' }], { transaction: { datasource: 'Lark' }, response: { error: expr('error.code') } }),
      child: fragment('child', [{ uuid: 'fail', functionName: 'assert', inputs: { condition: false, code: 'BLOCK_UNIQUE_CONFLICT', message: 'duplicate' }, nextBlock: null }], { transaction: { datasource: 'Lark', mode: 'savepoint' } }),
    })
    expect((await s.run()).data).toEqual({ error: 'BLOCK_UNIQUE_CONFLICT' })
    expect(s.query.mock.calls.map(([q]) => dialect.sqlToQuery(q).sql)).toEqual([
      'SAVEPOINT mokelay_sp_1', 'ROLLBACK TO SAVEPOINT mokelay_sp_1', 'RELEASE SAVEPOINT mokelay_sp_1', expect.stringContaining('UPDATE'),
    ])
  })

  it('does not swallow failures from joined transactions', async () => {
    const s = setup({ root: fragment('root', [call('attempt', 'child', null, {}, { errorNextBlock: 'after' }), { ...update, uuid: 'after' }], { transaction: { datasource: 'Lark' } }), child: fragment('child', [{ uuid: 'fail', functionName: 'assert', inputs: { condition: false, code: 'BLOCK_UNIQUE_CONFLICT', message: 'duplicate' }, nextBlock: null }]) })
    await expect(s.run()).rejects.toMatchObject({ data: { code: 'BLOCK_UNIQUE_CONFLICT' } })
    expect(s.query).not.toHaveBeenCalled()
  })

  it('isolates each bounded sequential iteration and passes item/index explicitly', async () => {
    const controller = { uuid: 'each', type: 'controller', functionName: 'for_each_controller', inputs: { fragmentUuid: 'child', items: [10, 20], params: { item: expr('iteration.item'), index: expr('iteration.index') }, maxItems: 2 }, nodes: [{ uuid: 'done', value: 'done', nextBlock: null }] }
    const s = setup({ root: fragment('root', [controller], { response: { results: expr('blocks.each.outputs.results') } }), child: fragment('child', [], { params: ['item', 'index'], response: { item: expr('params.item'), index: expr('params.index'), tenant: expr('identity.tenantId') } }) })
    expect((await s.run()).data).toEqual({ results: [{ item: 10, index: 0, tenant: '42' }, { item: 20, index: 1, tenant: '42' }] })
    controller.inputs.items.push(30)
    await expect(s.run()).rejects.toMatchObject({ data: { code: 'RUNTIME_LIMIT_EXCEEDED' } })
  })

  it('binds iteration parameters from parent outputs while keeping child block scopes empty', async () => {
    const each = { uuid: 'each', type: 'controller', functionName: 'for_each_controller', inputs: { fragmentUuid: 'child', items: [10, 20], params: { item: expr('iteration.item'), parent: expr('blocks.seed.outputs.result.value') }, maxItems: 2 }, nodes: [{ uuid: 'done', value: 'done', nextBlock: null }] }
    const s = setup({ root: fragment('root', [call('seed', 'seed', 'each'), each], { response: { results: expr('blocks.each.outputs.results'), parent: expr('blocks.seed.outputs.result.value') } }),
      seed: fragment('seed', [], { response: { value: 42 } }), child: fragment('child', [], { params: ['item', 'parent'], response: { item: expr('params.item'), parent: expr('params.parent'), scope: expr('blocks') } }) })
    expect((await s.run()).data).toEqual({ parent: 42, results: [{ item: 10, parent: 42, scope: {} }, { item: 20, parent: 42, scope: {} }] })
  })

  it('does not read client identity and enforces tenant/table capabilities', async () => {
    const s = setup({ root: fragment('root', [update], { params: ['tenantId'], transaction: { datasource: 'Lark' }, response: { tenant: expr('identity.tenantId') } }) })
    expect((await s.run({ tenantId: '999' })).data).toEqual({ tenant: '42' })
    const denied = setup({ root: fragment('root', [{ ...update, inputs: { ...update.inputs, table: 'other_module' } }], { transaction: { datasource: 'Lark' } }) })
    await expect(denied.run()).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
    expect(denied.transaction).not.toHaveBeenCalled()
  })

  it('requires a strict boolean and checks cancellation/deadline before execution', async () => {
    const root = fragment('root', [{ uuid: 'if', type: 'controller', functionName: 'if_controller', inputs: { value: 'true' }, nodes: [{ uuid: 'yes', value: true, nextBlock: null }, { uuid: 'no', value: false, nextBlock: null }] }])
    await expect(setup({ root }).run()).rejects.toMatchObject({ data: { code: 'CONTROLLER_INVALID_INPUTS' } })
    for (const context of [createExecutionContext({ deadline: 1 }), createExecutionContext({ signal: AbortSignal.abort() })]) {
      await expect(setup({ root }, { context }).run()).rejects.toMatchObject({ data: { code: expect.stringMatching(/^RUNTIME_(DEADLINE_EXCEEDED|CANCELLED)$/) } })
    }
  })

  it('sets all RLS and timeout GUCs transaction-locally using bound values', async () => {
    const query = vi.fn(async () => ({ databaseType: 'postgres' as const, rows: [] }))
    await initializeTransactionContext(query, { rls: true, context: createExecutionContext({ principal: { tenantId: '42', memberId: '7' } }) })
    const sql = query.mock.calls.map(([q]) => dialect.sqlToQuery(q))
    expect(sql.slice(0, 11).map(q => q.params)).toEqual([
      ['app.tenant_id', '42'], ['app.member_id', '7'], ['app.member_public_id', ''], ['app.account_id', ''], ['app.session_id', ''], ['app.data_scope', ''],
      ['app.auth_flow_scope', ''], ['app.worker_scope', ''], ['app.service_scope', ''], ['app.staff_scope', ''], ['app.operator_scope', ''],
    ])
    expect(sql[0].sql).toContain('set_config($1, $2, true)')
    expect(sql[0].sql).toContain('true)')
    expect(sql[11].sql).toContain('statement_timeout')
    await expect(initializeTransactionContext(query, { rls: true })).rejects.toMatchObject({ data: { code: 'RUNTIME_CONTEXT_INVALID' } })
  })
})

describe('host-approved pre-auth Fragment routing', () => {
  function routed(childBlocks: unknown[] = [], childOptions = {}, rootOptions = {}) {
    const probe = { uuid: 'probe', functionName: 'probe', inputs: {}, outputs: ['tenant', 'principal'], nextBlock: null }
    const apis = {
      root: fragment('root', [call('routed', 'child', 'probe', {}, { inputs: { fragmentUuid: 'child', params: {}, routing: { fragmentUuid: 'route', params: {} } } }), probe], {
        transaction: { datasource: 'Lark' }, response: { child: expr('blocks.routed.outputs.result'), parentTenant: expr('blocks.probe.outputs.tenant') }, ...rootOptions }),
      route: fragment('route', [], { response: { tenantId: '7' } }),
      child: fragment('child', childBlocks.length ? childBlocks : [{ ...probe }], { response: { tenant: expr('blocks.probe.outputs.tenant'), principal: expr('blocks.probe.outputs.principal') }, ...childOptions }),
    }
    const policy = { blocks: ['executeFragment', 'probe', 'assert', 'update'], modules: ['tasks'], routingFragments: ['route'], datasources: { Lark: { read: ['tasks'], write: ['tasks'] } } }
    const s = setup(apis, { context: createExecutionContext({ databaseScope: { authFlow: 'pre_auth', routingTenantId: '3' } }), resolveCapabilities: () => policy,
      blockDefinitions: { probe: { allowedOutputs: ['tenant', 'principal'], effect: 'read', executor: async ({ execution }) => ({ tenant: execution?.databaseScope?.routingTenantId ?? null, principal: execution?.principal ?? null }) } } })
    return { ...s, apis, policy }
  }
  it('changes only the child RLS partition and restores the parent on the same transaction', async () => {
    const s = routed();expect((await s.run()).data).toEqual({ child: { tenant: '7', principal: null }, parentTenant: '3' })
    expect(s.transaction).toHaveBeenCalledOnce()
    const settings = s.query.mock.calls.map(([q]) => dialect.sqlToQuery(q)).filter(q => q.params[0] === 'app.tenant_id').map(q => q.params[1])
    expect(settings).toEqual(['7', '3'])
  })
  it('restores the parent partition after explicit SAVEPOINT recovery', async () => {
    const s = routed([{ uuid: 'fail', functionName: 'assert', inputs: { condition: false, code: 'BLOCK_UNIQUE_CONFLICT', message: 'duplicate' }, nextBlock: null }], { transaction: { datasource: 'Lark', mode: 'savepoint' }, response: { unreachable: true } }, { response: { tenant: expr('blocks.probe.outputs.tenant') } })
    ;(s.apis.root.blocks as any[])[1].errorNextBlock = 'probe'
    expect((await s.run()).data).toEqual({ tenant: '3' })
    const queries = s.query.mock.calls.map(([q]) => dialect.sqlToQuery(q))
    expect(queries.some(q=>q.sql==='ROLLBACK TO SAVEPOINT mokelay_sp_1')).toBe(true)
    expect(queries.filter(q=>q.params[0]==='app.tenant_id').map(q=>q.params[1])).toEqual(['7','3'])
  })
  it('rejects unapproved, mutating or cyclic routers before opening a transaction', async () => {
    for (const mode of ['unapproved','write','cycle']) {
      const s = routed()
      if (mode === 'unapproved') s.policy.routingFragments = []
      if (mode === 'write') s.apis.route = fragment('route', [update], { response: { tenantId: '7' } })
      if (mode === 'cycle') s.apis.route = fragment('route', [call('child','child')], { response: { tenantId: '7' } })
      await expect(s.run()).rejects.toBeDefined();expect(s.transaction).not.toHaveBeenCalled()
    }
  })
  it('cannot change an authenticated principal and cannot reset the shared node budget', async () => {
    const s = routed();s.options.context = createExecutionContext({ principal: { tenantId:'3' }, databaseScope:{authFlow:'pre_auth'} })
    await expect(executeFragmentCommand({fragmentUuid:'root',params:{}},s.options)).rejects.toMatchObject({data:{code:'RUNTIME_CONTEXT_INVALID'}})
    const limited = routed();const blocks = limited.apis.root.blocks as any[];blocks[2].nextBlock = 'again0';for(let i=0;i<4;i++)blocks.push({ ...blocks[1], uuid: 'again'+i, nextBlock: i===3?null:'again'+(i+1) });await expect(executeFragmentCommand({fragmentUuid:'root',params:{}},{...limited.options,limits:{maxSteps:10}})).rejects.toMatchObject({data:{code:'RUNTIME_LIMIT_EXCEEDED'}})
  })
})

it('rejects invalid nested SQL conditions before earlier writes or transactions, while accepting value templates', async()=>{
 const read=(conditions:unknown)=>({uuid:'later',functionName:'read',inputs:{datasource:'Lark',table:'tasks',fields:['id'],conditions},outputs:['data'],nextBlock:null})
 for(const conditions of [[{group:false,fieldName:'id',fieldValue:null,conditionType:'ISNOTNULL'}],[{group:true,groupType:'OR',groups:[]}],[{group:true,groupType:'OR',groups:[{group:false,fieldName:'id',conditionType:'EQ'}]}]]){
  const s=setup({root:fragment('root',[{...update,nextBlock:'later'},read(conditions)],{transaction:{datasource:'Lark'}})})
  await expect(s.run()).rejects.toMatchObject({data:{code:'API_JSON_INVALID_SCHEMA'}});expect(s.transaction).not.toHaveBeenCalled();expect(s.query).not.toHaveBeenCalled()
 }
 const s=setup({root:fragment('root',[read([{group:false,fieldName:'id',conditionType:'EQ',fieldValue:expr('identity.tenantId')}])],{transaction:{datasource:'Lark'}})})
 expect((await s.run()).data).toEqual({success:true})
})
it('shares the password-work budget across nested Fragment params, response templates and iterations',async()=>{
 const child=fragment('child',[],{params:[{key:'hash',processors:[{processor:'hash_check',param:['fake','test']}]}],response:{matched:expr('params.hash')}})
 const root=fragment('root',[call('one','child','two',{hash:'not-a-hash'}),call('two','child',null,{hash:'not-a-hash'})])
 await expect(setup({root,child},{limits:{maxPasswordHashes:1}}).run()).rejects.toMatchObject({data:{code:'RUNTIME_LIMIT_EXCEEDED'}})
 expect((await setup({root,child},{limits:{maxPasswordHashes:2}}).run()).data).toEqual({success:true})
 const loop=fragment('root',[{uuid:'each',type:'controller',functionName:'for_each_controller',inputs:{items:['x','y'],fragmentUuid:'child',params:{hash:expr('iteration.item')}},nodes:[{uuid:'done',value:'done',nextBlock:null}]}])
 await expect(setup({root:loop,child},{limits:{maxPasswordHashes:1}}).run()).rejects.toMatchObject({data:{code:'RUNTIME_LIMIT_EXCEEDED'}})
 const response=fragment('root',[],{response:{matched:{template:'bad',processors:[{processor:'hash_check',param:['fake','test']},{processor:'hash_make'}]}}})
 await expect(setup({root:response},{limits:{maxPasswordHashes:1}}).run()).rejects.toMatchObject({data:{code:'RUNTIME_LIMIT_EXCEEDED'}})
})


it('preflights malformed framework assertions before an earlier write or transaction opens', async () => {
  for (const inputs of [
    { condition: true, code: 'INTERNAL_ERROR' },
    { condition: 'true', code: 'INTERNAL_ERROR', message: 'failure' },
    { condition: true, code: 'INTERNAL_ERROR', message: 'failure', statusCode: 200 },
  ]) {
    const s = setup({ root: fragment('root', [{ ...update, nextBlock: 'check' }, { uuid: 'check', functionName: 'assert', inputs, nextBlock: null }], { transaction: { datasource: 'Lark' } }) })
    await expect(s.run()).rejects.toMatchObject({ data: { code: 'API_JSON_INVALID_SCHEMA' } })
    expect(s.transaction).not.toHaveBeenCalled(); expect(s.query).not.toHaveBeenCalled()
  }
})

it('preflights declared iteration budgets even for an empty collection after a write', async () => {
  const loop = { uuid: 'each', type: 'controller', functionName: 'for_each_controller', inputs: { items: [], fragmentUuid: 'child', params: {}, maxItems: 513 }, nodes: [{ uuid: 'done', value: 'done', nextBlock: null }] }
  const s = setup({ root: fragment('root', [{ ...update, nextBlock: 'each' }, loop], { transaction: { datasource: 'Lark' } }), child: fragment('child') }, { limits: { maxItems: 512 } })
  await expect(s.run()).rejects.toMatchObject({ data: { code: 'CONTROLLER_INVALID_INPUTS' } })
  expect(s.transaction).not.toHaveBeenCalled(); expect(s.query).not.toHaveBeenCalled()
})

it('keeps optional v2 values absent in canonical commands while retaining explicit null, false, zero and defaults', async () => {
 const config = fragment('root', [], {params:[{key:'missing'},{key:'null'},{key:'false'},{key:'zero'},{key:'default',processors:[{processor:'default_value',param:[false,'missing']}]}],response:{canonical:{template:'{{params}}',processors:['canonical_json']}}})
 const result = await setup({root:config}).run({null:null,false:false,zero:0})
 expect(result.data).toEqual({canonical:'{"default":false,"false":false,"null":null,"zero":0}'})
})

it('allows an explicit leading default to consume a missing template leaf without hiding invalid parents or unsafe paths', async () => {
 const response = {value:{template:'{{params.input.optional}}',processors:[{processor:'default_value',param:['fallback','missing']}]}}
 const config = fragment('root', [], {params:['input'],response})
 for (const [input, value] of [[{},'fallback'],[{optional:null},null],[{optional:false},false],[{optional:0},0],[{optional:''},'']] as const) {
  expect((await setup({root:config}).run({input})).data).toEqual({value})
 }
 for (const path of ['params.absent.optional','params.input.__proto__','params.input.constructor']) {
  await expect(setup({root:{...config,response:{value:{...response.value,template:'{{'+path+'}}'}}}}).run({input:{}})).rejects.toBeDefined()
 }
 await expect(setup({root:{...config,response:{value:{template:'{{params.input.optional}}'}}}}).run({input:{}})).rejects.toMatchObject({data:{code:'TEMPLATE_VARIABLE_NOT_FOUND'}})
})

it('preflights integer representation before a prior write and resolves exact dynamic int64 addends',async()=>{
 for(const processor of ['integer_add',{processor:'integer_add',param:{representation:'int64',addend:1}},{processor:'integer_add',param:{representation:'int64',addend:'01'}}]){
  const s=setup({root:fragment('root',[update],{params:['seq'],transaction:{datasource:'Lark'},response:{seq:{...expr('params.seq'),processors:[processor]}}})});
  await expect(s.run({seq:'9007199254740992'})).rejects.toMatchObject({data:{code:'PROCESSOR_INVALID_CONFIG'}});expect(s.transaction).not.toHaveBeenCalled();
 }
 const s=setup({root:fragment('root',[],{params:['seq','delta'],response:{seq:{...expr('params.seq'),processors:[{processor:'integer_add',param:{representation:'int64',addend:expr('params.delta')}}]}}})});
 expect((await s.run({seq:'9007199254740992',delta:'1'})).data).toEqual({seq:'9007199254740993'});
})

it('preflights local-date mode and resolves a trusted dynamic IANA zone before writes',async()=>{
 for(const param of [{format:'local_date',timeZone:'Invalid/Zone'},{format:'local_date',timeZone:'UTC',floorSeconds:60},{precision:'invalid'},{format:'local_date',timeZone:'UTC',precision:'microsecond'}]){
  const s=setup({root:fragment('root',[update],{params:['instant'],transaction:{datasource:'Lark'},response:{date:{...expr('params.instant'),processors:[{processor:'datetime_normalize',param}]}}})});
  await expect(s.run({instant:'2026-03-09T03:30:00Z'})).rejects.toMatchObject({data:{code:'PROCESSOR_INVALID_CONFIG'}});expect(s.transaction).not.toHaveBeenCalled();
 }
 const s=setup({root:fragment('root',[],{params:['instant','zone'],response:{date:{...expr('params.instant'),processors:[{processor:'datetime_normalize',param:{format:'local_date',timeZone:expr('params.zone')}}]}}})});
 expect((await s.run({instant:'2026-03-09T03:30:00Z',zone:'America/New_York'})).data).toEqual({date:'2026-03-08'});
})

it('preflights recurrence budgets before writes and resolves resumable window templates',async()=>{
 for(const processor of ['recurrence_expand',{processor:'recurrence_expand',param:{invalidDay:'skip',maxPeriods:2001}},{processor:'recurrence_expand',param:{invalidDay:'skip',limit:expr('params.limit')}}]){
  const s=setup({root:fragment('root',[update],{params:['rule','limit'],transaction:{datasource:'Lark'},response:{page:{...expr('params.rule'),processors:[processor]}}})});
  await expect(s.run({rule:{}})).rejects.toMatchObject({data:{code:'PROCESSOR_INVALID_CONFIG'}});expect(s.transaction).not.toHaveBeenCalled();
 }
 const s=setup({root:fragment('root',[],{params:['rule','from'],response:{page:{...expr('params.rule'),processors:[{processor:'recurrence_expand',param:{invalidDay:'skip',from:expr('params.from'),limit:1}}]}}})});
 const result=await s.run({rule:{anchor:'2026-01-01',timeZone:'UTC',frequency:'daily',interval:1,count:4},from:'2026-01-03'});
 expect(result.data).toMatchObject({page:{items:[{date:'2026-01-03',ordinal:3}],exhausted:false,nextCursor:{period:3,ordinal:3}}});
})

it('preflights exact time-range options before writes and resolves a declared new end', async () => {
  for (const processor of ['time_range', { processor: 'time_range', param: { operation: 'shift_end', end: '2026-02-30' } }]) {
    const s = setup({ root: fragment('root', [update], { params: ['range'], transaction: { datasource: 'Lark' }, response: { shifted: { ...expr('params.range'), processors: [processor] } } }) })
    await expect(s.run({range:{}})).rejects.toMatchObject({ data: { code: 'PROCESSOR_INVALID_CONFIG' } })
    expect(s.transaction).not.toHaveBeenCalled()
  }
  const s = setup({ root: fragment('root', [], { params: ['range', 'end'], response: { shifted: { ...expr('params.range'), processors: [{ processor: 'time_range', param: { operation: 'shift_end', end: expr('params.end') } }] } } }) })
  expect((await s.run({range:{kind:'date',start:'2024-02-28',end:'2024-03-01'},end:'2026-03-01'})).data).toEqual({shifted:{kind:'date',start:'2026-02-27',end:'2026-03-01'}})
})
