import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp, createRouter, toNodeListener } from 'h3'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMokelayOrchestrationHandler } from '../src/utils/orchestration.js'
import { redactDebugValue } from '../src/utils/debug.js'
import { executeUpdateBlock } from '../src/utils/blocks/update.js'
import { executeDeleteBlock } from '../src/utils/blocks/delete.js'
import { executeUpsertBlock } from '../src/utils/blocks/upsert.js'
import { executeCascadeDeleteBlock } from '../src/utils/blocks/cascadeDelete.js'
import { envValueProcessor } from '../src/utils/processors/env_value.js'
import type { BlockExecutorInput, OrchestrationHandlerOptions } from '../src/utils/orchestration-schema.js'

const servers: Server[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
})

async function fetchDebug(authorizeDebug?: OrchestrationHandlerOptions['authorizeDebug']) {
  const app = createApp(), router = createRouter()
  router.use('/api/:apiJsonUuid', createMokelayOrchestrationHandler({
    authorizeDebug,
    loadApiJson: async () => ({
      uuid: 'login', method: 'GET', blocks: [
        { uuid: 'starter', nextBlock: 'lookup' },
        { uuid: 'lookup', functionName: 'lookup', inputs: {}, outputs: ['user'], nextBlock: 'reject' },
        { uuid: 'reject', functionName: 'assert', inputs: { condition: false, code: 'PROCESSOR_VALIDATION_FAILED', message: '密码错误' }, outputs: [], nextBlock: null },
      ], response: null,
    }),
    blockDefinitions: { lookup: { executor: async () => ({ user: { id: 1, password_hash: 'secret-hash', refreshToken: 'secret-refresh' } }), allowedOutputs: ['user'] } },
  }))
  app.use(router)
  const server = createServer(toNodeListener(app)); servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/login?__debug=1`)).json()
}

describe('runtime safety boundaries', () => {
  it('does not disclose login lookup results to an unauthenticated debug request', async () => {
    const response = await fetchDebug()
    expect(response.ok).toBe(false)
    expect(response).not.toHaveProperty('debug')
    expect(JSON.stringify(response)).not.toContain('secret-hash')
  })
  it('redacts credentials even when debug is explicitly authorized', async () => {
    const response = await fetchDebug(async () => true)
    expect(response.debug.nextBlock.outputs.user).toEqual({ id: 1, password_hash: '[redacted]', refreshToken: '[redacted]' })
  })
  it('keeps generated bearer and recovery material out of authorized intermediate debug steps', async () => {
    const app=createApp(),router=createRouter()
    router.use('/api/:apiJsonUuid',createMokelayOrchestrationHandler({authorizeDebug:async()=>true,loadApiJson:async()=>({uuid:'token',method:'GET',blocks:[{uuid:'starter',nextBlock:'generate'},{uuid:'generate',functionName:'randomId',inputs:{format:'token',bytes:16,encoding:'hex'},outputs:['value'],nextBlock:null}],response:{token:{template:'{{blocks.generate.outputs.value}}'}}})}))
    app.use(router);const server=createServer(toNodeListener(app));servers.push(server);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done))
    const response=await(await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/token?__debug=1`)).json()
    expect(response).toMatchObject({ok:true,data:{token:expect.stringMatching(/^[0-9a-f]{32}$/)}})
    expect(response.debug.nextBlock.outputs.value).toBe('[redacted]')
    expect(JSON.stringify(response.debug)).not.toContain(response.data.token)
  })
  it('bounds debug values and hides explicit sensitive fields', () => {
    expect(redactDebugValue({ value: 'hidden', authorization: 'bearer', child: { codeVerifier: 'code' }, bytes: Buffer.from('test') }, ['value']))
      .toEqual({ value: '[redacted]', authorization: '[redacted]', child: { codeVerifier: '[redacted]' }, bytes: { type: 'Buffer', byteLength: 4 } })
  })

  it('redacts cross-module step-up proofs in nested payloads and URLs', () => {
    const value = redactDebugValue({ body: { step_up_grant: 'synthetic-proof', stepUpGrant: 'synthetic-proof' }, url: 'https://example.test/callback?step_up_grant=synthetic-proof&fixed=1' })
    expect(JSON.stringify(value)).not.toContain('synthetic-proof')
    expect(value).toMatchObject({ body: { step_up_grant: '[redacted]', stepUpGrant: '[redacted]' } })
    expect(JSON.stringify(value)).toContain('fixed=1')
  })
  it('redacts private object locations and request capabilities in nested results and URLs', () => {
    const value = redactDebugValue({ result: { object_key: 'private-object', versionKey: 'private-version', bucket: 'private-bucket', targetRef: 'private-capability', size_bytes: '13' },
      url: 'https://example.test/file?object_key=private-object&version_key=private-version&targetRef=private-capability&size=13' })
    expect(JSON.stringify(value)).not.toMatch(/private-(object|version|bucket|capability)/)
    expect(value).toMatchObject({ result: { size_bytes: '13', object_key: '[redacted]', versionKey: '[redacted]', bucket: '[redacted]', targetRef: '[redacted]' } })
  })
  it.each([executeUpdateBlock, executeDeleteBlock])('refuses a write whose optional filter disappears', async executor => {
    const executeSql = vi.fn()
    await expect(executor({ databaseType: 'postgres', executeSql, inputs: {
      table: 'items', fields: { title: 'changed' },
      conditions: [{ group: false, fieldName: 'tenant_id', fieldValue: null, conditionType: 'EQ', optional: true }],
    } } as unknown as BlockExecutorInput)).rejects.toMatchObject({ data: { code: 'BLOCK_WRITE_UNSCOPED' } })
    expect(executeSql).not.toHaveBeenCalled()
  })
  it('uses only explicitly published host configuration', () => {
    vi.stubEnv('PRIVATE_PASSWORD', 'must-not-leak')
    expect(() => envValueProcessor({ value: null, params: ['PRIVATE_PASSWORD'], label: 'test' })).toThrow('未被宿主公开')
    expect(envValueProcessor({ value: null, params: ['PUBLIC_PREFIX'], label: 'test', context: { params: {}, now: '', blocks: {}, publicConfig: { PUBLIC_PREFIX: 'assets' } } })).toBe('assets')
  })
  it('upserts on a composite key without assuming timestamp columns', async () => {
    const queries: string[] = []
    const result = await executeUpsertBlock({ databaseType: 'postgres', inputs: {
      table: 'receipts', idField: 'id', fields: { id: 1, tenant_id: 2, key: 'a', result: 'ok' },
      conflictFields: ['tenant_id', 'key'], updateFields: ['result'],
    }, executeSql: async query => { queries.push(new PgDialect().sqlToQuery(query).sql); return { databaseType: 'postgres', rows: [{ id: 1 }] } } } as BlockExecutorInput)
    expect(result.uuid).toBe(1)
    expect(queries[0]).toContain('ON CONFLICT ("tenant_id", "key") DO UPDATE SET "result" = "excluded"."result"')
    expect(queries[0]).not.toContain('updated_at')
  })
  it('reports do-nothing conflicts without inventing an inserted ID', async () => {
    const result = await executeUpsertBlock({ databaseType: 'postgres', inputs: {
      table: 'receipts', idField: 'id', fields: { id: 1 }, conflictAction: 'doNothing',
    }, executeSql: async () => ({ databaseType: 'postgres', rows: [] }) } as unknown as BlockExecutorInput)
    expect(result).toEqual({ uuid: null, skipped: true })
  })
  it('runs cascade deletion in the caller transaction without opening another transaction', async () => {
    const executeSql = vi.fn(async () => ({ databaseType: 'postgres', rows: [] }))
    const withTransaction = vi.fn()
    const result = await executeCascadeDeleteBlock({ databaseType: 'postgres', inTransaction: true, executeSql, withTransaction,
      processValue: async value => value, inputs: { root: { id: 'root', table: 'items', keyField: 'id', conditions: [{ group: false, fieldName: 'id', conditionType: 'EQ', fieldValue: 1 }] } },
    } as unknown as BlockExecutorInput)
    expect(result.totalAffected).toBe(0)
    expect(executeSql).toHaveBeenCalledOnce()
    expect(withTransaction).not.toHaveBeenCalled()
  })
})
