import { sql } from 'drizzle-orm'
import type { SqlExecutor, OrchestrationCondition } from '../orchestration-schema.js'
import { mysqlPhysicalSchema, mysqlRuntimePolicy } from '../mysql-runtime.js'
import { mokelayError } from '../mokelay-error.js'

type Column = { name: string, type: string, defaultValue: unknown, extra: string }
// INFORMATION_SCHEMA exposes only columns granted to the executing DB role.
// A host may inject an operator/Worker transaction while the logical datasource
// still points at its default Web pool. Cache against the actual executor, never
// that unrelated pool, and let completed transaction executors be collected.
const cache = new WeakMap<SqlExecutor, Map<string, Promise<Column[]>>>()
const metadataOwners = new WeakMap<SqlExecutor, SqlExecutor>()

/** Internal execution wrappers may share column metadata only when they use
 * the same actual transaction executor/DB role. Queries still go through the
 * wrapper, preserving its deadline checks; rows and permissions are not cached.
 * Never infer this identity from a datasource or a default connection pool. */
export function inheritMysqlMetadataCache(wrapper: SqlExecutor, transaction: SqlExecutor): void {
  const owner = metadataOwners.get(transaction) ?? transaction
  if (wrapper === owner) return
  const previous = metadataOwners.get(wrapper)
  if (previous === owner) return
  if (previous || cache.has(wrapper)) throw new Error('SQL metadata identity cannot be rebound')
  metadataOwners.set(wrapper, owner)
}

export async function mysqlColumns(datasource: string, table: string, execute: SqlExecutor): Promise<Column[]> {
  const owner = metadataOwners.get(execute) ?? execute
  let tables = cache.get(owner)
  if (!tables) { tables = new Map(); cache.set(owner, tables) }
  const parts = table.split('.')
  const name = parts.at(-1)!
  const schema = parts.length === 2 ? mysqlPhysicalSchema(datasource, parts[0]!) : undefined
  const key = JSON.stringify([datasource, schema ?? null, name])
  if (!tables.has(key)) {
    const query = execute<Column>(sql`SELECT COLUMN_NAME AS name, DATA_TYPE AS type, COLUMN_DEFAULT AS defaultValue, EXTRA AS extra
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=${schema === undefined ? sql`DATABASE()` : sql`${schema}`} AND TABLE_NAME=${name}`)
      .then(result => result.rows)
    tables.set(key, query)
    query.catch(() => { if (tables!.get(key) === query) tables!.delete(key) })
  }
  return tables.get(key)!
}

const temporalValue = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/

// A false result must imply encode(value, type) === value for every type.
// Keep the temporal syntax shared, including invalid instants that must still
// be rejected on time columns, and preserve JSON number/boolean handling.
function needsColumnType(value: unknown) {
  return typeof value === 'number' || typeof value === 'boolean' || value instanceof Date
    || (typeof value === 'string' && temporalValue.test(value))
}

function requiresConditionMetadata(condition: OrchestrationCondition): boolean {
  if (condition.group) return condition.groups.some(requiresConditionMetadata)
  const value = condition.fieldValue
  return Array.isArray(value) ? value.some(needsColumnType) : needsColumnType(value)
}

function encode(value: unknown, type: string | undefined) {
  if (value == null) return value
  if (type === 'json' && ['boolean', 'number'].includes(typeof value)) {
    if (typeof value === 'number' && !Number.isFinite(value)) throw mokelayError('BLOCK_INVALID_FIELDS', 'JSON 数字必须是有限值。', 400)
    return JSON.stringify(value)
  }
  if (!['datetime', 'timestamp'].includes(type ?? '')) return value
  if (value instanceof Date) return value.toISOString().replace('T', ' ').replace('Z', '')
  if (typeof value !== 'string') return value
  // Only typed temporal columns are converted. JSON and text values retain
  // their exact bytes; fractional microseconds are preserved across offsets.
  const match = temporalValue.exec(value)
  if (!match) return value
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) throw mokelayError('BLOCK_INVALID_FIELDS', 'MySQL 时间字段需要有效时间点。', 400)
  return date.toISOString().slice(0, 19).replace('T', ' ') + '.' + (match[3] ?? '').padEnd(6, '0')
}

export async function mysqlFields(fields: Record<string, unknown>, inputs: Record<string, unknown>, execute: SqlExecutor) {
  const datasource = String(inputs.datasource)
  if (!mysqlRuntimePolicy(datasource)) return fields
  const columns = new Map((await mysqlColumns(datasource, String(inputs.table), execute)).map(c => [c.name, c.type]))
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encode(value, columns.get(key))]))
}

export async function mysqlConditions(conditions: OrchestrationCondition[], inputs: Record<string, unknown>, execute: SqlExecutor) {
  const datasource = String(inputs.datasource)
  if (!mysqlRuntimePolicy(datasource) || !conditions.some(requiresConditionMetadata)) return conditions
  const columns = new Map((await mysqlColumns(datasource, String(inputs.table), execute)).map(c => [c.name, c.type]))
  const relations = Array.isArray(inputs.relations) ? inputs.relations : []
  for (const relation of relations) {
    if (typeof relation?.table !== 'string' || typeof relation?.alias !== 'string') continue
    for (const column of await mysqlColumns(datasource, relation.table, execute)) columns.set(relation.alias + '.' + column.name, column.type)
  }
  const convert = (condition: OrchestrationCondition): OrchestrationCondition => {
    if (condition.group) return { ...condition, groups: condition.groups.map(convert) }
    if (!('fieldValue' in condition)) return condition
    const typ = columns.get(condition.fieldName)
    return { ...condition, fieldValue: Array.isArray(condition.fieldValue)
      ? condition.fieldValue.map(value => encode(value, typ)) : encode(condition.fieldValue, typ) } as OrchestrationCondition
  }
  return conditions.map(convert)
}
