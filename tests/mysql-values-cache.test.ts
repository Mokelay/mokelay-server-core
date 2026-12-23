import { afterEach, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { inheritMysqlMetadataCache, mysqlColumns, mysqlConditions, mysqlFields } from '../src/utils/blocks/mysql-values.js'
import { executeUpdateBlock } from '../src/utils/blocks/update.js'
import { registerMysqlRuntime } from '../src/utils/mysql-runtime.js'
import { useDatasourceConnection } from '../src/utils/db.js'
import type { BlockExecutorInput, OrchestrationCondition, SqlExecutor } from '../src/utils/orchestration-schema.js'

// All logical datasource lookups would select the same default Web pool. The
// actual executors below represent independent, column-restricted DB roles.
vi.mock('../src/utils/db.js', () => ({ useDatasourceConnection: vi.fn(() => defaultWebPool) }))
const defaultWebPool = {}
const dialect = new MySqlDialect()
const disposers: (() => void)[] = []
afterEach(() => { for (const dispose of disposers.splice(0)) dispose(); vi.clearAllMocks() })
const column = (name: string, type: string) => ({ name, type, defaultValue: null, extra: '' })
const iso = '2026-12-04T00:00:00.987654+08:00'
const utc = '2026-12-03 16:00:00.987654'
function configure(name: string, physical = 'restricted_views') {
  disposers.push(registerMysqlRuntime(name, { isolation: 'guarded-views', schemaMappings: { app: physical } }))
}
function metadata(columns: ReturnType<typeof column>[]) {
  const calls = vi.fn(async (_query: SQL) => ({ databaseType: 'mysql' as const, rows: columns }))
  return { calls, execute: calls as SqlExecutor }
}

const filter = (fieldName: string, fieldValue: unknown): OrchestrationCondition =>
  ({ group: false, fieldName, fieldValue, conditionType: Array.isArray(fieldValue) ? 'IN' : 'EQ' })

it('skips both base and joined metadata for ID, text, binary, null and nested string-list filters', async () => {
  const datasource = 'MetadataIds'
  configure(datasource)
  const host = metadata([column('at', 'datetime'), column('value', 'json')])
  const inputs = { datasource, table: 'app.rows', relations: [{ table: 'app.users', alias: 'u' }] }
  const conditions: OrchestrationCondition[] = [
    filter('id', '9223372036854775807'), filter('u.key', Buffer.from('key')),
    { group: true, groupType: 'OR', groups: [
      filter('u.id', ['1', '2']), filter('at', '2026-12-04 00:00:00.123456'),
      filter('value', null), filter('value', 'false'), filter('value', { nested: 123 }),
    ] },
  ]
  expect(await mysqlConditions([], inputs, host.execute)).toEqual([])
  expect(await mysqlConditions(conditions, inputs, host.execute)).toEqual(conditions)
  expect(host.calls).not.toHaveBeenCalled()
  // An earlier fast path must not install an empty type map.
  expect(await mysqlConditions([filter('at', iso)], inputs, host.execute)).toEqual([filter('at', utc)])
  expect(host.calls).toHaveBeenCalledTimes(2)
})

it.each([
  ['boolean', 'json', false, 'false'],
  ['number', 'json', 0, '0'],
  ['date', 'datetime', new Date('2026-12-04T00:00:00.123Z'), '2026-12-04 00:00:00.123'],
  ['timestamp with offset', 'timestamp', iso, utc],
  ['timestamp with a space', 'datetime', '2026-12-04 00:00:00.2-03:00', '2026-12-04 03:00:00.200000'],
  ['timestamp as text', 'varchar', iso, iso],
] as const)('resolves %s metadata even when only a joined nested IN filter needs it', async (_label, type, value, expected) => {
  const datasource = 'MetadataNested'
  configure(datasource)
  const inputs = { datasource, table: 'app.rows', relations: [{ table: 'app.users', alias: 'u' }] }
  const execute = vi.fn(async (query: SQL) => ({ databaseType: 'mysql' as const,
    rows: [column('value', dialect.sqlToQuery(query).params[1] === 'users' ? type : 'varchar')] }))
  const nested = (item: unknown): OrchestrationCondition[] => [
    filter('id', '42'), { group: true, groupType: 'AND', groups: [
      { group: true, groupType: 'OR', groups: [filter('u.value', ['plain', item])] },
    ] },
  ]
  const original = nested(value)
  expect(await mysqlConditions(original, inputs, execute as SqlExecutor)).toEqual(nested(expected))
  expect(original).toEqual(nested(value))
  expect(execute).toHaveBeenCalledTimes(2)
})

it('still rejects invalid typed dates and non-finite JSON values without rejecting ordinary text', async () => {
  const datasource = 'MetadataInvalid', table = 'app.rows'
  configure(datasource)
  const host = metadata([column('at', 'timestamp'), column('value', 'json'), column('text_value', 'varchar')])
  const invalid = '2026-13-01T00:00:00Z'
  for (const leaf of [filter('at', invalid), filter('value', [NaN]), filter('value', Infinity)]) {
    await expect(mysqlConditions([leaf], { datasource, table }, host.execute))
      .rejects.toMatchObject({ data: { code: 'BLOCK_INVALID_FIELDS' } })
  }
  const text = [filter('text_value', invalid)]
  expect(await mysqlConditions(text, { datasource, table }, host.execute)).toEqual(text)
  expect(host.calls).toHaveBeenCalledOnce()
})

it.each(['operator-first', 'worker-first'])('isolates actual executor metadata from a common datasource pool (%s)', async order => {
  const datasource = 'MetadataRoles', table = 'app.rows_' + order.replaceAll('-', '_')
  configure(datasource)
  const operator = metadata([column('id', 'bigint')])
  const worker = metadata([column('id', 'bigint'), column('updated_at', 'datetime'), column('text_value', 'varchar')])
  if (order === 'operator-first') await mysqlColumns(datasource, table, operator.execute)
  const fields = await mysqlFields({ updated_at: iso, text_value: iso }, { datasource, table }, worker.execute)
  expect(fields).toEqual({ updated_at: utc, text_value: iso })
  expect(await mysqlColumns(datasource, table, operator.execute)).toEqual([column('id', 'bigint')])
  expect(worker.calls).toHaveBeenCalledOnce()
  expect(operator.calls).toHaveBeenCalledOnce()
})

it('deduplicates concurrent metadata requests only for the same executor and table', async () => {
  let release!: () => void
  const gate = new Promise<void>(done => { release = done })
  const calls = vi.fn(async () => { await gate; return { databaseType: 'mysql' as const, rows: [column('id', 'bigint')] } })
  const execute = calls as SqlExecutor
  const pending = [mysqlColumns('Parallel', 'rows_parallel', execute), mysqlColumns('Parallel', 'rows_parallel', execute)]
  expect(calls).toHaveBeenCalledOnce(); release()
  expect(await Promise.all(pending)).toEqual([[column('id', 'bigint')], [column('id', 'bigint')]])
  await mysqlColumns('Parallel', 'rows_parallel', execute); expect(calls).toHaveBeenCalledOnce()
})

it('evicts rejected metadata without poisoning another executor or retaining failed results', async () => {
  const failure = new Error('Controlled metadata permission failure')
  const calls = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue({ databaseType: 'mysql', rows: [column('updated_at', 'datetime')] })
  const execute = calls as SqlExecutor, other = metadata([column('id', 'bigint')])
  await expect(mysqlColumns('Retry', 'rows_retry', execute)).rejects.toBe(failure)
  expect(await mysqlColumns('Retry', 'rows_retry', other.execute)).toEqual([column('id', 'bigint')])
  expect(await mysqlColumns('Retry', 'rows_retry', execute)).toEqual([column('updated_at', 'datetime')])
  expect(calls).toHaveBeenCalledTimes(2); expect(other.calls).toHaveBeenCalledOnce()
})

it('keeps datasource and physical schema identity in a shared executor cache', async () => {
  configure('MetadataA', 'runtime_a'); configure('MetadataB', 'runtime_b')
  const calls = vi.fn(async (query: SQL) => ({ databaseType: 'mysql' as const,
    rows: [column('value', dialect.sqlToQuery(query).params[0] === 'runtime_a' ? 'datetime' : 'varchar')] }))
  const execute = calls as SqlExecutor
  expect(await mysqlFields({ value: iso }, { datasource: 'MetadataA', table: 'app.rows' }, execute)).toEqual({ value: utc })
  expect(await mysqlFields({ value: iso }, { datasource: 'MetadataB', table: 'app.rows' }, execute)).toEqual({ value: iso })
  expect(calls).toHaveBeenCalledTimes(2)
})

it('binds exact microseconds for update fields and temporal conditions after a restricted reader', async () => {
  const datasource = 'MetadataUpdate', table = 'app.rows_update'; configure(datasource)
  await mysqlColumns(datasource, table, metadata([column('id', 'bigint')]).execute)
  const statements: ReturnType<MySqlDialect['sqlToQuery']>[] = []
  const calls = vi.fn(async (query: SQL) => {
    const compiled = dialect.sqlToQuery(query)
    if (compiled.sql.includes('information_schema.COLUMNS')) return { databaseType: 'mysql' as const, rows: [column('updated_at', 'datetime'), column('text_value', 'varchar'), column('id', 'bigint')] }
    statements.push(compiled); return { databaseType: 'mysql' as const, rows: [], affectedRows: 1 }
  })
  const execute = calls as SqlExecutor
  const conditions = [{ group: false as const, fieldName: 'updated_at', fieldValue: iso, conditionType: 'EQ' as const }]
  expect(await executeUpdateBlock({ databaseType: 'mysql', executeSql: execute,
    inputs: { datasource, table, fields: { updated_at: iso, text_value: iso }, conditions } } as unknown as BlockExecutorInput)).toEqual({ affected: 1 })
  expect(statements[0].params).toEqual([utc, iso, utc]); expect(calls).toHaveBeenCalledTimes(2)
  expect(await mysqlConditions([{ group: true, groupType: 'AND', groups: [{ ...conditions[0], conditionType: 'IN', fieldValue: [iso, '2026-12-03T16:00:00.000001Z'] }] }], { datasource, table }, execute))
    .toEqual([{ group: true, groupType: 'AND', groups: [{ ...conditions[0], conditionType: 'IN', fieldValue: [utc, '2026-12-03 16:00:00.000001'] }] }])
})

it('does not open a default datasource connection for host-provided executors', async () => {
  const executor = metadata([column('id', 'bigint')])
  await mysqlColumns('HostOnly', 'custom_rows', executor.execute)
  expect(useDatasourceConnection).not.toHaveBeenCalled()
})


it('shares metadata across guarded wrappers of one transaction while still using the requesting wrapper', async () => {
  const owner=metadata([column('id','bigint')]),calls=vi.fn<()=>void>()
  const first:SqlExecutor=async query=>owner.execute(query),second:SqlExecutor=async query=>{calls();return owner.execute(query)}
  inheritMysqlMetadataCache(first,owner.execute);inheritMysqlMetadataCache(second,first)
  await Promise.all([mysqlColumns('Wrapped','items',first),mysqlColumns('Wrapped','items',second)])
  expect(owner.calls).toHaveBeenCalledOnce();expect(calls).not.toHaveBeenCalled()
  const other=metadata([column('id','varchar')]),third:SqlExecutor=async query=>other.execute(query)
  inheritMysqlMetadataCache(third,other.execute)
  expect(await mysqlColumns('Wrapped','items',third)).toEqual([column('id','varchar')])
  expect(other.calls).toHaveBeenCalledOnce()
})
it('a failed wrapper query is evicted so the next live wrapper performs its own guarded query', async () => {
  const owner=metadata([column('id','bigint')]),failure=new Error('first wrapper cancelled')
  const first:SqlExecutor=async()=>{throw failure},second:SqlExecutor=async query=>owner.execute(query)
  inheritMysqlMetadataCache(first,owner.execute);inheritMysqlMetadataCache(second,owner.execute)
  await expect(mysqlColumns('WrapperFailure','items',first)).rejects.toBe(failure)
  expect(await mysqlColumns('WrapperFailure','items',second)).toEqual([column('id','bigint')]);expect(owner.calls).toHaveBeenCalledOnce()
})
it('never rebinds an established executor to another transaction identity', async () => {
  const one=metadata([column('id','bigint')]),two=metadata([column('id','varchar')])
  const wrapper:SqlExecutor=async query=>one.execute(query)
  inheritMysqlMetadataCache(wrapper,one.execute)
  expect(()=>inheritMysqlMetadataCache(wrapper,two.execute)).toThrow('cannot be rebound')
  await mysqlColumns('Bound','items',two.execute)
  expect(()=>inheritMysqlMetadataCache(two.execute,one.execute)).toThrow('cannot be rebound')
})
