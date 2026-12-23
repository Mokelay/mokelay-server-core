import { mysqlConditions, mysqlFields } from './mysql-values.js'
import { sql } from 'drizzle-orm'
import { type BlockExecutor } from '../orchestration-schema.js'
import { mokelayError } from '../mokelay-error.js'
import { exactIncrement, updateMutationError } from './update-contract.js'
import {
  requireWriteWhere,
  fieldValueSql,
  getConditions,
  getFieldValues,
  identifierSql,
  requireDatabaseType,
} from './shared.js'

/**
 * @serverBlockDoc
 * {
 *   "version": 1,
 *   "functionName": "update",
 *   "displayName": "更新记录",
 *   "category": "database",
 *   "description": "更新有效 conditions 范围内的记录并返回影响行数；可用 increments 逐行原子递增整数列，增量与固定赋值不能指定同一列。",
 *   "inputs": [
 *     { "key": "datasource", "type": "string", "required": true, "description": "数据源名称，对应 ${datasource}_DATABASE_URL。" },
 *     { "key": "table", "type": "string", "required": true, "description": "数据库表名，支持 schema.table。" },
 *     { "key": "fields", "type": "Record<string, unknown>", "required": false, "description": "固定赋值；未配置 increments 时必须为非空对象。" },
 *     { "key": "increments", "type": "Record<string, string | number>", "required": false, "description": "1–64 个整数列及增量；有符号64位大整数用十进制文本，支持模板和负数。数据库溢出使语句失败，事务遵循所属Fragment。" },
 *     { "key": "conditions", "type": "OrchestrationCondition[]", "required": true, "description": "至少一个有效过滤条件；全部条件被忽略时拒绝写入。" }
 *   ],
 *   "outputs": [
 *     { "key": "affected", "type": "number", "description": "更新影响行数。" }
 *   ],
 *   "errors": [
 *     { "code": "BLOCK_INVALID_TABLE", "description": "table 为空或不是合法 SQL 标识符。" },
 *     { "code": "BLOCK_INVALID_FIELDS", "description": "fields 不是非空对象。" },
 *     { "code": "BLOCK_INVALID_CONDITIONS", "description": "conditions 不符合编排条件结构。" }
 *   ],
 *   "config": [],
 *   "runtime": [
 *     { "key": "requiresDatasource", "type": "boolean", "value": true, "description": "需要 datasource，并使用对应数据库连接执行 SQL。" }
 *   ],
 *   "examples": [
 *     { "title": "更新页面名称", "block": { "uuid": "update_page", "functionName": "update", "inputs": { "datasource": "Mokelay", "table": "pages", "fields": { "name": { "template": "{{request.body.name}}" } }, "conditions": [{ "group": false, "fieldName": "uuid", "fieldValue": { "template": "{{request.query.uuid}}" }, "conditionType": "EQ" }] }, "outputs": ["affected"], "nextBlock": null } }
 *   ]
 * }
 */
export const executeUpdateBlock: BlockExecutor = async ({ inputs, executeSql, databaseType }) => {
  const actualDatabaseType = requireDatabaseType(databaseType)
  const error = updateMutationError(inputs)
  if (error) throw mokelayError('BLOCK_INVALID_FIELDS', error, 400)
  const table = identifierSql(inputs.table, 'table', 'BLOCK_INVALID_TABLE')
  const rawFields = inputs.increments !== undefined && (inputs.fields === undefined || (inputs.fields !== null && typeof inputs.fields === 'object' && !Array.isArray(inputs.fields) && Object.keys(inputs.fields).length === 0)) ? {} : getFieldValues(inputs.fields)
  const fields = databaseType === 'mysql' && Object.keys(rawFields).length ? await mysqlFields(rawFields, inputs, executeSql) : rawFields
  const conditions = databaseType === 'mysql' ? await mysqlConditions(getConditions(inputs.conditions), inputs, executeSql) : getConditions(inputs.conditions)
  const where = requireWriteWhere(conditions)
  const assignments = sql.join([
    ...Object.entries(fields).map(([field, value]) => sql`${identifierSql(field, 'fields', 'BLOCK_INVALID_FIELDS')} = ${fieldValueSql(value, actualDatabaseType)}`),
    ...Object.entries(inputs.increments ?? {}).map(([field, value]) => {
      const target = identifierSql(field, 'increments', 'BLOCK_INVALID_FIELDS')
      // A MySQL string operand would otherwise promote BIGINT arithmetic to
      // DOUBLE. The explicit integer cast preserves values above 2^53.
      return sql`${target} = ${target} + CAST(${exactIncrement(value)!} AS ${sql.raw(actualDatabaseType === 'mysql' ? 'SIGNED' : 'BIGINT')})`
    }),
  ], sql`, `)

  const result = actualDatabaseType === 'postgres'
    ? await executeSql(sql`UPDATE ${table} SET ${assignments} WHERE ${where} RETURNING 1 AS affected_marker`)
    : await executeSql(sql`UPDATE ${table} SET ${assignments} WHERE ${where}`)

  return { affected: actualDatabaseType === 'postgres' ? result.rows.length : result.affectedRows ?? 0 }
}
