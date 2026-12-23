import { mysqlFields } from './mysql-values.js'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { type DatabaseType } from '../db.js'
import { mokelayError } from '../mokelay-error.js'
import { type BlockExecutor } from '../orchestration-schema.js'
import {
  fieldValueSql,
  getCreateIdField,
  getFieldValues,
  identifierSql,
  isDuplicateRecordError,
  requireDatabaseType,
} from './shared.js'

export const upsertInputs = z.object({
  datasource: z.string().min(1), table: z.string().min(1), fields: z.record(z.unknown()), idField: z.string().min(1),
  conflictFields: z.array(z.string().min(1)).min(1).optional(), conflictConstraint: z.string().min(1).optional(),
  conflictAction: z.enum(['update', 'doNothing']).optional(), updateFields: z.array(z.string().min(1)).min(1).optional(),
}).strict()

function upsertUpdateAssignmentsSql(columns: string[], idFieldName: string, databaseType: DatabaseType) {
  const updateColumns = columns.filter((column) => column !== idFieldName)
  const assignmentColumns = updateColumns.length > 0 ? updateColumns : [idFieldName]
  const assignments = assignmentColumns.map((column) => (
    databaseType === 'postgres'
      ? sql`${identifierSql(column, 'fields', 'BLOCK_INVALID_FIELDS')} = ${identifierSql(`excluded.${column}`, 'fields', 'BLOCK_INVALID_FIELDS')}`
      : sql`${identifierSql(column, 'fields', 'BLOCK_INVALID_FIELDS')} = VALUES(${identifierSql(column, 'fields', 'BLOCK_INVALID_FIELDS')})`
  ))

  return sql.join(assignments, sql`, `)
}

/**
 * @serverBlockDoc
 * {
 *   "version": 1,
 *   "functionName": "upsert",
 *   "displayName": "插入或更新记录",
 *   "category": "database",
 *   "description": "显式配置冲突目标及更新字段；不隐式写入 updated_at。PostgreSQL 支持复合目标、约束名及 doNothing。MySQL 共享事务支持复合字段目标和 doNothing，跳过时不触发 UPDATE 或推进版本。",
 *   "inputs": [
 *     { "key": "datasource", "type": "string", "required": true, "description": "数据源名称，对应 ${datasource}_DATABASE_URL。" },
 *     { "key": "table", "type": "string", "required": true, "description": "数据库表名，支持 schema.table。" },
 *     { "key": "fields", "type": "Record<string, unknown>", "required": true, "description": "写入字段和值，必须包含 idField。" },
 *     { "key": "idField", "type": "string", "required": true, "description": "唯一 ID 输出字段，默认冲突字段。" },
 *     { "key": "conflictFields", "type": "string[]", "required": false, "description": "复合唯一字段；与 conflictConstraint 互斥。MySQL 需要共享事务。" },
 *     { "key": "conflictConstraint", "type": "string", "required": false, "description": "PostgreSQL 唯一约束名称。" },
 *     { "key": "conflictAction", "type": "string", "required": false, "description": "update 或 doNothing。" },
 *     { "key": "updateFields", "type": "string[]", "required": false, "description": "从 fields 选择允许更新的字段。" }
 *   ],
 *   "outputs": [
 *     { "key": "uuid", "type": "string|number", "description": "插入或更新记录的唯一 ID；跳过时为 null。" },
 *     { "key": "skipped", "type": "boolean", "description": "是否因冲突而跳过。" }
 *   ],
 *   "errors": [
 *     { "code": "BLOCK_INVALID_TABLE", "description": "table 为空或不是合法 SQL 标识符。" },
 *     { "code": "BLOCK_INVALID_FIELDS", "description": "fields 为空、字段名非法或缺少 idField。" },
 *     { "code": "BLOCK_INVALID_ID_FIELD", "description": "idField 为空或不是合法字段名。" },
 *     { "code": "BLOCK_CREATE_MISSING_ID", "description": "写入成功但无法得到唯一 ID。" }
 *   ],
 *   "config": [],
 *   "runtime": [
 *     { "key": "requiresDatasource", "type": "boolean", "value": true, "description": "需要 datasource；Postgres 使用 ON CONFLICT，MySQL 使用 ON DUPLICATE KEY UPDATE。" }
 *   ],
 *   "examples": [
 *     { "title": "保存页面", "block": { "uuid": "upsert_page", "functionName": "upsert", "inputs": { "datasource": "Mokelay", "table": "pages", "idField": "uuid", "fields": { "uuid": { "template": "{{request.body.uuid}}" }, "name": { "template": "{{request.body.name}}" }, "blocks": { "template": "{{request.body.blocks}}" } } }, "outputs": ["uuid"], "nextBlock": null } }
 *   ]
 * }
 */
export const executeUpsertBlock: BlockExecutor = async ({ inputs, executeSql, databaseType, inTransaction }) => {
  const actualDatabaseType = requireDatabaseType(databaseType)
  const table = identifierSql(inputs.table, 'table', 'BLOCK_INVALID_TABLE')
  const fields = databaseType === 'mysql' ? await mysqlFields(getFieldValues(inputs.fields), inputs, executeSql) : getFieldValues(inputs.fields)
  const idField = getCreateIdField(inputs.idField)
  const columns = Object.keys(fields)

  if (!columns.includes(idField.fieldName)) {
    throw mokelayError('BLOCK_INVALID_FIELDS', 'fields 必须包含 idField 字段。', 400)
  }

  const columnSql = sql.join(columns.map((field) => identifierSql(field, 'fields', 'BLOCK_INVALID_FIELDS')), sql`, `)
  const valueSql = sql.join(columns.map((field) => fieldValueSql(fields[field], actualDatabaseType)), sql`, `)
  const conflictFields = inputs.conflictFields === undefined ? [idField.fieldName] : inputs.conflictFields
  if (!Array.isArray(conflictFields) || !conflictFields.length || !conflictFields.every(field => typeof field === 'string' && field.trim())) {
    throw mokelayError('BLOCK_INVALID_FIELDS', 'conflictFields 必须是非空字段数组。', 400)
  }
  if (inputs.conflictFields !== undefined && inputs.conflictConstraint !== undefined) {
    throw mokelayError('BLOCK_INVALID_FIELDS', 'conflictFields 与 conflictConstraint 不能同时指定。', 400)
  }
  const doNothing = inputs.conflictAction === 'doNothing'
  if (inputs.conflictAction !== undefined && !['update', 'doNothing'].includes(String(inputs.conflictAction))) {
    throw mokelayError('BLOCK_INVALID_FIELDS', 'conflictAction 必须为 update 或 doNothing。', 400)
  }
  if (actualDatabaseType === 'mysql' && inputs.conflictConstraint !== undefined) {
    throw mokelayError('BLOCK_SQL_UNSUPPORTED', 'MySQL 请使用 conflictFields 指定冲突目标。', 400)
  }
  const updateColumns = inputs.updateFields === undefined ? columns : inputs.updateFields
  if (!Array.isArray(updateColumns) || !updateColumns.length || !updateColumns.every(field => typeof field === 'string' && columns.includes(field))) {
    throw mokelayError('BLOCK_INVALID_FIELDS', 'updateFields 必须引用 fields 中的字段。', 400)
  }
  if (actualDatabaseType === 'mysql' && (inputs.conflictFields !== undefined || doNothing)) {
    if (!inTransaction) throw mokelayError('TRANSACTION_REQUIRED', 'MySQL 显式冲突处理需要共享事务。', 400)
    if (conflictFields.some(field => !Object.hasOwn(fields, field))) throw mokelayError('BLOCK_INVALID_FIELDS', 'conflictFields 必须引用 fields 中的字段。', 400)
    const target = sql.join(conflictFields.map(field => sql`${identifierSql(field, 'conflictFields', 'BLOCK_INVALID_FIELDS')} = ${fieldValueSql(fields[field], actualDatabaseType)}`), sql` AND `)
    // Serialize an existing target before INSERT. Otherwise duplicate INSERTs
    // acquire shared index locks and concurrent callers deadlock upgrading them.
    // Still attempt INSERT so constraints and non-target conflicts are checked;
    // a no-op UPDATE would incorrectly run triggers and advance row versions.
    if (!conflictFields.some(field => fields[field] == null)) {
      await executeSql(sql`SELECT ${idField.fieldSql} FROM ${table} WHERE ${target} LIMIT 1 FOR UPDATE`)
    }
    try {
      await executeSql(sql`INSERT INTO ${table} (${columnSql}) VALUES (${valueSql})`)
      return { uuid: fields[idField.fieldName], skipped: false }
    } catch (error) {
      if (!isDuplicateRecordError(error) || conflictFields.some(field => fields[field] == null)) throw error
      const current = await executeSql(sql`SELECT ${idField.fieldSql} FROM ${table} WHERE ${target} LIMIT 1 FOR UPDATE`)
      if (!current.rows.length) throw error
      if (doNothing) return { uuid: null, skipped: true }
      const changes = updateColumns.filter(field => field !== idField.fieldName)
      if (changes.length) {
        const set = sql.join(changes.map(field => sql`${identifierSql(field, 'updateFields', 'BLOCK_INVALID_FIELDS')} = ${fieldValueSql(fields[field], actualDatabaseType)}`), sql`, `)
        // The returned field can be one component of a composite identifier.
        // Reuse the locked conflict predicate so sibling records stay untouched.
        await executeSql(sql`UPDATE ${table} SET ${set} WHERE ${target}`)
      }
      return { uuid: current.rows[0]![idField.fieldName], skipped: false }
    }
  }
  const assignments = upsertUpdateAssignmentsSql(updateColumns, idField.fieldName, actualDatabaseType)
  const conflictTarget = inputs.conflictConstraint === undefined
    ? sql`(${sql.join(conflictFields.map(field => identifierSql(field, 'conflictFields', 'BLOCK_INVALID_FIELDS')), sql`, `)})`
    : sql`ON CONSTRAINT ${identifierSql(inputs.conflictConstraint, 'conflictConstraint', 'BLOCK_INVALID_FIELDS')}`
  const action = doNothing ? sql`DO NOTHING` : sql`DO UPDATE SET ${assignments}`
  const result = actualDatabaseType === 'postgres'
    ? await executeSql(sql`INSERT INTO ${table} (${columnSql}) VALUES (${valueSql}) ON CONFLICT ${conflictTarget} ${action} RETURNING ${idField.fieldSql}`)
    : await executeSql(sql`INSERT INTO ${table} (${columnSql}) VALUES (${valueSql}) ON DUPLICATE KEY UPDATE ${assignments}`)
  const uuid = actualDatabaseType === 'postgres'
    ? result.rows[0]?.[idField.fieldName]
    : fields[idField.fieldName]

  if (doNothing && result.rows.length === 0) return { uuid: null, skipped: true }
  if (uuid === undefined || uuid === null || uuid === '') {
    throw mokelayError('BLOCK_CREATE_MISSING_ID', 'upsert Block 未返回记录的唯一 ID。', 500)
  }

  return { uuid, skipped: false }
}
