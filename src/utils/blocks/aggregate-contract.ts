// Pure contract rules shared with the API editor; no database or browser APIs.
export const aggregateOperations = ['count', 'sum', 'avg', 'min', 'max'] as const
export const aggregateLimits = { metrics: 32, groups: 8, rows: 1000, order: 40, existsDepth: 4, existsNodes: 16, correlations: 8, conditions: 256 } as const
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const identifier = (value: unknown) => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
const alias = (value: unknown) => identifier(value) && !['__proto__', 'constructor', 'prototype'].includes(String(value))

export const aggregateCorrelationOperators = ['EQ', 'NEQ', 'LT', 'LE', 'GT', 'GE'] as const
export type AggregateCorrelation = {
  localField: string
  foreignField: string
  operator: typeof aggregateCorrelationOperators[number]
}

export type AggregateExists = {
  table: string
  localFields: string[]
  foreignFields: string[]
  correlations?: AggregateCorrelation[]
  conditions?: unknown[]
  negate?: boolean
  exists?: AggregateExists[]
}

/** Correlations and table names are static configuration. Only predicate values
 * may be templated; every referenced table is known before any write occurs. */
export function aggregateExistsError(value: unknown, allowTemplates = false, baseConditions?: unknown): string | null {
  let nodes = 0, conditions = 0
  const template = (v: unknown) => allowTemplates && object(v) && typeof v.template === 'string'
  const checkConditions = (items: unknown, depth = 0): boolean => {
    if (items === undefined) return true
    if (!Array.isArray(items) || depth > 8) return false
    return items.every(item => {
      if (++conditions > aggregateLimits.conditions || !object(item)) return false
      if (item.group === true) return Object.keys(item).every(k => ['group', 'groupType', 'groups'].includes(k))
        && ['AND', 'OR'].includes(String(item.groupType)) && Array.isArray(item.groups) && item.groups.length > 0 && checkConditions(item.groups, depth + 1)
      if (item.group !== false || !identifier(item.fieldName) || !Object.hasOwn(item, 'fieldValue')
        || Object.keys(item).some(k => !['group', 'fieldName', 'fieldValue', 'conditionType', 'optional'].includes(k))
        || (item.optional !== undefined && typeof item.optional !== 'boolean')
        || !['GE', 'GT', 'LE', 'LT', 'NEQ', 'EQ', 'NOTIN', 'IN', 'LIKE', 'STARTSWITH', 'CONTAINS', 'ISNULL', 'NOTNULL'].includes(String(item.conditionType))) return false
      if (template(item.fieldValue)) return true
      if (item.optional === true && (item.fieldValue == null || item.fieldValue === '' || Array.isArray(item.fieldValue) && !item.fieldValue.length)) return true
      if (['IN', 'NOTIN'].includes(String(item.conditionType))) return Array.isArray(item.fieldValue) && item.fieldValue.length > 0
      if (['STARTSWITH', 'CONTAINS'].includes(String(item.conditionType))) return typeof item.fieldValue === 'string' && item.fieldValue.length > 0
      return true
    })
  }
  const visit = (items: unknown, depth: number): boolean => {
    if (items === undefined) return true
    if (!Array.isArray(items) || depth > aggregateLimits.existsDepth) return false
    return items.every(item => {
      if (++nodes > aggregateLimits.existsNodes || !object(item)
        || Object.keys(item).some(k => !['table', 'localFields', 'foreignFields', 'correlations', 'conditions', 'negate', 'exists'].includes(k))
        || typeof item.table !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/.test(item.table)
        || (item.negate !== undefined && typeof item.negate !== 'boolean')) return false
      const correlations = item.correlations
      if (correlations !== undefined && (!Array.isArray(correlations) || !correlations.length || correlations.length > aggregateLimits.correlations
        || correlations.some(c => !object(c) || Object.keys(c).sort().join(',') !== 'foreignField,localField,operator'
          || !identifier(c.localField) || !identifier(c.foreignField) || !(aggregateCorrelationOperators as readonly unknown[]).includes(c.operator))
        || new Set(correlations.map(c => JSON.stringify([c.localField, c.operator, c.foreignField]))).size !== correlations.length)) return false
      const local = item.localFields, foreign = item.foreignFields
      return Array.isArray(local) && local.length > 0 && local.length <= 8 && local.every(identifier)
        && Array.isArray(foreign) && foreign.length === local.length && foreign.every(identifier)
        && new Set(local).size === local.length && new Set(foreign).size === foreign.length
        && checkConditions(item.conditions) && visit(item.exists, depth + 1)
    })
  }
  return checkConditions(baseConditions) && visit(value, 1) ? null : '聚合 EXISTS 需要静态表名、匹配的等值关联列、静态列比较和合法条件；最多 4 层、16 个子查询、每项 8 个列比较及 256 个条件。'
}

export function aggregateExistsTables(value: unknown): string[] {
  const issue = aggregateExistsError(value, true)
  if (issue) throw new Error(issue)
  const collect = (items: AggregateExists[] = []): string[] => items.flatMap(item => [item.table, ...collect(item.exists)])
  return collect(value as AggregateExists[] | undefined)
}

export function aggregateSelectionError(inputs: Record<string, unknown>, allowTemplates = false): string | null {
  const existsError = aggregateExistsError(inputs.exists, allowTemplates, Array.isArray(inputs.exists) && inputs.exists.length ? inputs.conditions : undefined)
  if (existsError) return existsError
  const template = (value: unknown) => allowTemplates && object(value) && typeof value.template === 'string'
  const metrics = inputs.metrics, groups = inputs.groupBy === undefined ? [] : inputs.groupBy
  const order = inputs.orderBy === undefined ? [] : inputs.orderBy
  const budget = inputs.maxGroups === undefined ? aggregateLimits.rows : inputs.maxGroups
  if (!template(budget) && (typeof budget !== 'number' || !Number.isInteger(budget) || budget < 1 || budget > aggregateLimits.rows)) return '聚合分组预算必须为 1–1000 的整数。'
  if (!template(metrics) && (!Array.isArray(metrics) || !metrics.length || metrics.length > aggregateLimits.metrics)) return '聚合需要 1–32 项指标。'
  if (!template(groups) && (!Array.isArray(groups) || groups.length > aggregateLimits.groups)) return '聚合最多允许 8 个分组字段。'
  if (!template(order) && (!Array.isArray(order) || order.length > aggregateLimits.order)) return '聚合最多允许 40 项排序。'
  const names: string[] = []
  let known = !template(metrics) && !template(groups)
  if (Array.isArray(groups)) for (const name of groups) {
    if (template(name)) { known = false; continue }
    if (!alias(name)) return '聚合分组字段必须是有效列名。'
    names.push(String(name))
  }
  if (Array.isArray(metrics)) for (const metric of metrics) {
    if (template(metric)) { known = false; continue }
    if (!object(metric) || Object.keys(metric).some(key => !['operation', 'field', 'as', 'distinct'].includes(key))) return '聚合指标只允许 operation、field、as 和 distinct。'
    if (!template(metric.operation) && !(aggregateOperations as readonly unknown[]).includes(metric.operation)) return '不支持的聚合函数。'
    if (!template(metric.as) && !alias(metric.as)) return '聚合指标需要有效输出别名。'
    if (template(metric.as)) known = false; else names.push(String(metric.as))
    if (metric.distinct !== undefined && !template(metric.distinct) && typeof metric.distinct !== 'boolean') return 'distinct 必须为布尔值。'
    if (metric.field === undefined) {
      if (!template(metric.operation) && metric.operation !== 'count' || metric.distinct === true) return '只有非 DISTINCT 的 count 可省略字段。'
    } else if (!template(metric.field) && !identifier(metric.field)) return '聚合字段必须是有效列名。'
  }
  if (new Set(names).size !== names.length) return '聚合输出名须唯一，不能与分组字段重名。'
  if (Array.isArray(order)) for (const item of order) {
    if (template(item)) continue
    if (!object(item) || Object.keys(item).some(key => !['fieldName', 'direction'].includes(key))) return '聚合排序只允许 fieldName 和 direction。'
    if (!template(item.fieldName) && (!alias(item.fieldName) || known && !names.includes(String(item.fieldName)))) return '聚合排序只能引用分组字段或聚合别名。'
    if (!template(item.direction) && !['ASC', 'DESC'].includes(String(item.direction))) return '聚合排序方向必须为 ASC 或 DESC。'
  }
  return null
}
