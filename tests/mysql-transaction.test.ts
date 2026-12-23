import { randomBytes, randomUUID } from 'node:crypto'
import mysql from 'mysql2/promise'
import { sql, type SQL } from 'drizzle-orm'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeDatasourceConnection, executeDatasourceSql, executeDatasourceTransaction, initializeTransactionContext, useDatasourceConnection } from '../src/utils/db.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { mapMysqlSchemas, registerMysqlRuntime } from '../src/utils/mysql-runtime.js'
import { executeCreateBlock } from '../src/utils/blocks/create.js'
import { executeUpdateBlock } from '../src/utils/blocks/update.js'
import { executeUpsertBlock } from '../src/utils/blocks/upsert.js'
import { executeReadBlock } from '../src/utils/blocks/read.js'
import { executeTreeQueryBlock } from '../src/utils/blocks/treeQuery.js'
import { executeCallDbFunctionBlock } from '../src/utils/blocks/callDbFunction.js'
import { mysqlColumns } from '../src/utils/blocks/mysql-values.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import type { DatasourceTransactionRunner, OrchestrationHandlerOptions, SqlExecutor } from '../src/utils/orchestration-schema.js'

const suffix = randomBytes(6).toString('hex')
const database = 'mk_core_' + suffix, views = database + '_views', user = 'mk_core_' + suffix
const password = randomBytes(24).toString('hex')
const datasource = 'MysqlGuardedTest'
const context = (tenant: string) => createExecutionContext({ databaseScope: { authFlow: 'pre_auth', routingTenantId: tenant }, deadline: Date.now() + 10_000 })
const options = (tenant: string) => ({ context: context(tenant), rls: true, retries: 0 })
let admin: mysql.Connection, unregister: () => void
let createdUser = false, createdDatabase = false, createdViews = false

describe('MySQL guarded transactions on real restricted connections', () => {
  beforeAll(async () => {
    admin = await mysql.createConnection({ socketPath: process.env.DSL_TEST_MYSQL_SOCKET ?? '/tmp/mysql.sock', user: process.env.DSL_TEST_MYSQL_ADMIN ?? 'root' })
    await admin.query('CREATE DATABASE `' + database + '`'); createdDatabase = true
    await admin.query('CREATE DATABASE `' + views + '`'); createdViews = true
    await admin.query('CREATE TABLE `' + database + '`.records(id BIGINT PRIMARY KEY,tenant_id BIGINT NOT NULL,value JSON,enabled TINYINT(1),at DATETIME(6))')
    await admin.query('INSERT INTO `' + database + '`.records VALUES(9007199254740993,1,CAST(? AS JSON),true,?), (2,2,CAST(? AS JSON),false,?)', ['{"flag":false,"zero":0}', '2026-12-03 07:00:00.123456', '[]', '2026-12-03 07:01:00'])
    await admin.query('CREATE FUNCTION `' + views + '`.tenant_id() RETURNS BIGINT NO SQL SQL SECURITY DEFINER RETURN CAST(NULLIF(@mokelay_app_tenant_id,\'\') AS SIGNED)')
    await admin.query('CREATE ALGORITHM=MERGE SQL SECURITY DEFINER VIEW `' + views + '`.records AS SELECT * FROM `' + database + '`.records WHERE tenant_id=`' + views + '`.tenant_id() WITH CASCADED CHECK OPTION')
    const uuid = "LOWER(CONCAT(HEX(RANDOM_BYTES(4)),'-',HEX(RANDOM_BYTES(2)),'-4',SUBSTRING(HEX(RANDOM_BYTES(2)),2),'-',ELT(1+(ORD(RANDOM_BYTES(1)) & 3),'8','9','a','b'),SUBSTRING(HEX(RANDOM_BYTES(2)),2),'-',HEX(RANDOM_BYTES(6))))"
    await admin.query('CREATE TABLE `' + database + '`.resources(id BIGINT AUTO_INCREMENT PRIMARY KEY,public_id CHAR(36) NOT NULL DEFAULT (' + uuid + '),tenant_id BIGINT NOT NULL,slug VARCHAR(50) NOT NULL,external_key VARCHAR(50),value JSON,at DATETIME(6),local_day DATE,note VARCHAR(100),parent_id BIGINT,row_version BIGINT NOT NULL DEFAULT 1,UNIQUE(public_id),UNIQUE(tenant_id,slug),UNIQUE(external_key))')
    await admin.query('CREATE TRIGGER `' + database + '`.touch_resource BEFORE UPDATE ON `' + database + '`.resources FOR EACH ROW SET NEW.row_version=OLD.row_version+1')
    await admin.query('CREATE ALGORITHM=MERGE SQL SECURITY DEFINER VIEW `' + views + '`.resources AS SELECT * FROM `' + database + '`.resources WHERE tenant_id=`' + views + '`.tenant_id() WITH CASCADED CHECK OPTION')
    await admin.query('CREATE PROCEDURE `' + views + '`.route(IN p_id BIGINT) SQL SECURITY DEFINER SELECT CAST(tenant_id AS CHAR) AS tenant_id FROM `' + database + '`.resources WHERE id=p_id')
    await admin.query('CREATE USER ?@? IDENTIFIED BY ?', [user, '127.0.0.1', password]); createdUser = true
    await admin.query('GRANT SELECT,INSERT,UPDATE,DELETE ON `' + views + '`.records TO ?@?', [user, '127.0.0.1'])
    await admin.query('GRANT SELECT,INSERT,UPDATE,DELETE ON `' + views + '`.resources TO ?@?', [user, '127.0.0.1'])
    await admin.query('GRANT EXECUTE ON PROCEDURE `' + views + '`.route TO ?@?', [user, '127.0.0.1'])
    process.env[`${datasource}_DATABASE_URL`] = `mysql://${user}:${password}@127.0.0.1:3306/${views}`
    unregister = registerMysqlRuntime(datasource, { isolation: 'guarded-views', schemaMappings: { logical: views } })
  })
  afterAll(async () => {
    await closeDatasourceConnection(datasource)
    unregister?.(); delete process.env[`${datasource}_DATABASE_URL`]
    if (admin) {
      if (createdUser) await admin.query('DROP USER ?@?', [user, '127.0.0.1'])
      if (createdViews) await admin.query('DROP DATABASE `' + views + '`')
      if (createdDatabase) await admin.query('DROP DATABASE `' + database + '`')
      await admin.end()
    }
  })

  it('isolates reads and rejects cross-tenant writes without base-table access', async () => {
    await executeDatasourceTransaction(datasource, async execute => {
      const result = await execute(sql`SELECT * FROM ${sql.identifier('logical')}.${sql.identifier('records')}`)
      expect(result.rows).toEqual([{ id: '9007199254740993', tenant_id: '1', value: { flag: false, zero: 0 }, enabled: true, at: '2026-12-03T07:00:00.123456Z' }])
      await expect(execute(sql`INSERT INTO ${sql.identifier('logical')}.${sql.identifier('records')}(id,tenant_id) VALUES(3,2)`)).rejects.toMatchObject({ code: 'ER_VIEW_CHECK_FAILED' })
      await expect(execute(sql`SELECT * FROM ${sql.identifier(database)}.${sql.identifier('records')}`)).rejects.toMatchObject({ code: 'ER_TABLEACCESS_DENIED_ERROR' })
    }, options('1'))
    await executeDatasourceTransaction(datasource, async execute => {
      expect((await execute(sql`SELECT id,enabled FROM ${sql.identifier('logical')}.${sql.identifier('records')}`)).rows).toEqual([{ id: '2', enabled: false }])
    }, options('2'))
  })

  it('sets and clears a trusted tenant partition independently of MySQL SAVEPOINT and transaction rollback', async () => {
    const scoped = createExecutionContext({principal:{tenantId:'1',memberId:'7'},databaseScope:{subject:{tenantId:'1',partition:'tenant'}}})
    await expect(executeDatasourceTransaction(datasource, async execute => {
      await execute(sql`SAVEPOINT tenant_scope`)
      await initializeTransactionContext(execute, {context:scoped,rls:true}, datasource)
      expect((await execute(sql`SELECT @mokelay_app_data_scope AS partition_scope,@mokelay_app_tenant_id AS tenant_id,@mokelay_app_member_id AS actor_id`)).rows).toEqual([{partition_scope:'tenant',tenant_id:'1',actor_id:'7'}])
      await execute(sql`ROLLBACK TO SAVEPOINT tenant_scope`)
      expect((await execute(sql`SELECT @mokelay_app_data_scope AS partition_scope`)).rows).toEqual([{partition_scope:'tenant'}])
      await initializeTransactionContext(execute, options('1'), datasource)
      expect((await execute(sql`SELECT @mokelay_app_data_scope AS partition_scope`)).rows).toEqual([{partition_scope:''}])
      throw new Error('controlled tenant scope rollback')
    }, options('1'))).rejects.toThrow('controlled tenant scope rollback')
    await executeDatasourceTransaction(datasource, async execute => {
      expect((await execute(sql`SELECT @mokelay_app_data_scope AS partition_scope,@mokelay_app_tenant_id AS tenant_id`)).rows).toEqual([{partition_scope:'',tenant_id:'2'}])
    }, options('2'))
  })

  it.each(['commit', 'rollback'])('clears every pooled tenant-partition marker after %s, before another context is initialized', async outcome => {
    const scoped = createExecutionContext({ principal: { tenantId: '1', memberId: '7' }, databaseScope: { subject: { tenantId: '1', partition: 'tenant' } } })
    const pending = executeDatasourceTransaction(datasource, async execute => {
      expect((await execute(sql`SELECT @mokelay_app_data_scope AS marker`)).rows).toEqual([{ marker: 'tenant' }])
      if (outcome === 'rollback') throw new Error('controlled partition rollback')
    }, { context: scoped, rls: true, retries: 0 })
    if (outcome === 'rollback') await expect(pending).rejects.toThrow('controlled partition rollback')
    else await pending
    const connection = useDatasourceConnection(datasource)
    if (connection.databaseType !== 'mysql') throw new Error('Expected real MySQL')
    const clients = await Promise.all(Array.from({ length: 5 }, () => connection.client.getConnection()))
    try {
      for (const client of clients) {
        const [rows] = await client.query('SELECT @mokelay_app_data_scope AS marker,@mokelay_app_tenant_id AS tenant,@mokelay_app_member_id AS member')
        expect(rows).toEqual([{ marker: null, tenant: null, member: null }])
      }
    } finally { clients.forEach(client => client.release()) }
  })

  it('round-trips all-day civil dates without changing them into timezone-bearing instants', async () => {
    await executeDatasourceTransaction(datasource, async execute => {
      await execute(sql`INSERT INTO ${sql.identifier('logical')}.${sql.identifier('resources')}(tenant_id,slug,local_day) VALUES(1,'civil-date',${'2026-03-08'}),(1,'civil-date-null',NULL)`)
      expect((await execute(sql`SELECT slug,local_day FROM ${sql.identifier('logical')}.${sql.identifier('resources')} WHERE slug IN ('civil-date','civil-date-null') ORDER BY slug`)).rows).toEqual([{slug:'civil-date',local_day:'2026-03-08'},{slug:'civil-date-null',local_day:null}])
    }, options('1'))
  })

  it('restores explicit routing contexts around savepoints and clears reused connections after rollback', async () => {
    await expect(executeDatasourceTransaction(datasource, async execute => {
      await execute(sql`SAVEPOINT child`)
      await initializeTransactionContext(execute, options('2'), datasource)
      expect((await execute(sql`SELECT id FROM ${sql.identifier('logical')}.${sql.identifier('records')}`)).rows).toEqual([{ id: '2' }])
      await execute(sql`ROLLBACK TO SAVEPOINT child`)
      // MySQL session variables are not rolled back by SAVEPOINT: the runtime
      // must restore the parent's identity explicitly, including error paths.
      await initializeTransactionContext(execute, options('1'), datasource)
      await execute(sql`UPDATE ${sql.identifier('logical')}.${sql.identifier('records')} SET enabled=false`)
      throw new Error('controlled rollback')
    }, options('1'))).rejects.toThrow('controlled rollback')
    const connection = useDatasourceConnection(datasource)
    if (connection.databaseType !== 'mysql') throw new Error('Expected real MySQL')
    const clients = await Promise.all(Array.from({ length: 5 }, () => connection.client.getConnection()))
    try {
      for (const client of clients) {
        const [rows] = await client.query('SELECT @mokelay_app_tenant_id AS tenant,@mokelay_app_worker_scope AS worker')
        expect(rows).toEqual([{ tenant: null, worker: null }])
      }
    } finally { clients.forEach(client => client.release()) }
    const [rows] = await admin.query('SELECT enabled FROM `' + database + '`.records WHERE tenant_id=1')
    expect(rows).toEqual([{ enabled: 1 }])
  })

  it('rejects missing identity, context-free queries and attempts to disable isolation', async () => {
    await expect(executeDatasourceTransaction(datasource, async () => {}, { rls: true, retries: 0 })).rejects.toMatchObject({ data: { code: 'RUNTIME_CONTEXT_INVALID' } })
    await expect(executeDatasourceTransaction(datasource, async () => {}, { rls: false })).rejects.toMatchObject({ data: { code: 'RUNTIME_CONTEXT_INVALID' } })
    await expect(executeDatasourceSql(sql`SELECT 1`, datasource)).rejects.toMatchObject({ data: { code: 'TRANSACTION_REQUIRED' } })
  })

  it('maps only schema identifiers and preserves SQL strings and bindings', async () => {
    expect(mapMysqlSchemas("SELECT '`logical`.secret', `logical`.`records`", datasource)).toBe("SELECT '`logical`.secret', `" + views + "`.`records`")
    await executeDatasourceTransaction(datasource, async execute => {
      expect((await execute(sql`SELECT ${'`logical`.secret'} AS value`)).rows).toEqual([{ value: '`logical`.secret' }])
    }, options('1'))
  })

  it('persists typed values, cryptographic IDs and explicit no-op conflicts without changing versions', async () => {
    await executeDatasourceTransaction(datasource, async executeSql => {
      const table = 'logical.resources'
      const input = (inputs: Record<string, unknown>) => ({ inputs: { datasource, table, ...inputs }, executeSql, databaseType: 'mysql', inTransaction: true } as never)
      const sourceTime = '2026-12-03T08:10:11.123456+01:00'
      expect(await executeCreateBlock(input({ idField: 'id', overrideSystemValue: true, fields: { id: '10000', tenant_id: '1', slug: 'reserved' } }))).toEqual({ uuid: '10000' })
      expect((await executeSql(sql`SELECT id FROM ${sql.identifier('logical')}.resources WHERE slug='reserved'`)).rows).toEqual([{ id: '10000' }])
      const first = await executeCreateBlock(input({ idField: 'public_id', fields: { tenant_id: '1', slug: 'first', external_key: 'fixed', value: false, at: sourceTime, note: sourceTime } }))
      expect(first.uuid).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
      const read = await executeReadBlock(input({ fields: ['id','public_id','value','at','note','row_version'], conditions: [{ group: false, fieldName: 'at', conditionType: 'EQ', fieldValue: sourceTime }] }))
      expect(read.data).toMatchObject({ public_id: first.uuid, value: false, at: '2026-12-03T07:10:11.123456Z', note: sourceTime, row_version: '1' })
      const candidate = { public_id: '00000000-0000-4000-8000-000000000001', tenant_id: '1', slug: 'first', value: true }
      const common = { idField: 'public_id', conflictFields: ['tenant_id','slug'], fields: candidate }
      expect(await executeUpsertBlock(input({ ...common, conflictAction: 'doNothing' }))).toEqual({ uuid: null, skipped: true })
      expect((await executeSql(sql`SELECT row_version,value FROM ${sql.identifier('logical')}.resources WHERE slug='first'`)).rows).toMatchObject([{ row_version: '1', value: false }])
      expect(await executeUpsertBlock(input({ ...common, updateFields: ['value'] }))).toEqual({ uuid: first.uuid, skipped: false })
      expect((await executeSql(sql`SELECT row_version,value FROM ${sql.identifier('logical')}.resources WHERE slug='first'`)).rows).toMatchObject([{ row_version: '2', value: true }])
      await expect(executeUpsertBlock(input({ ...common, fields: { ...candidate, slug: 'different', external_key: 'fixed' }, conflictAction: 'doNothing' }))).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' })
      expect(await executeUpdateBlock(input({ fields: { note: 'stale' }, conditions: [{ group: false, fieldName: 'public_id', conditionType: 'EQ', fieldValue: first.uuid }, { group: false, fieldName: 'row_version', conditionType: 'EQ', fieldValue: '1' }] }))).toEqual({ affected: 0 })
    }, options('1'))
  })

  it('updates only the complete conflict target when the output field is shared by sibling rows', async () => {
    await executeDatasourceTransaction(datasource, async executeSql => {
      const input = (fields: Record<string, unknown>) => ({ inputs: { datasource, table: 'logical.resources', idField: 'tenant_id',
        conflictFields: ['tenant_id', 'slug'], updateFields: ['value'], fields }, executeSql, databaseType: 'mysql', inTransaction: true } as never)
      await executeUpsertBlock(input({ tenant_id: '1', slug: 'composite-left', value: false }))
      await executeUpsertBlock(input({ tenant_id: '1', slug: 'composite-right', value: { untouched: true } }))
      expect(await executeUpsertBlock(input({ tenant_id: '1', slug: 'composite-left', value: 0 }))).toEqual({ uuid: '1', skipped: false })
      await expect(executeUpsertBlock(input({ tenant_id: '1', slug: 'composite-left', value: Number.NaN }))).rejects.toMatchObject({ data: { code: 'BLOCK_INVALID_FIELDS' } })
      expect((await executeSql(sql`SELECT slug,value,row_version FROM ${sql.identifier('logical')}.resources WHERE slug IN ('composite-left','composite-right') ORDER BY slug`)).rows)
        .toEqual([{ slug: 'composite-left', value: 0, row_version: '2' }, { slug: 'composite-right', value: { untouched: true }, row_version: '1' }])
    }, options('1'))
  })

  it('bounds recursive queries, rejects cycles and calls approved table-result procedures', async () => {
    await executeDatasourceTransaction(datasource, async executeSql => {
      const input = (inputs: Record<string, unknown>) => ({ inputs: { datasource, table: 'logical.resources', ...inputs }, executeSql, databaseType: 'mysql', inTransaction: true } as never)
      const root = await executeCreateBlock(input({ idField: 'id', fields: { tenant_id: '1', slug: 'root' } }))
      expect(typeof root.uuid).toBe('string')
      const child = await executeCreateBlock(input({ idField: 'id', fields: { tenant_id: '1', slug: 'child', parent_id: root.uuid } }))
      const tree = { fields: ['id','slug'], startIds: [String(child.uuid)], direction: 'ancestors' }
      expect((await executeTreeQueryBlock(input(tree))).datas).toMatchObject([{ node: { slug: 'child' }, depth: 0, level: 1 }, { node: { slug: 'root' }, depth: 1, level: 0 }])
      await expect(executeTreeQueryBlock(input({ ...tree, maxNodes: 1 }))).rejects.toMatchObject({ data: { code: 'RUNTIME_LIMIT_EXCEEDED' } })
      await executeSql(sql`UPDATE ${sql.identifier('logical')}.resources SET parent_id=${child.uuid} WHERE id=${root.uuid}`)
      await expect(executeTreeQueryBlock(input(tree))).rejects.toMatchObject({ data: { code: 'BLOCK_INVALID_CONDITIONS' } })
      expect(await executeCallDbFunctionBlock({ inputs: { datasource, functionName: 'logical.route', args: [String(root.uuid)], fields: ['tenant_id'] }, executeSql, databaseType: 'mysql' } as never)).toEqual({ data: { tenant_id: '1' }, datas: [{ tenant_id: '1' }] })
    }, options('1'))
  })

  it('preserves base-column boolean, JSON, int64 and timestamp values in recursive projections', async () => {
    await executeDatasourceTransaction(datasource, async executeSql => {
      const fields = ['id', 'enabled', 'value', 'at']
      const direct = await executeReadBlock({ inputs: { datasource, table: 'logical.records', fields, conditions: [{ group: false, fieldName: 'id', fieldValue: '9007199254740993', conditionType: 'EQ' }] }, executeSql, databaseType: 'mysql' } as never)
      const tree = await executeTreeQueryBlock({ inputs: { datasource, table: 'logical.records', fields, parentField: 'tenant_id', startIds: ['9007199254740993'], maxDepth: 0 }, executeSql, databaseType: 'mysql' } as never)
      expect(tree.datas).toEqual([{ node: direct.data, rootId: '9007199254740993', depth: 0, level: 0 }])
      expect(direct.data).toMatchObject({ id: '9007199254740993', enabled: true, value: { flag: false, zero: 0 } })
    }, options('1'))
    await executeDatasourceTransaction(datasource, async executeSql => {
      expect(await executeTreeQueryBlock({ inputs: { datasource, table: 'logical.records', fields: ['id', 'enabled'], parentField: 'tenant_id', startIds: ['9007199254740993'] }, executeSql, databaseType: 'mysql' } as never)).toEqual({ datas: [] })
    }, options('2'))
  })

  it('isolates restricted role metadata and persists all six microseconds through a second executor', async () => {
    const reader = user + '_reader', secret = randomBytes(24).toString('hex')
    let limited: mysql.Connection | undefined, readerCreated = false
    await admin.query('CREATE TABLE `' + database + '`.metadata_probe(id BIGINT PRIMARY KEY,tenant_id BIGINT NOT NULL,at DATETIME(6),note VARCHAR(100))')
    try {
      await admin.query('INSERT INTO `' + database + '`.metadata_probe VALUES(1,1,NULL,NULL)')
      await admin.query('CREATE ALGORITHM=MERGE SQL SECURITY DEFINER VIEW `' + views + '`.metadata_probe AS SELECT * FROM `' + database + '`.metadata_probe WHERE tenant_id=`' + views + '`.tenant_id() WITH CASCADED CHECK OPTION')
      await admin.query('GRANT SELECT,UPDATE ON `' + views + '`.metadata_probe TO ?@?', [user, '127.0.0.1'])
      await admin.query('CREATE USER ?@? IDENTIFIED BY ?', [reader, '127.0.0.1', secret]); readerCreated = true
      await admin.query('GRANT SELECT(id) ON `' + views + '`.metadata_probe TO ?@?', [reader, '127.0.0.1'])
      limited = await mysql.createConnection({ host: '127.0.0.1', user: reader, password: secret, database: views })
      const execute: SqlExecutor = async query => {
        const compiled = new MySqlDialect().sqlToQuery(query)
        const [rows] = await limited!.query(mapMysqlSchemas(compiled.sql, datasource), compiled.params)
        return { databaseType: 'mysql', rows: rows as never }
      }
      expect((await mysqlColumns(datasource, 'logical.metadata_probe', execute)).map(c => c.name)).toEqual(['id'])
      const source = '2026-12-04T00:00:00.987654+08:00'
      await executeDatasourceTransaction(datasource, async executeSql => {
        expect(await executeUpdateBlock({ inputs: { datasource, table: 'logical.metadata_probe', fields: { at: source, note: source },
          conditions: [{ group: false, fieldName: 'id', conditionType: 'EQ', fieldValue: '1' }] }, executeSql, databaseType: 'mysql' } as never)).toEqual({ affected: 1 })
        expect((await executeSql(sql`SELECT at,note FROM ${sql.identifier('logical')}.metadata_probe WHERE id=1`)).rows)
          .toEqual([{ at: '2026-12-03T16:00:00.987654Z', note: source }])
      }, options('1'))
      expect((await mysqlColumns(datasource, 'logical.metadata_probe', execute)).map(c => c.name)).toEqual(['id'])
    } finally {
      await limited?.end()
      if (readerCreated) await admin.query('DROP USER ?@?', [reader, '127.0.0.1'])
      await admin.query('DROP VIEW IF EXISTS `' + views + '`.metadata_probe')
      await admin.query('DROP TABLE `' + database + '`.metadata_probe')
    }
  })

  it('serializes existing conflict targets and retries first-insert races without false updates', async () => {
    const upsert = (slug: string, retries: number) => executeDatasourceTransaction(datasource, async executeSql => {
      return await executeUpsertBlock({ inputs: { datasource, table: 'logical.resources', idField: 'public_id', conflictFields: ['tenant_id','slug'], conflictAction: 'doNothing', fields: { public_id: randomUUID(), tenant_id: '1', slug, value: false } }, executeSql, databaseType: 'mysql', inTransaction: true } as never)
    }, { ...options('1'), isolationLevel: 'read committed', retries })
    await upsert('existing-concurrent', 0)
    const existing = await Promise.all(Array.from({ length: 8 }, () => upsert('existing-concurrent', 0)))
    expect(existing).toEqual(Array.from({ length: 8 }, () => ({ uuid: null, skipped: true })))
    const fresh = await Promise.all(Array.from({ length: 8 }, () => upsert('first-concurrent', 5)))
    expect(fresh.filter(row => !row.skipped)).toHaveLength(1)
    await executeDatasourceTransaction(datasource, async execute => {
      expect((await execute(sql`SELECT slug,row_version,value FROM ${sql.identifier('logical')}.resources WHERE slug IN ('existing-concurrent','first-concurrent') ORDER BY slug`)).rows)
        .toEqual([{ slug: 'existing-concurrent', row_version: '1', value: false }, { slug: 'first-concurrent', row_version: '1', value: false }])
    }, options('1'))
  })

  async function metadataCommand(abort?: AbortController) {
    const slug='metadata-'+randomUUID()
    const [inserted]=await admin.query<mysql.ResultSetHeader>('INSERT INTO `'+database+'`.resources(tenant_id,slug,note) VALUES(1,?,?)',[slug,'before'])
    const id=String(inserted.insertId),metadataCounts:number[]=[]
    const conditions=[{group:false,fieldName:'id',conditionType:'EQ',fieldValue:id}]
    const write=(uuid:string,note:string,nextBlock:string|null)=>({uuid,functionName:'update',inputs:{datasource,table:'logical.resources',conditions,fields:{note,at:'2026-12-04T00:00:00.123456Z'}},nextBlock})
    const apis:Record<string,unknown>={
      metadata_root:{uuid:'metadata_root',schemaVersion:2,module:'cache',fragment:true,params:[],transaction:{datasource},blocks:[{uuid:'starter',nextBlock:'first'},write('first','first','nested'),{uuid:'nested',functionName:'executeFragment',inputs:{fragmentUuid:'metadata_leaf',params:{}},outputs:['result'],nextBlock:null}],response:{row:{template:'{{blocks.nested.outputs.result.row}}'}}},
      metadata_leaf:{uuid:'metadata_leaf',schemaVersion:2,module:'cache',fragment:true,params:[],blocks:[{uuid:'starter',nextBlock:'second'},write('second','second','read'),{uuid:'read',functionName:'read',inputs:{datasource,table:'logical.resources',conditions,fields:['id','note','at']},outputs:['data'],nextBlock:null}],response:{row:{template:'{{blocks.read.outputs.data}}'}}}
    }
    const runner:DatasourceTransactionRunner=async(name,run,opts)=>executeDatasourceTransaction(name,async execute=>{
      let count=0
      const observed:SqlExecutor=async <T extends Record<string, unknown>>(query:SQL)=>{
        const statement=new MySqlDialect().sqlToQuery(query).sql
        if(statement.includes('information_schema.COLUMNS'))count++
        const result=await execute<T>(query)
        if(abort&&statement.startsWith('UPDATE '))abort.abort()
        return result
      }
      try{return await run(observed)}finally{metadataCounts.push(count)}
    },opts)
    const execution=createExecutionContext({entrypoint:'internal',databaseScope:{authFlow:'pre_auth',routingTenantId:'1'},deadline:Date.now()+10_000,signal:abort?.signal})
    const opts:OrchestrationHandlerOptions&{context:typeof execution}={
      context:execution,loadApiJson:async uuid=>apis[uuid],executeTransaction:runner,
      resolveCapabilities:()=>({modules:['cache'],blocks:['executeFragment','read','update'],datasources:{[datasource]:{read:['logical.resources'],write:['logical.resources']}}}),
    }
    return{id,metadataCounts,run:()=>executeFragmentCommand({fragmentUuid:'metadata_root',params:{}},opts),row:async()=> (await admin.query<mysql.RowDataPacket[]>('SELECT note FROM `'+database+'`.resources WHERE id=?',[id]))[0]}
  }
  it('reuses column metadata across real nested DSL Blocks only within their actual transaction',async()=>{
    const command=await metadataCommand()
    for(let i=0;i<2;i++)expect((await command.run()).data).toEqual({row:{id:command.id,note:'second',at:'2026-12-04T00:00:00.123456Z'}})
    expect(command.metadataCounts).toEqual([1,1])
    expect(await command.row()).toEqual([{note:'second'}])
  })
  it('retains cancellation checks and rollback even when following Blocks share metadata',async()=>{
    const command=await metadataCommand(new AbortController())
    await expect(command.run()).rejects.toMatchObject({data:{code:'RUNTIME_CANCELLED'}})
    expect(command.metadataCounts).toEqual([1]);expect(await command.row()).toEqual([{note:'before'}])
  })

})
