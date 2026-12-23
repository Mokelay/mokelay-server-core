import { expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { aggregateInputs, executeAggregateBlock } from '../src/utils/blocks/aggregate.js'
import type { BlockExecutorInput } from '../src/utils/orchestration-schema.js'
import { aggregateExistsError, aggregateExistsTables } from '../src/utils/blocks/aggregate-contract.js'
import { assertReadScopeCapability, assertWriteScopeCapability } from '../src/utils/orchestration-compiler.js'
import { blockDefinitions } from '../src/utils/blocks/index.js'

const base = { datasource: 'Test', table: 'app.reservations', metrics: [{ operation: 'sum', field: 'amount', as: 'total' }] }
it.each(['postgres', 'mysql'] as const)('keeps %s sums exact, binds conditions and sorts numeric aggregates before text conversion', async databaseType => {
  const dialect = databaseType === 'postgres' ? new PgDialect() : new MySqlDialect()
  const executeSql = vi.fn(async query => {
    const compiled = dialect.sqlToQuery(query)
    expect(compiled.sql).toMatch(/CAST\(SUM\(.*amount.*\) AS (TEXT|CHAR)\)/)
    expect(compiled.sql).toMatch(/GROUP BY .*status.* ORDER BY SUM\(.*amount.*\) DESC LIMIT/)
    expect(compiled.sql).not.toContain("x' OR 1=1")
    expect(compiled.params).toEqual(["x' OR 1=1", 4])
    return { databaseType, rows: [{ status: 'held', total: '900719925474099312345.123456789' }] }
  })
  const result = await executeAggregateBlock({ databaseType, executeSql, inputs: { ...base, groupBy: ['status'], maxGroups: 3,
    conditions: [{ group: false, fieldName: 'tenant_id', conditionType: 'EQ', fieldValue: "x' OR 1=1" }], orderBy: [{ fieldName: 'total', direction: 'DESC' }] } } as unknown as BlockExecutorInput)
  expect(result).toEqual({ datas: [{ status: 'held', total: '900719925474099312345.123456789' }] })
  expect(executeSql).toHaveBeenCalledTimes(1)
})
it('distinguishes count of rows, count of non-null values and distinct count, retaining empty aggregate nulls', async () => {
  const executeSql = vi.fn(async query => {
    const compiled = new PgDialect().sqlToQuery(query)
    expect(compiled.sql).toContain('COUNT(*)')
    expect(compiled.sql).toContain('COUNT("amount")')
    expect(compiled.sql).toContain('COUNT(DISTINCT "amount")')
    expect(compiled.sql).not.toContain('COALESCE')
    return { databaseType: 'postgres', rows: [{ rows: '0', populated: '0', unique: '0', sum: null, mean: null, smallest: null, largest: null }] }
  })
  const result = await executeAggregateBlock({ databaseType: 'postgres', executeSql, inputs: { ...base, metrics: [
    { operation: 'count', as: 'rows' }, { operation: 'count', field: 'amount', as: 'populated' }, { operation: 'count', field: 'amount', distinct: true, as: 'unique' },
    ...[['sum', 'sum'], ['avg', 'mean'], ['min', 'smallest'], ['max', 'largest']].map(([operation, as]) => ({ operation, field: 'amount', as })),
  ] } } as unknown as BlockExecutorInput)
  expect(result.datas).toEqual([{ rows: '0', populated: '0', unique: '0', sum: null, mean: null, smallest: null, largest: null }])
})
it.each([
  { metrics: [] }, { metrics: [{ operation: 'sum', as: 'total' }] },
  { metrics: [{ operation: 'count', distinct: true, as: 'total' }] },
  { metrics: [{ operation: 'sum); DELETE FROM rows', field: 'amount', as: 'total' }] },
  { metrics: [{ operation: 'sum', field: 'amount; DROP TABLE rows', as: 'total' }] },
  { metrics: [{ operation: 'sum', field: 'amount', as: '__proto__' }] },
  { groupBy: ['state', 'state'] }, { groupBy: ['total'] },
  { orderBy: [{ fieldName: 'unselected', direction: 'ASC' }] }, { maxGroups: 0 }, { maxGroups: 1001 },
])('rejects malformed or ambiguous aggregate input before querying: %j', async patch => {
  const executeSql = vi.fn()
  await expect(executeAggregateBlock({ databaseType: 'postgres', executeSql, inputs: { ...base, ...patch } } as unknown as BlockExecutorInput)).rejects.toThrow()
  expect(executeSql).not.toHaveBeenCalled()
})
it('rejects an overflowing group result instead of returning a partial total', async () => {
  const executeSql = vi.fn(async () => ({ databaseType: 'postgres', rows: [{ status: 'a', total: '1' }, { status: 'b', total: '2' }] }))
  await expect(executeAggregateBlock({ databaseType: 'postgres', executeSql, inputs: { ...base, groupBy: ['status'], maxGroups: 1 } } as unknown as BlockExecutorInput)).rejects.toMatchObject({ data: { code: 'RUNTIME_LIMIT_EXCEEDED' } })
})
it('exposes bounded defaults in the shared component contract', () => {
  expect(aggregateInputs.parse(base)).toMatchObject({ groupBy: [], maxGroups: 1000 })
})

const ownerFilter = { table: 'app.owners', localFields: ['tenant_id', 'owner_id'], foreignFields: ['tenant_id', 'id'],
  conditions: [{ group: false, fieldName: 'name', conditionType: 'EQ', fieldValue: "owner' OR 1=1" }],
  exists: [{ table: 'app.excluded', localFields: ['tenant_id', 'id'], foreignFields: ['tenant_id', 'owner_id'], negate: true }] }
it.each(['postgres', 'mysql'] as const)('compiles bounded %s semi-joins without multiplying the aggregate', async databaseType => {
  const dialect = databaseType === 'postgres' ? new PgDialect() : new MySqlDialect()
  const executeSql = vi.fn(async query => {
    const compiled = dialect.sqlToQuery(query)
    expect(compiled.sql).toMatch(/SUM\([^)]*_mk_aggregate_base[^)]*amount/)
    expect(compiled.sql).toContain('NOT EXISTS (SELECT 1')
    expect(compiled.sql).toContain('EXISTS (SELECT 1')
    expect(compiled.sql).not.toMatch(/\bJOIN\b/)
    expect(compiled.sql).not.toContain("owner' OR 1=1")
    expect(compiled.params).toEqual(["owner' OR 1=1", 1001])
    return { databaseType, rows: [{ total: '123456789012345678901234.000001' }] }
  })
  const result = await executeAggregateBlock({ databaseType, executeSql, inputs: { ...base, exists: [ownerFilter] } } as unknown as BlockExecutorInput)
  expect(result.datas).toEqual([{ total: '123456789012345678901234.000001' }])
  expect(executeSql).toHaveBeenCalledOnce()
})
it.each([
  [{ ...ownerFilter, table: { template: '{{params.table}}' } }],
  [{ ...ownerFilter, foreignFields: ['id'] }],
  [{ ...ownerFilter, localFields: ['tenant_id', 'tenant_id'] }],
  [{ ...ownerFilter, conditions: [{ group: false, fieldName: 'outer.id', conditionType: 'EQ', fieldValue: 1 }] }],
  [{ ...ownerFilter, conditions: [{ group: false, fieldName: 'id', conditionType: 'IN', fieldValue: [] }] }],
  Array.from({ length: 17 }, () => ({ ...ownerFilter, exists: [] })),
  [{ ...ownerFilter, negate: 'false' }],
])('rejects malformed semi-join filters before SQL: %j', async exists => {
  const executeSql = vi.fn()
  await expect(executeAggregateBlock({ databaseType: 'postgres', executeSql, inputs: { ...base, exists } } as unknown as BlockExecutorInput)).rejects.toThrow()
  expect(executeSql).not.toHaveBeenCalled()
})
it('bounds recursive filters and checks every nested table against read and write scope grants', () => {
  expect(aggregateExistsTables([ownerFilter])).toEqual(['app.owners', 'app.excluded'])
  let nested = { ...ownerFilter, exists: [] as typeof ownerFilter[] }
  for (let i = 0; i < 4; i++) nested = { ...ownerFilter, exists: [nested] }
  expect(aggregateExistsError([nested])).not.toBeNull()
  const inputs = { ...base, exists: [ownerFilter] }
  const readGrant = { blocks: ['aggregate'], datasources: { Test: { read: ['app.reservations', 'app.owners'] } } }
  expect(() => assertReadScopeCapability('aggregate', blockDefinitions.aggregate!, inputs, readGrant)).toThrow('未获数据表')
  expect(() => assertWriteScopeCapability('aggregate', blockDefinitions.aggregate!, inputs, { ...readGrant, datasources: { Test: { ...readGrant.datasources.Test, write: [] } } })).toThrow('未获数据表')
  readGrant.datasources.Test.read.push('app.excluded')
  expect(() => assertReadScopeCapability('aggregate', blockDefinitions.aggregate!, inputs, readGrant)).not.toThrow()
})
