import { createBatchError } from './create-contract.js'
import { mysqlColumns, mysqlFields } from './mysql-values.js'
import { mysqlPhysicalSchema, mysqlRuntimePolicy } from '../mysql-runtime.js'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { type BlockExecutor, type SqlExecutor } from '../orchestration-schema.js'
import { mokelayError, type MokelayErrorCode } from '../mokelay-error.js'
import {
  fieldValueSql,
  getCreateIdField,
  getFieldValues,
  identifierSql,
  isDuplicateRecordError,
  isPresentId,
  requireDatabaseType,
} from './shared.js'

// Keep legacy extension inputs; only the explicit new switch changes SQL semantics.
const singleCreateInputs = z.object({
  datasource: z.string().min(1), table: z.string().min(1), fields: z.record(z.unknown()),
  idField: z.string().min(1), conflictMessage: z.string().optional(),
  overrideSystemValue: z.boolean().optional(),
}).passthrough()
export const createInputs = z.union([singleCreateInputs, z.object({
  datasource: z.string().min(1), table: z.string().min(1), rows: z.array(z.record(z.unknown())).min(1).max(1000),
  conflictMessage: z.string().optional(),
}).passthrough()])

type MysqlColumnMetadata = {
  data_type?: unknown
  column_default?: unknown
  extra?: unknown
}

function identifierParts(value: unknown, name: string, errorCode: MokelayErrorCode) {
  if (typeof value !== 'string' || !value.trim()) {
    throw mokelayError(errorCode, `${name} 必须是非空字符串。`, 400)
  }

  const parts = value.trim().split('.').map((part) => part.trim())

  if (parts.some((part) => !part)) {
    throw mokelayError(errorCode, `${name} 不是合法 SQL 标识符。`, 400)
  }

  return parts
}

function mysqlTableMetadata(value: unknown) {
  const parts = identifierParts(value, 'table', 'BLOCK_INVALID_TABLE')

  return {
    schemaName: parts.length > 1 ? parts.at(-2) : undefined,
    tableName: parts.at(-1) as string,
  }
}

function isMysqlUuidDefault(metadata: MysqlColumnMetadata | undefined) {
  if (!metadata) {
    return false
  }

  const dataType = typeof metadata.data_type === 'string' ? metadata.data_type.toLowerCase() : ''
  const defaultValue = typeof metadata.column_default === 'string'
    ? metadata.column_default.replace(/\s+/g, '').toLowerCase().replace(/_utf8mb4/g, '').replace(/\\'/g, "'")
    : ''
  const extra = typeof metadata.extra === 'string' ? metadata.extra.toLowerCase() : ''

  return ['char', 'varchar'].includes(dataType)
    && (defaultValue === 'uuid()' || defaultValue === '(uuid())'
      || defaultValue === "lower(concat(hex(random_bytes(4)),'-',hex(random_bytes(2)),'-4',substr(hex(random_bytes(2)),2),'-',elt((1+(ord(random_bytes(1))&3)),'8','9','a','b'),substr(hex(random_bytes(2)),2),'-',hex(random_bytes(6))))")
    && !extra.includes('auto_increment')
}

async function mysqlGeneratedIdValue(
  tableValue: unknown,
  idFieldName: string,
  fields: Record<string, unknown>,
  executeSql: SqlExecutor,
  datasource: string,
) {
  if (fields[idFieldName] !== undefined && fields[idFieldName] !== null && fields[idFieldName] !== '') {
    return undefined
  }

  const table = mysqlTableMetadata(tableValue)
  const schemaFilter = table.schemaName
    ? sql`TABLE_SCHEMA = ${mysqlPhysicalSchema(datasource, table.schemaName)}`
    : sql`TABLE_SCHEMA = DATABASE()`
  const metadata = await executeSql<MysqlColumnMetadata>(
    sql`
      SELECT DATA_TYPE AS data_type, COLUMN_DEFAULT AS column_default, EXTRA AS extra
      FROM information_schema.columns
      WHERE ${schemaFilter}
        AND TABLE_NAME = ${table.tableName}
        AND COLUMN_NAME = ${idFieldName}
      LIMIT 1
    `,
  )

  return isMysqlUuidDefault(metadata.rows[0]) ? randomUUID() : undefined
}

/**
 * @serverBlockDoc
 * {
 *   "version": 1,
 *   "functionName": "create",
 *   "displayName": "创建记录",
 *   "category": "database",
 *   "description": "单条 fields 模式返回 uuid；显式 rows 模式原子插入 1–1000 条同列记录，仅返回 affected。",
 *   "inputs": [
 *     { "key": "conflictMessage", "type": "string", "required": false, "description": "唯一键冲突时以 BLOCK_UNIQUE_CONFLICT 返回此消息。" },
 *     { "key": "datasource", "type": "string", "required": true, "description": "数据源名称，对应 ${datasource}_DATABASE_URL。" },
 *     { "key": "table", "type": "string", "required": true, "description": "数据库表名，支持 schema.table。" },
 *     { "key": "fields", "type": "Record<string, unknown>", "required": false, "description": "待插入字段和值。" },
 *     { "key": "idField", "type": "string", "required": false, "description": "插入后返回或读取的唯一 ID 字段。" },
 *     { "key": "rows", "type": "Record<string, unknown>[]", "required": false, "description": "显式批量模式，1–1000 条同列 JSON 记录，最多 64 列、2 MiB；与 fields/idField/overrideSystemValue 互斥。支持整个集合模板。整批一条 SQL，不推断生成 ID。" },
 *     { "key": "overrideSystemValue", "type": "boolean", "required": false, "description": "默认 false。显式写入预留 identity；fields 必须包含非空 idField。PostgreSQL 使用 OVERRIDING SYSTEM VALUE，MySQL 使用显式 AUTO_INCREMENT 值；均保留数据库约束与可信行隔离。" }
 *   ],
 *   "outputs": [
 *     { "key": "uuid", "type": "string|number", "description": "单条模式插入记录的唯一 ID。" },
 *     { "key": "affected", "type": "number", "description": "批量模式实际插入行数。" }
 *   ],
 *   "errors": [
 *     { "code": "BLOCK_UNIQUE_CONFLICT", "description": "设置了 conflictMessage 且插入违反唯一约束。" },
 *     { "code": "BLOCK_INVALID_TABLE", "description": "table 为空或不是合法 SQL 标识符。" },
 *     { "code": "BLOCK_INVALID_FIELDS", "description": "fields 不是非空对象或字段名非法。" },
 *     { "code": "BLOCK_INVALID_ID_FIELD", "description": "idField 为空或不是合法字段名。" },
 *     { "code": "BLOCK_CREATE_MISSING_ID", "description": "插入成功但无法得到唯一 ID。" },
 *     { "code": "BLOCK_DUPLICATE_RECORD", "description": "数据库唯一约束冲突。" }
 *   ],
 *   "config": [],
 *   "runtime": [
 *     { "key": "requiresDatasource", "type": "boolean", "value": true, "description": "需要 datasource；Postgres 使用 RETURNING，MySQL 使用 insertId 或 fields/idField。" }
 *   ],
 *   "examples": [
 *     { "title": "创建页面", "block": { "uuid": "create_page", "functionName": "create", "inputs": { "datasource": "Mokelay", "table": "pages", "idField": "uuid", "fields": { "name": { "template": "{{request.body.name}}" }, "blocks": [] } }, "outputs": ["uuid"], "nextBlock": null } }
 *   ]
 * }
 */
export const executeCreateBlock: BlockExecutor = async ({ inputs, executeSql, databaseType }) => {
  const actualDatabaseType = requireDatabaseType(databaseType)
  const table = identifierSql(inputs.table, 'table', 'BLOCK_INVALID_TABLE')
  if (Object.hasOwn(inputs, 'rows')) {
    const issue = createBatchError(inputs)
    if (issue) throw mokelayError('BLOCK_INVALID_FIELDS', issue, 400)
    const rows = inputs.rows as Record<string, unknown>[]
    const names = Object.keys(rows[0]!)
    const columnSql = sql.join(names.map(name => identifierSql(name, 'rows', 'BLOCK_INVALID_FIELDS')), sql`, `)
    const values = []
    for (const row of rows) {
      const fields = actualDatabaseType === 'mysql' ? await mysqlFields(row, inputs, executeSql) : row
      values.push(sql`(${sql.join(names.map(name => fieldValueSql(fields[name], actualDatabaseType)), sql`, `)})`)
    }
    try {
      const result = await executeSql(sql`INSERT INTO ${table} (${columnSql}) VALUES ${sql.join(values, sql`, `)}${actualDatabaseType === 'postgres' ? sql` RETURNING 1 AS affected_marker` : sql``}`)
      return { affected: actualDatabaseType === 'postgres' ? result.rows.length : result.affectedRows ?? 0 }
    } catch (error) {
      if (isDuplicateRecordError(error) || (error instanceof Error && isDuplicateRecordError(error.cause))) {
        if (typeof inputs.conflictMessage === 'string' && inputs.conflictMessage.trim()) throw mokelayError('BLOCK_UNIQUE_CONFLICT', inputs.conflictMessage, 409, error)
        throw mokelayError('BLOCK_DUPLICATE_RECORD', '记录已经存在。', 409, error)
      }
      throw error
    }
  }
  const fields = { ...(databaseType === 'mysql' ? await mysqlFields(getFieldValues(inputs.fields), inputs, executeSql) : getFieldValues(inputs.fields)) }
  const idField = getCreateIdField(inputs.idField)
  if (inputs.overrideSystemValue !== undefined && typeof inputs.overrideSystemValue !== 'boolean') {
    throw mokelayError('BLOCK_INVALID_FIELDS', 'overrideSystemValue 必须是布尔值。', 400)
  }
  if (inputs.overrideSystemValue && !isPresentId(fields[idField.fieldName])) {
    throw mokelayError('BLOCK_INVALID_FIELDS', 'overrideSystemValue 需要 fields 显式包含非空 idField。', 400)
  }
  const override = inputs.overrideSystemValue ? sql`OVERRIDING SYSTEM VALUE ` : sql``
  const generatedMysqlId = actualDatabaseType === 'mysql'
    ? await mysqlGeneratedIdValue(inputs.table, idField.fieldName, fields, executeSql, String(inputs.datasource))
    : undefined

  if (generatedMysqlId) {
    fields[idField.fieldName] = generatedMysqlId
  }

  const columns = Object.keys(fields)
  const columnSql = sql.join(columns.map((field) => identifierSql(field, 'fields', 'BLOCK_INVALID_FIELDS')), sql`, `)
  const valueSql = sql.join(columns.map((field) => fieldValueSql(fields[field], actualDatabaseType)), sql`, `)

  try {
    const result = actualDatabaseType === 'postgres'
      ? await executeSql(sql`INSERT INTO ${table} (${columnSql}) ${override}VALUES (${valueSql}) RETURNING ${idField.fieldSql}`)
      : await executeSql(sql`INSERT INTO ${table} (${columnSql}) VALUES (${valueSql})`)
    let uuid = actualDatabaseType === 'postgres'
      ? result.rows[0]?.[idField.fieldName]
      : isPresentId(fields[idField.fieldName])
        ? fields[idField.fieldName]
        : isPresentId(result.insertId)
          ? result.insertId
          : fields[idField.fieldName]

    if (uuid === undefined || uuid === null || uuid === '') {
      throw mokelayError('BLOCK_CREATE_MISSING_ID', 'create Block 未返回插入记录的唯一 ID。', 500)
    }

    if (actualDatabaseType === 'mysql' && mysqlRuntimePolicy(String(inputs.datasource))) {
      const metadata = (await mysqlColumns(String(inputs.datasource), String(inputs.table), executeSql)).find(column => column.name === idField.fieldName)
      if (metadata?.type === 'bigint') {
        if (typeof uuid === 'number' && !Number.isSafeInteger(uuid)) throw mokelayError('BLOCK_CREATE_MISSING_ID', '数据库返回了不精确的 BIGINT 标识。', 500)
        uuid = String(uuid)
      }
    }

    return { uuid }
  } catch (error) {
    if (isDuplicateRecordError(error) || (error instanceof Error && isDuplicateRecordError(error.cause))) {
      if (typeof inputs.conflictMessage === 'string' && inputs.conflictMessage.trim()) {
        throw mokelayError('BLOCK_UNIQUE_CONFLICT', inputs.conflictMessage, 409, error)
      }
      throw mokelayError('BLOCK_DUPLICATE_RECORD', '记录已经存在。', 409, error)
    }

    throw error
  }
}
