import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it } from 'vitest'
import { orderBySql } from '../src/utils/blocks/shared.js'
import { executePageBlock } from '../src/utils/blocks/page.js'
import type { SQL } from 'drizzle-orm'
const dialects = { mysql: new MySqlDialect(), postgres: new PgDialect() }
const rendered = (query: SQL, database: keyof typeof dialects) => dialects[database].sqlToQuery(query).sql.replace(/\s+/g, ' ').trim()
it.each(['mysql', 'postgres'] as const)('keeps %s legacy nullable ordering unchanged when nulls omitted', database => {
  const sql = rendered(orderBySql([{ fieldName: 'at', direction: 'DESC' }, { fieldName: 'id' }], database)!, database)
  expect(sql).toBe(database === 'mysql' ? '`at` DESC, `id` ASC' : '"at" DESC, "id" ASC')
})
it.each(['mysql', 'postgres'] as const)('compiles explicit first and last safely for %s with opposite direction', database => {
  const first = rendered(orderBySql([{ fieldName: 'at', direction: 'ASC', nulls: 'first' }], database)!, database)
  const last = rendered(orderBySql([{ fieldName: 'at', direction: 'DESC', nulls: 'last' }], database)!, database)
  expect(first).toBe(database === 'mysql' ? '(`at` IS NULL) DESC, `at` ASC' : '"at" ASC NULLS FIRST')
  expect(last).toBe(database === 'mysql' ? '(`at` IS NULL) ASC, `at` DESC' : '"at" DESC NULLS LAST')
})
it('rejects unknown null placement and keeps hostile field text inside a quoted identifier', () => {
  for (const nulls of [null, false, 'LAST', 'last; DROP TABLE accounts', { template: '{{request.query.nulls}}' }]) {
    expect(() => orderBySql([{ fieldName: 'at', nulls }], 'mysql')).toThrow()
  }
  expect(rendered(orderBySql([{ fieldName: 'at) IS NULL; SELECT 1', nulls: 'last' }], 'mysql')!, 'mysql')).toBe('(`at) IS NULL; SELECT 1` IS NULL) ASC, `at) IS NULL; SELECT 1` ASC')
})
it.each(['mysql', 'postgres'] as const)('applies qualified relation null placement only to %s row ordering, not count', async databaseType => {
  const queries: string[] = []
  const inputs = { datasource: 'Lark', table: 'participants', fields: ['id'], relations: [
    { table: 'conversations', alias: 'conversation', type: 'inner', localField: 'conversation_id', foreignField: 'id', fields: [{ field: 'last_at', as: 'last_at' }] },
  ], orderBy: [{ fieldName: 'conversation.last_at', direction: 'DESC', nulls: 'last' }, { fieldName: 'id', direction: 'DESC' }], pageSize: 2 }
  await executePageBlock({ event: {} as never, block: { uuid: 'page', functionName: 'page', inputs, nextBlock: null }, inputs, databaseType,
    processValue: async () => { throw new Error('page must not invoke a Processor directly') },
    invokeFragment: async () => { throw new Error('page must not invoke a Fragment directly') },
    executeSql: async query => { queries.push(rendered(query, databaseType)); return { databaseType, rows: (queries.length === 2 ? [{ total: 0 }] : []) as never[] } } })
  expect(queries).toHaveLength(2)
  expect(queries[0]).toContain(databaseType === 'mysql' ? '(`conversation`.`last_at` IS NULL) ASC, `conversation`.`last_at` DESC' : '"conversation"."last_at" DESC NULLS LAST')
  expect(queries[1]).not.toContain('ORDER BY')
})
