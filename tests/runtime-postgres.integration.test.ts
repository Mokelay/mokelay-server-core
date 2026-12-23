import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import postgres from 'postgres'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeDatasourceConnection, executeDatasourceTransaction } from '../src/utils/db.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'

/** Explicit opt-in: always creates a private, disposable cluster. Never reads application DB URLs. */
describe.skipIf(process.env.RUN_DSL_POSTGRES_TESTS !== '1')('v2 PostgreSQL isolation (disposable cluster)', () => {
  const bin = process.env.DSL_TEST_PG_BIN ?? '/opt/homebrew/opt/postgresql@16/bin'
  let dir: string, admin: postgres.Sql, started = false
  const source = 'DslIsolatedTest'
  const context = (tenantId: string) => createExecutionContext({ entrypoint: 'worker', principal: { tenantId } })
  const run = <T>(tenantId: string, callback: Parameters<typeof executeDatasourceTransaction<T>>[1]) => executeDatasourceTransaction(source, callback, { rls: true, context: context(tenantId), retries: 0, isolationLevel: 'read committed' })

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mokelay-dsl-pg-'))
    const socket = createServer()
    await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve))
    const port = (socket.address() as { port: number }).port
    await new Promise<void>(resolve => socket.close(() => resolve()))
    execFileSync(join(bin, 'initdb'), ['-D', join(dir, 'data'), '-U', 'dsl_admin', '--auth=trust', '--no-locale', '-E', 'UTF8'], { stdio: 'pipe' })
    execFileSync(join(bin, 'pg_ctl'), ['-D', join(dir, 'data'), '-l', join(dir, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -k ${dir}`, '-w', 'start'], { stdio: 'pipe' })
    started = true
    admin = postgres(`postgres://dsl_admin@127.0.0.1:${port}/postgres`, { max: 1 })
    await admin.unsafe(`
      CREATE ROLE dsl_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
      CREATE TABLE items(id int PRIMARY KEY, tenant_id bigint NOT NULL, value int NOT NULL);
      CREATE TABLE memberships(tenant_id bigint PRIMARY KEY, active boolean NOT NULL);
      INSERT INTO items VALUES(1,1,10),(2,2,20);
      INSERT INTO memberships VALUES(1,true),(2,true);
      ALTER TABLE items ENABLE ROW LEVEL SECURITY;
      ALTER TABLE items FORCE ROW LEVEL SECURITY;
      CREATE POLICY tenant_policy ON items USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint
        AND EXISTS(SELECT 1 FROM memberships m WHERE m.tenant_id = items.tenant_id AND m.active)
      ) WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
      GRANT SELECT,INSERT,UPDATE,DELETE ON items TO dsl_runtime;
      GRANT SELECT ON memberships TO dsl_runtime;
      CREATE TABLE hierarchy(id bigint PRIMARY KEY, tenant_id bigint NOT NULL, parent_id bigint, name text NOT NULL);
      INSERT INTO hierarchy VALUES (11,1,NULL,'root'),(12,1,11,'branch'),(13,1,12,'leaf'),(14,1,11,'sibling'),(21,2,NULL,'other'),(9007199254740993,1,11,'large id');
      ALTER TABLE hierarchy ENABLE ROW LEVEL SECURITY;
      ALTER TABLE hierarchy FORCE ROW LEVEL SECURITY;
      CREATE POLICY hierarchy_tenant ON hierarchy USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::bigint);
      GRANT SELECT ON hierarchy TO dsl_runtime;
      CREATE TABLE identity_tenants(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL);
      ALTER TABLE identity_tenants ENABLE ROW LEVEL SECURITY;
      ALTER TABLE identity_tenants FORCE ROW LEVEL SECURITY;
      CREATE POLICY identity_tenant ON identity_tenants USING (id=NULLIF(current_setting('app.tenant_id',true),'')::bigint);
      GRANT SELECT,INSERT ON identity_tenants TO dsl_runtime;
      GRANT USAGE ON SEQUENCE identity_tenants_id_seq TO dsl_runtime;
    `)
    process.env[`${source}_DATABASE_URL`] = `postgres://dsl_runtime@127.0.0.1:${port}/postgres`
  }, 30_000)

  afterAll(async () => {
    await closeDatasourceConnection(source)
    delete process.env[`${source}_DATABASE_URL`]
    if (admin) await admin.end()
    if (started) execFileSync(join(bin, 'pg_ctl'), ['-D', join(dir, 'data'), '-m', 'immediate', '-w', 'stop'], { stdio: 'pipe' })
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('creates reserved identity IDs under RLS without weakening defaults or rollback', async () => {
    const create = async (tenant: string, fields: object, override?: boolean, fail = false) => {
      const root = { schemaVersion: 2, uuid: 'create_identity', module: 'organization', fragment: true, params: [], transaction: { datasource: source }, blocks: [
        { uuid: 'starter', nextBlock: 'create' },
        { uuid: 'create', functionName: 'create', inputs: { datasource: source, table: 'identity_tenants', idField: 'id', fields, ...(override === undefined ? {} : { overrideSystemValue: override }) }, outputs: ['uuid'], nextBlock: fail ? 'fail' : null },
        ...(fail ? [{ uuid: 'fail', functionName: 'assert', inputs: { condition: false, code: 'BLOCK_UNIQUE_CONFLICT', message: 'Rollback identity insert' }, nextBlock: null }] : []),
      ], response: { id: { template: '{{blocks.create.outputs.uuid}}' } } }
      return executeFragmentCommand({ fragmentUuid: root.uuid, params: {} }, { context: context(tenant), loadApiJson: async () => root,
        resolveCapabilities: () => ({ blocks: ['create', 'assert'], modules: ['organization'], datasources: { [source]: { read: ['identity_tenants'], write: ['identity_tenants'] } } }),
      })
    }
    const [{ id }] = await admin`SELECT nextval('identity_tenants_id_seq')::text AS id`
    expect((await create(id, { id, name: 'reserved' }, true)).data).toEqual({ id })
    await expect(create('2', { id: '2', name: 'default' })).rejects.toThrow()
    await expect(create('2', { id: '2', name: 'explicit false' }, false)).rejects.toThrow()
    await expect(create('2', { id: '3', name: 'wrong tenant' }, true)).rejects.toThrow()
    await expect(create('2', { id: '2', name: 'rolled back' }, true, true)).rejects.toMatchObject({ data: { code: 'BLOCK_UNIQUE_CONFLICT' } })
    expect(await admin`SELECT id::text, name FROM identity_tenants`).toEqual([{ id, name: 'reserved' }])
    // Ordinary identity generation still works with the next sequence value.
    expect((await create('2', { name: 'generated' })).data).toEqual({ id: '2' })
  })

  it('isolates concurrent reads and clears GUCs on a reused connection', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => run(String(i % 2 + 1), query => query(sql`SELECT tenant_id, pg_backend_pid() AS pid FROM items`))))
    expect(results.map(r => r.rows.map(row => row.tenant_id))).toEqual(Array.from({ length: 10 }, (_, i) => [String(i % 2 + 1)]))
    const usedPids = new Set(results.flatMap(r => r.rows.map(row => row.pid)))
    for (let i = 0; i < 5; i++) {
      const after = await executeDatasourceTransaction(source, query => query(sql`SELECT pg_backend_pid() AS pid, current_setting('app.tenant_id',true) AS tenant, (SELECT count(*)::int FROM items) AS count`), { retries: 0 })
      expect(usedPids.has(after.rows[0].pid)).toBe(true)
      expect(after.rows[0]).toMatchObject({ tenant: '', count: 0 })
    }
  })

  it('applies joined null predicates and OR conditions to actual rows and counts under RLS', async () => {
    const query = async (conditions: object[]) => {
      const api = { schemaVersion: 2, uuid: 'joined_nulls', module: 'organization', fragment: true, params: [], transaction: { datasource: source }, blocks: [
        { uuid: 'starter', nextBlock: 'page' },
        { uuid: 'page', functionName: 'page', inputs: { datasource: source, table: 'hierarchy', fields: ['id'],
          relations: [{ type: 'left', table: 'hierarchy', alias: 'parent', localField: 'parent_id', foreignField: 'id', fields: [] }],
          conditions, pageSize: 20, orderBy: [{ fieldName: 'id', direction: 'ASC' }] }, outputs: ['datas', 'total'], nextBlock: null },
      ], response: { rows: { template: '{{blocks.page.outputs.datas}}' }, total: { template: '{{blocks.page.outputs.total}}' } } }
      return (await executeFragmentCommand({ fragmentUuid: api.uuid, params: {} }, { context: context('1'), loadApiJson: async () => api,
        resolveCapabilities: () => ({ blocks: ['page'], modules: ['organization'], datasources: { [source]: { read: ['hierarchy'], write: [] } } }),
      })).data
    }
    const nullParent = { group: false, fieldName: 'parent.id', conditionType: 'ISNULL', fieldValue: null, optional: true }
    expect(await query([nullParent])).toEqual({ rows: [{ id: '11' }], total: 1 })
    expect(await query([{ ...nullParent, conditionType: 'NOTNULL' }])).toMatchObject({ total: 4 })
    expect(await query([{ group: true, groupType: 'OR', groups: [nullParent,
      { group: false, fieldName: 'parent.id', conditionType: 'EQ', fieldValue: '12' }] }])).toEqual({ rows: [{ id: '11' }, { id: '13' }], total: 2 })
  })

  it('applies revocation to the next command and rejects cross-tenant writes', async () => {
    await admin`UPDATE memberships SET active = false WHERE tenant_id = 1`
    expect((await run('1', query => query(sql`SELECT * FROM items`))).rows).toEqual([])
    await admin`UPDATE memberships SET active = true WHERE tenant_id = 1`
    await expect(run('1', query => query(sql`INSERT INTO items VALUES(3,2,30)`))).rejects.toThrow()
    expect((await admin`SELECT count(*)::int AS count FROM items`)[0].count).toBe(2)
  })

  async function tree(inputs: Record<string, unknown>) {
    const root = {schemaVersion:2,module:'organization',uuid:'tree',fragment:true,params:[],transaction:{datasource:source},blocks:[{uuid:'starter',nextBlock:'query'},
      {uuid:'query',functionName:'treeQuery',inputs:{datasource:source,table:'hierarchy',fields:['id','name'],startIds:['13'],...inputs},outputs:['datas'],nextBlock:null}],response:{rows:{template:'{{blocks.query.outputs.datas}}'}}}
    return (await executeFragmentCommand({fragmentUuid:'tree',params:{}},{context:context('1'),loadApiJson:async()=>root,
      resolveCapabilities:()=>({blocks:['treeQuery'],modules:['organization'],datasources:{[source]:{read:['hierarchy'],write:[]}}})})).data.rows as Array<{node:{id:string,name:string},rootId:string,depth:number,level:number}>
  }
  it('queries complete ancestor and descendant chains with RLS and precise bigint IDs', async()=>{
    const ancestors=await tree({startIds:['13','9007199254740993','21']})
    expect(ancestors.filter(r=>r.rootId==='13').map(r=>[r.node.id,r.depth,r.level])).toEqual([['13',0,2],['12',1,1],['11',2,0]])
    expect(ancestors.find(r=>r.node.id==='9007199254740993')).toMatchObject({rootId:'9007199254740993',level:1})
    expect(ancestors.some(r=>r.node.id==='21')).toBe(false)
    expect((await tree({startIds:['11'],direction:'descendants'})).map(r=>r.node.id).sort()).toEqual(['11','12','13','14','9007199254740993'].sort())
    expect(await tree({startIds:[]})).toEqual([])
  })
  it('rejects incomplete or cyclic hierarchy output instead of silently authorizing a partial tree',async()=>{
    await expect(tree({maxDepth:1})).rejects.toMatchObject({data:{code:'RUNTIME_LIMIT_EXCEEDED'}})
    await expect(tree({startIds:['11'],direction:'descendants',maxNodes:3})).rejects.toMatchObject({data:{code:'RUNTIME_LIMIT_EXCEEDED'}})
    await admin`UPDATE hierarchy SET parent_id=13 WHERE id=11`
    try{await expect(tree({})).rejects.toMatchObject({data:{code:'BLOCK_INVALID_CONDITIONS'}})}finally{await admin`UPDATE hierarchy SET parent_id=NULL WHERE id=11`}
  })

  it('routes pre-auth reads within one RLS transaction and restores the partition after SAVEPOINT failure', async () => {
    const read = { uuid: 'read', functionName: 'read', inputs: { datasource: source, table: 'items', fields: ['tenant_id', 'value'], conditions: [] }, outputs: ['data'], nextBlock: null }
    const make = (uuid: string, blocks: unknown[], response: object, extra = {}) => ({ schemaVersion: 2, module: 'auth', uuid, fragment: true, params: [], blocks: [{ uuid: 'starter', nextBlock: (blocks[0] as {uuid?:string})?.uuid ?? null }, ...blocks], response, ...extra })
    const ref = (path: string) => ({ template: '{{' + path + '}}' })
    const root = make('root', [
      { uuid: 'child', functionName: 'executeFragment', inputs: { fragmentUuid: 'child', params: {}, routing: { fragmentUuid: 'route', params: {} } }, outputs: ['result'], nextBlock: 'read', errorNextBlock: 'read' }, read,
    ], { tenant: ref('blocks.read.outputs.data.tenant_id') }, { transaction: { datasource: source } })
    const route = make('route', [], { tenantId: '2' })
    const child = make('child', [{ ...read }], { tenant: ref('blocks.read.outputs.data.tenant_id') })
    const apis: Record<string, unknown> = { root, route, child }
    const options = { context: createExecutionContext({ databaseScope: { authFlow: 'pre_auth', routingTenantId: '1' } }), loadApiJson: async (uuid: string) => apis[uuid],
      resolveCapabilities: () => ({ blocks: ['executeFragment','read','update','assert'], modules: ['auth'], routingFragments: ['route'], datasources: { [source]: { read: ['items'], write: ['items'] } } }),
    }
    root.response = { tenant: ref('blocks.read.outputs.data.tenant_id'), child: ref('blocks.child.outputs.result.tenant') }
    expect((await executeFragmentCommand({ fragmentUuid:'root', params:{} }, options)).data).toEqual({ tenant:'1', child:'2' })
    root.response = { tenant: ref('blocks.read.outputs.data.tenant_id') }
    apis.child = make('child', [
      { uuid:'write', functionName:'update', inputs:{ datasource:source,table:'items',fields:{value:999},conditions:[{group:false,fieldName:'id',conditionType:'EQ',fieldValue:2}]},nextBlock:'fail' },
      { uuid:'fail',functionName:'assert',inputs:{condition:false,code:'BLOCK_UNIQUE_CONFLICT',message:'controlled routed rollback'},nextBlock:null },
    ], { unreachable:true }, { transaction:{datasource:source,mode:'savepoint'} })
    expect((await executeFragmentCommand({ fragmentUuid:'root',params:{} },options)).data).toEqual({tenant:'1'})
    expect((await admin`SELECT value FROM items WHERE id=2`)[0].value).toBe(20)
    expect((await executeDatasourceTransaction(source,q=>q(sql`SELECT count(*)::int AS count FROM items`))).rows[0].count).toBe(0)
  })

  it('rolls back joined DSL writes and recovers savepoint writes on the same transaction', async () => {
    const update = { uuid: 'write', functionName: 'update', inputs: { datasource: source, table: 'items', fields: { value: 99 }, conditions: [{ group: false, fieldName: 'id', conditionType: 'EQ', fieldValue: 1 }] }, nextBlock: 'fail' }
    const child = { schemaVersion: 2, module: 'tasks', uuid: 'child', fragment: true, params: [], blocks: [
      { uuid: 'starter', nextBlock: 'write' }, update,
      { uuid: 'fail', functionName: 'assert', inputs: { condition: false, code: 'BLOCK_UNIQUE_CONFLICT', message: 'conflict' }, nextBlock: null },
    ], response: { success: true }, transaction: undefined as unknown }
    const root = { schemaVersion: 2, module: 'tasks', uuid: 'root', fragment: true, params: [], transaction: { datasource: source }, blocks: [
      { uuid: 'starter', nextBlock: 'call' },
      { uuid: 'call', functionName: 'executeFragment', inputs: { fragmentUuid: 'child', params: {} }, outputs: ['result'], nextBlock: null, errorNextBlock: null },
    ], response: { success: true } }
    const options = { context: context('1'), loadApiJson: async (uuid: string) => uuid === 'root' ? root : child,
      resolveCapabilities: () => ({ blocks: ['executeFragment', 'update', 'assert'], modules: ['tasks'], datasources: { [source]: { read: ['items'], write: ['items'] } } }),
    }
    await expect(executeFragmentCommand({ fragmentUuid: 'root', params: {} }, options)).rejects.toMatchObject({ data: { code: 'BLOCK_UNIQUE_CONFLICT' } })
    expect((await admin`SELECT value FROM items WHERE id = 1`)[0].value).toBe(10)
    child.transaction = { datasource: source, mode: 'savepoint' }
    expect((await executeFragmentCommand({ fragmentUuid: 'root', params: {} }, options)).data).toEqual({ success: true })
    expect((await admin`SELECT value FROM items WHERE id = 1`)[0].value).toBe(10)
  })
})
