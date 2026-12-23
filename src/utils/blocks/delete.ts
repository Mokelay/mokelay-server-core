import { mysqlConditions } from './mysql-values.js'
import { sql } from 'drizzle-orm'
import { type BlockExecutor } from '../orchestration-schema.js'
import {
  requireWriteWhere,
  getConditions,
  identifierSql,
  requireDatabaseType,
} from './shared.js'

/**
 * @serverBlockDoc
 * {
 *   "version": 1,
 *   "functionName": "delete",
 *   "displayName": "删除记录",
 *   "category": "database",
 *   "description": "删除 table 中满足 conditions 的记录，并返回影响行数。",
 *   "inputs": [
 *     { "key": "datasource", "type": "string", "required": true, "description": "数据源名称，对应 ${datasource}_DATABASE_URL。" },
 *     { "key": "table", "type": "string", "required": true, "description": "数据库表名，支持 schema.table。" },
 *     { "key": "conditions", "type": "OrchestrationCondition[]", "required": true, "description": "必须保留至少一个有效过滤条件；空条件或所有可选条件被忽略时拒绝执行。" }
 *   ],
 *   "outputs": [
 *     { "key": "affected", "type": "number", "description": "删除影响行数。" }
 *   ],
 *   "errors": [
 *     { "code": "BLOCK_INVALID_TABLE", "description": "table 为空或不是合法 SQL 标识符。" },
 *     { "code": "BLOCK_INVALID_CONDITIONS", "description": "conditions 不符合编排条件结构。" }
 *   ],
 *   "config": [],
 *   "runtime": [
 *     { "key": "requiresDatasource", "type": "boolean", "value": true, "description": "需要 datasource，并使用对应数据库连接执行 SQL。" }
 *   ],
 *   "examples": [
 *     { "title": "按 uuid 删除页面", "block": { "uuid": "delete_page", "functionName": "delete", "inputs": { "datasource": "Mokelay", "table": "pages", "conditions": [{ "group": false, "fieldName": "uuid", "fieldValue": { "template": "{{request.body.uuid}}" }, "conditionType": "EQ" }] }, "outputs": ["affected"], "nextBlock": null } }
 *   ]
 * }
 */
export const executeDeleteBlock: BlockExecutor = async ({ inputs, executeSql, databaseType }) => {
  const actualDatabaseType = requireDatabaseType(databaseType)
  const table = identifierSql(inputs.table, 'table', 'BLOCK_INVALID_TABLE')
  const conditions = databaseType === 'mysql' ? await mysqlConditions(getConditions(inputs.conditions), inputs, executeSql) : getConditions(inputs.conditions)
  const where = requireWriteWhere(conditions)
  const result = actualDatabaseType === 'postgres'
    ? await executeSql(sql`DELETE FROM ${table} WHERE ${where} RETURNING 1 AS affected_marker`)
    : await executeSql(sql`DELETE FROM ${table} WHERE ${where}`)

  return { affected: actualDatabaseType === 'postgres' ? result.rows.length : result.affectedRows ?? 0 }
}
