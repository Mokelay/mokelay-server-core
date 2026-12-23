import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { mokelayError } from '../mokelay-error.js'
import type { BlockExecutor, OrchestrationCondition } from '../orchestration-schema.js'
import { mysqlConditions } from './mysql-values.js'
import { aggregateLimits, aggregateOperations, aggregateSelectionError, type AggregateExists, type AggregateCorrelation } from './aggregate-contract.js'
import { buildWhereSql, getConditions, identifierSql, requireDatabaseType } from './shared.js'

const field = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
const alias = field.refine(value => !['__proto__', 'constructor', 'prototype'].includes(value))
const metric = z.union([
  z.object({ operation: z.literal('count'), as: alias, distinct: z.literal(false).optional() }).strict(),
  z.object({ operation: z.enum(aggregateOperations), field, as: alias, distinct: z.boolean().optional() }).strict(),
])
export const aggregateInputs = z.object({
  datasource: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  table: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/),
  metrics: z.array(metric).min(1).max(aggregateLimits.metrics),
  groupBy: z.array(alias).max(aggregateLimits.groups).default([]),
  conditions: z.array(z.unknown()).optional(),
  exists: z.array(z.unknown()).optional(),
  orderBy: z.array(z.object({ fieldName: alias, direction: z.enum(['ASC', 'DESC']) }).strict()).max(aggregateLimits.order).optional(),
  maxGroups: z.number().int().min(1).max(aggregateLimits.rows).default(aggregateLimits.rows),
}).strict()

/**
 * @serverBlockDoc
 * {"version":1,"functionName":"aggregate","displayName":"聚合查询","category":"database","description":"在当前事务和租户上下文中执行 COUNT/SUM/AVG/MIN/MAX，可按字段分组。聚合值保留数据库文本精度，空集的 SUM/AVG/MIN/MAX 返回 null，COUNT 返回字符串 0。超过分组预算时拒绝部分结果。",
 * "inputs":[{"key":"datasource","type":"string","required":true},{"key":"table","type":"string","required":true},{"key":"metrics","type":"Array<{operation:'count'|'sum'|'avg'|'min'|'max',field?:string,as:string,distinct?:boolean}>","required":true,"description":"1–32 项；只有非 DISTINCT 的 count 可省略 field，表示 COUNT(*)。as 必须唯一且不能与分组字段重名。"},{"key":"groupBy","type":"string[]","required":false,"description":"最多 8 个不重复的字段，默认不分组。"},{"key":"conditions","type":"OrchestrationCondition[]","required":false},{"key":"exists","type":"AggregateExists[]","required":false,"description":"相关 EXISTS/NOT EXISTS 过滤；每项 table、localFields、foreignFields 为静态配置，可附 correlations:[{localField,foreignField,operator}]（每项最多8个，operator仅EQ/NEQ/LT/LE/GT/GE）、conditions、negate和嵌套exists。等值列与correlations均为当前父表列 对比 子表列，全部以AND合并；NULL沿用SQL三值语义，不自动变为相等。最多4层/16项，只过滤不倍增基表聚合，每个子表均须能力授权。"},{"key":"orderBy","type":"OrderBy[]","required":false,"description":"仅允许输出中的分组字段或聚合别名。默认按分组字段升序。"},{"key":"maxGroups","type":"number","required":false,"defaultValue":1000,"description":"1–1000，超出即报错，不静默截断。"}],
 * "outputs":[{"key":"datas","type":"Record<string,unknown>[]","description":"分组字段保留驱动类型；所有聚合值为数据库文本表示或 null，避免 64 位整数和十进制被 JavaScript number 截断。"}],
 * "errors":[{"code":"BLOCK_INVALID_FIELDS","description":"聚合输出名重复、分组字段重复或排序不引用输出字段。"},{"code":"BLOCK_INVALID_CONDITIONS","description":"过滤条件不合法。"},{"code":"RUNTIME_LIMIT_EXCEEDED","description":"匹配的分组数超出 maxGroups。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":true}],
 * "examples":[{"title":"汇总预占量","block":{"uuid":"reserved","functionName":"aggregate","inputs":{"datasource":"Lark","table":"feishu_admin.quota_reservation","metrics":[{"operation":"sum","field":"quantity","as":"reserved"}]},"outputs":["datas"],"nextBlock":null}}]}
 */
export const executeAggregateBlock: BlockExecutor = async ({ inputs, executeSql, databaseType }) => {
  const dialect = requireDatabaseType(databaseType)
  const p = aggregateInputs.parse(inputs)
  const selectionError = aggregateSelectionError(p)
  if (selectionError) throw mokelayError('BLOCK_INVALID_FIELDS', selectionError, 400)
  const table = identifierSql(p.table, 'table', 'BLOCK_INVALID_TABLE')
  const conditions = dialect === 'mysql'
    ? await mysqlConditions(getConditions(p.conditions), p, executeSql) : getConditions(p.conditions)
  const filters = (p.exists ?? []) as AggregateExists[]
  const baseAlias = filters.length ? '_mk_aggregate_base' : undefined
  const columnSql = (name: string, qualifier?: string) => qualifier ? sql`${sql.identifier(qualifier)}.${sql.identifier(name)}` : sql.identifier(name)
  const qualify = (items: OrchestrationCondition[], name: string): OrchestrationCondition[] => items.map(item => item.group
    ? { ...item, groups: qualify(item.groups, name) } : { ...item, fieldName: name + '.' + item.fieldName })
  // Every operator is a fixed SQL token; field names pass the shared strict
  // identifier contract. Values remain bound by the existing condition builder.
  const correlated = (comparison: AggregateCorrelation, parent: string, child: string): SQL => {
    const left = columnSql(comparison.localField, parent), right = columnSql(comparison.foreignField, child)
    switch (comparison.operator) {
      case 'EQ': return sql`${left} = ${right}`
      case 'NEQ': return sql`${left} <> ${right}`
      case 'LT': return sql`${left} < ${right}`
      case 'LE': return sql`${left} <= ${right}`
      case 'GT': return sql`${left} > ${right}`
      case 'GE': return sql`${left} >= ${right}`
      default: throw mokelayError('BLOCK_INVALID_CONDITIONS', 'EXISTS 列比较运算符未获支持。', 400)
    }
  }
  let index = 0
  const filterSql = async (filter: AggregateExists, parent: string): Promise<SQL> => {
    const alias = '_mk_aggregate_' + index++
    const predicates = filter.localFields.map((local, i) => sql`${columnSql(local, parent)} = ${columnSql(filter.foreignFields[i]!, alias)}`)
    for (const comparison of filter.correlations ?? []) predicates.push(correlated(comparison, parent, alias))
    const raw = getConditions(filter.conditions)
    const encoded = dialect === 'mysql' ? await mysqlConditions(raw, { datasource: p.datasource, table: filter.table }, executeSql) : raw
    const where = buildWhereSql(qualify(encoded, alias))
    if (where) predicates.push(sql`(${where})`)
    for (const nested of filter.exists ?? []) predicates.push(await filterSql(nested, alias))
    return sql`${filter.negate ? sql`NOT EXISTS` : sql`EXISTS`} (SELECT 1 FROM ${identifierSql(filter.table, 'exists.table', 'BLOCK_INVALID_TABLE')} AS ${sql.identifier(alias)} WHERE ${sql.join(predicates, sql` AND `)})`
  }
  const whereParts: SQL[] = []
  const where = buildWhereSql(baseAlias ? qualify(conditions, baseAlias) : conditions)
  if (where) whereParts.push(where)
  for (const filter of filters) whereParts.push(await filterSql(filter, baseAlias!))
  const expressions = new Map<string, SQL>()
  const metrics = p.metrics.map(value => {
    const column = 'field' in value ? columnSql(value.field, baseAlias) : sql.raw('*')
    const expression = sql`${sql.raw(value.operation.toUpperCase())}(${value.distinct ? sql`DISTINCT ` : sql``}${column})`
    expressions.set(value.as, expression)
    const exact = dialect === 'mysql' ? sql`CAST(${expression} AS CHAR)` : sql`CAST(${expression} AS TEXT)`
    return sql`${exact} AS ${sql.identifier(value.as)}`
  })
  const selected = [...p.groupBy.map(name => columnSql(name, baseAlias)), ...metrics]
  let query = sql`SELECT ${sql.join(selected, sql`, `)} FROM ${table}`
  if (baseAlias) query = sql`${query} AS ${sql.identifier(baseAlias)}`
  if (whereParts.length) query = sql`${query} WHERE ${sql.join(whereParts.map(part => sql`(${part})`), sql` AND `)}`
  if (p.groupBy.length) query = sql`${query} GROUP BY ${sql.join(p.groupBy.map(name => columnSql(name, baseAlias)), sql`, `)}`
  const order = p.orderBy?.length ? p.orderBy : p.groupBy.map(fieldName => ({ fieldName, direction: 'ASC' as const }))
  // Sort using the native aggregate type; sorting its text projection would
  // incorrectly put a total of 10 before 2.
  if (order.length) query = sql`${query} ORDER BY ${sql.join(order.map(value => sql`${expressions.get(value.fieldName) ?? columnSql(value.fieldName, baseAlias)} ${sql.raw(value.direction)}`), sql`, `)}`
  const { rows } = await executeSql(sql`${query} LIMIT ${p.maxGroups + 1}`)
  if (rows.length > p.maxGroups) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', '聚合查询超过分组预算。', 400)
  return { datas: rows }
}
