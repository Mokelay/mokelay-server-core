import { describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import { executeCallDbFunctionBlock } from '../src/utils/blocks/callDbFunction.js'
import { canonicalJsonProcessor } from '../src/utils/processors/canonical_json.js'
import { jsonParseProcessor } from '../src/utils/processors/json_parse.js'
import { compareProcessor } from '../src/utils/processors/compare.js'
import { executeSecretCryptoBlock } from '../src/utils/blocks/secretCrypto.js'
const proc = (fn: typeof canonicalJsonProcessor, value: unknown, params: unknown[] = []) => fn({ value, params, label: 'test' })
describe('approved routing and bounded auth calculations', () => {
  it('binds function/procedure arguments on both dialects and rejects raw SQL names', async () => {
    let query: { sql: string, params: unknown[] } | undefined
    const input = { inputs: { datasource: 'Lark', functionName: 'app.route', args: ["x'); DROP TABLE x;--", null], fields: ['tenant_id'], limit: 1 }, databaseType: 'postgres', executeSql: async (q: never) => { query = new PgDialect().sqlToQuery(q); return { databaseType: 'postgres', rows: [{ tenant_id: '7' }] } } }
    expect(await executeCallDbFunctionBlock(input as never)).toEqual({ data: { tenant_id: '7' }, datas: [{ tenant_id: '7' }] })
    expect(query).toEqual(expect.objectContaining({ sql: 'SELECT "tenant_id" FROM "app"."route"($1, $2) LIMIT $3', params: ["x'); DROP TABLE x;--", null, 1] }))
    expect(await executeCallDbFunctionBlock({ ...input, databaseType: 'mysql', executeSql: async (q: never) => { query = new MySqlDialect().sqlToQuery(q); return { databaseType: 'mysql', rows: [{ tenant_id: '7' }] } } } as never)).toEqual({ data: { tenant_id: '7' }, datas: [{ tenant_id: '7' }] })
    expect(query).toEqual(expect.objectContaining({ sql: 'CALL `app`.`route`(?, ?)', params: ["x'); DROP TABLE x;--", null] }))
    await expect(executeCallDbFunctionBlock({ ...input, databaseType: 'unsupported' } as never)).rejects.toThrow()
    await expect(executeCallDbFunctionBlock({ ...input, inputs: { ...input.inputs, functionName: 'app.route()' } } as never)).rejects.toThrow()
  })
  it('denies functions outside the host allowlist before opening a transaction', async () => {
    const transaction = vi.fn()
    const root = { schemaVersion: 2, module: 'auth', uuid: 'root', fragment: true, params: [], transaction: { datasource: 'Lark' }, blocks: [{ uuid: 'starter', nextBlock: 'fn' }, { uuid: 'fn', functionName: 'callDbFunction', inputs: { datasource: 'Lark', functionName: 'app.unauthorized', args: [], fields: ['id'] }, outputs: ['data'], nextBlock: null }], response: { result: { template: '{{blocks.fn.outputs.data}}' } } }
    await expect(executeFragmentCommand({ fragmentUuid: 'root', params: {} }, { loadApiJson: async () => root, executeTransaction: transaction, resolveCapabilities: () => ({ blocks: ['callDbFunction'], modules: ['auth'], datasources: { Lark: { read: [], write: [], functions: ['app.route'] } } }) })).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
    expect(transaction).not.toHaveBeenCalled()
  })
  it('requires independent write-function authorization and rejects writes inside a routing resolver', async () => {
    const node = { uuid: 'fn', functionName: 'callDbFunction', inputs: { datasource: 'Test', functionName: 'app.reserve', args: [], fields: ['id'], mode: 'write' as unknown }, outputs: ['data'], nextBlock: null }
    const route = { schemaVersion: 2, module: 'auth', uuid: 'route', fragment: true, params: [], transaction: { datasource: 'Test' }, blocks: [{ uuid: 'starter', nextBlock: 'fn' }, node], response: { tenantId: { template: '{{blocks.fn.outputs.data.id}}' } } }
    const child = { ...route, uuid: 'child', blocks: [{ uuid: 'starter', nextBlock: null }], response: { tenantId: '1' } }
    const root = { ...route, uuid: 'root', blocks: [{ uuid: 'starter', nextBlock: 'call' }, { uuid: 'call', functionName: 'executeFragment', inputs: { fragmentUuid: 'child', params: {}, routing: { fragmentUuid: 'route', params: {} } }, outputs: ['result'], nextBlock: null }], response: { tenantId: '1' } }
    const transaction = vi.fn(), apis: Record<string, unknown> = { route, child, root }
    const policy = { blocks: ['callDbFunction','executeFragment'], modules: ['auth'], routingFragments: ['route'], datasources: { Test: { read: [], write: [], functions: ['app.reserve'], writeFunctions: [] as string[] } } }
    const options = { context: createExecutionContext({ databaseScope: { authFlow: 'pre_auth' } }), loadApiJson: async (id: string) => apis[id], executeTransaction: transaction, resolveCapabilities: () => policy }
    await expect(executeFragmentCommand({ fragmentUuid: 'route', params: {} }, options)).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
    policy.datasources.Test.writeFunctions = ['app.reserve']
    await expect(executeFragmentCommand({ fragmentUuid: 'root', params: {} }, options)).rejects.toThrow('路由解析只能读取')
    node.inputs.mode = { template: '{{now}}' }
    await expect(executeFragmentCommand({ fragmentUuid: 'route', params: {} }, options)).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
    expect(transaction).not.toHaveBeenCalled()
  })
  it('canonicalizes key order and rejects lossy or resource-exceeding input', () => {
    expect(proc(canonicalJsonProcessor, { z: 0, a: [false, null, 'é'] })).toBe(proc(canonicalJsonProcessor, { a: [false, null, 'é'], z: 0 }))
    const circular: unknown[] = []; circular.push(circular)
    for (const value of [undefined, NaN, Infinity, new Date(), { a: undefined }, circular, 'a'.repeat(2 * 1024 * 1024)]) expect(() => proc(canonicalJsonProcessor, value)).toThrow()
    expect(proc(jsonParseProcessor, '{"a":0,"b":false}')).toEqual({ a: 0, b: false })
    expect(() => proc(jsonParseProcessor, '{a:1}')).toThrow()
  })
  it('compares 64-bit integer strings without precision loss and never coerces strict values', () => {
    expect(proc(compareProcessor, '9007199254740993', [{ operator: 'gt', type: 'integer', value: '9007199254740992' }])).toBe(true)
    expect(proc(compareProcessor, 1, [{ operator: 'eq', value: '1' }])).toBe(false)
    expect(() => proc(compareProcessor, 1, [{ operator: 'lt', value: '2' }])).toThrow()
    expect(proc(compareProcessor, '2026-12-03T00:00:00+08:00', [{ operator: 'eq', type: 'datetime', value: '2026-12-02T16:00:00Z' }])).toBe(true)
  })
  it('uses authenticated encryption with fresh nonces and discards tampered, cross-purpose or wrong-key candidates', async () => {
    const key = new Uint8Array(32).fill(7)
    const run = (operation: string, data: string, aad = 'purpose', material = key) => executeSecretCryptoBlock({ inputs: { operation, data, aad, credentialRef: 'approved' }, resolveCredential: async () => material } as never)
    const a = await run('encrypt', '{"secret":"value"}'), b = await run('encrypt', '{"secret":"value"}')
    expect(a.value).not.toBe(b.value)
    expect(await run('decrypt', a.value as string)).toEqual({ value: '{"secret":"value"}', valid: true })
    for (const result of [await run('decrypt', (a.value as string).slice(0, -4)), await run('decrypt', a.value as string, 'different'), await run('decrypt', a.value as string, 'purpose', new Uint8Array(32).fill(8))]) expect(result).toEqual({ value: null, valid: false })
  })
})
