import { expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { executeCreateBlock } from '../src/utils/blocks/create.js'
import { createBatchError } from '../src/utils/blocks/create-contract.js'
import { compileExecution } from '../src/utils/orchestration-compiler.js'
import { blockDefinitions } from '../src/utils/blocks/index.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import type { BlockExecutorInput } from '../src/utils/orchestration-schema.js'
const call = (inputs: Record<string, unknown>, executeSql = vi.fn(), databaseType = 'mysql') => executeCreateBlock({ inputs: { datasource: 'Test', table: 'items', ...inputs }, executeSql, databaseType } as unknown as BlockExecutorInput)
it.each(['mysql', 'postgres'])('binds complete rows in one atomic %s insert without inferring IDs', async databaseType => {
  const executeSql = vi.fn(async query => {
    const q = (databaseType === 'mysql' ? new MySqlDialect() : new PgDialect()).sqlToQuery(query)
    expect(q.sql).toMatch(/INSERT INTO .* VALUES \(.*\), \(/)
    expect(q.sql).not.toContain("Robert'); DROP")
    expect(q.params).toEqual(["Robert'); DROP TABLE items;--", false, null, 'Second', true, '{"n":0}'])
    expect(q.sql.includes('RETURNING 1 AS affected_marker')).toBe(databaseType === 'postgres')
    return { databaseType, rows: databaseType === 'postgres' ? [{ affected_marker: 1 }, { affected_marker: 1 }] : [], affectedRows: 2, insertId: 999 }
  })
  expect(await call({ rows: [{ name: "Robert'); DROP TABLE items;--", enabled: false, extra: null }, { extra: { n: 0 }, enabled: true, name: 'Second' }] }, executeSql, databaseType)).toEqual({ affected: 2 })
  expect(executeSql).toHaveBeenCalledTimes(1)
})
it.each([
  { rows: [] }, { rows: null }, { rows: [{}] }, { rows: [{ a: 1 }, { b: 2 }] }, { rows: [{ 'bad.name': 1 }] },
  { rows: [{ constructor: 'x' }] }, { rows: [{ a: undefined }] }, { rows: [{ a: NaN }] }, { rows: [{ a: Infinity }] },
  { rows: [{ a: 1n }] }, { rows: [{ a: new Date() }] }, { rows: [{ a: () => 1 }] }, { rows: [{ a: JSON.parse('{"__proto__":1}') }] },
  { rows: [{ a: 1 }], fields: { a: 1 } }, { rows: [{ a: 1 }], idField: 'id' }, { rows: [{ a: 1 }], overrideSystemValue: false },
  { rows: Array.from({ length: 1001 }, () => ({ a: 1 })) }, { rows: [Object.fromEntries(Array.from({ length: 65 }, (_, i) => ['f' + i, i]))] },
  { rows: [{ a: 'x'.repeat(2 * 1024 * 1024) }] }, { rows: Array(1) },
])('rejects malformed or unbounded batch before any SQL (%#)', async inputs => {
  const executeSql = vi.fn()
  await expect(call(inputs, executeSql)).rejects.toMatchObject({ data: { code: 'BLOCK_INVALID_FIELDS' } })
  expect(executeSql).not.toHaveBeenCalled()
})
it('does not execute accessors or toJSON, and rejects cyclic or hidden values', async () => {
  const getter = vi.fn(() => 1), toJSON = vi.fn(() => ({})), cyclic: any = {}; cyclic.self = cyclic
  const row = Object.defineProperty({}, 'a', { get: getter, enumerable: true })
  const hidden = Object.defineProperty({ a: 1 }, 'hidden', { value: 2 })
  for (const rows of [[row], [hidden], [{ a: cyclic }], [{ a: { toJSON } }]]) await expect(call({ rows })).rejects.toThrow()
  expect(getter).not.toHaveBeenCalled(); expect(toJSON).not.toHaveBeenCalled()
})
it('bounds both the complete JSON node count and recursion depth', () => {
  let nested: unknown = null; for (let i = 0; i < 34; i++) nested = [nested]
  expect(createBatchError({ rows: [{ a: nested }] })).toBeTruthy()
  expect(createBatchError({ rows: Array.from({ length: 1000 }, () => Object.fromEntries(Array.from({ length: 64 }, (_, i) => ['f' + i, 0]))) })).toBeTruthy()
  expect(createBatchError({ rows: Array.from({ length: 1000 }, () => ({ a: false, b: 0, c: null, d: '' })) })).toBeNull()
})
it.each([['', 'BLOCK_DUPLICATE_RECORD'], ['Already exists', 'BLOCK_UNIQUE_CONFLICT']])('maps batch duplicate failure without partial success (%s)', async (conflictMessage, code) => {
  const executeSql = vi.fn(async () => { throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' }) })
  await expect(call({ rows: [{ a: 1 }, { a: 1 }], conflictMessage }, executeSql)).rejects.toMatchObject({ data: { code } })
  expect(executeSql).toHaveBeenCalledTimes(1)
})
it('preflights the full batch shape and exclusivity while preserving row and collection templates', async () => {
  const root = { schemaVersion: 2, uuid: 'batch', module: 'test', fragment: true, params: ['rows', 'name'], transaction: { datasource: 'Test' }, blocks: [{ uuid: 'starter', nextBlock: 'insert' }, { uuid: 'insert', functionName: 'create', inputs: { datasource: 'Test', table: 'items', rows: { template: '{{params.rows}}' } }, outputs: ['affected'], nextBlock: null }], response: { count: { template: '{{blocks.insert.outputs.affected}}' } } }
  const options = { resolveCapabilities: () => ({ blocks: ['create'], modules: ['test'], datasources: { Test: { read: [], write: ['items'] } } }) }
  const compile = (value: any) => compileExecution(value, async () => value, blockDefinitions, new Set(), options, createExecutionContext())
  await expect(compile(root)).resolves.toBeTruthy()
  for (const rows of [[{ name: { template: '{{params.name}}' } }], [{ name: 0 }, { name: false }]]) {
    const valid: any = structuredClone(root); valid.blocks[1].inputs.rows = rows; await expect(compile(valid)).resolves.toBeTruthy()
  }
  for (const patch of [{ fields: { name: 'x' } }, { idField: 'id' }, { rows: [] }, { rows: [{ a: 1 }, { b: 2 }] }]) {
    const invalid: any = structuredClone(root); Object.assign(invalid.blocks[1].inputs, patch); await expect(compile(invalid)).rejects.toMatchObject({ data: { code: 'API_JSON_INVALID_SCHEMA' } })
  }
})
