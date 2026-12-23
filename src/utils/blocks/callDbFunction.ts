import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { mokelayError } from '../mokelay-error.js'
import type { BlockExecutor } from '../orchestration-schema.js'
import { identifierSql } from './shared.js'

const identifier = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/)
export const callDbFunctionInputs = z.object({
  datasource: z.string().min(1),
  functionName: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/),
  mode: z.enum(['read', 'write']).optional(),
  args: z.array(z.union([z.string().max(8192), z.number().finite(), z.boolean(), z.null()])).max(32),
  fields: z.array(identifier).min(1).max(64),
  limit: z.number().int().min(1).max(1000).default(1),
}).strict()

/**
 * @serverBlockDoc
 * {"version":1,"functionName":"callDbFunction","displayName":"调用受控数据库函数","category":"database","description":"在当前连接调用宿主白名单内的数据库原语（PostgreSQL 函数或 MySQL 单结果集过程）；参数绑定，不接受 SQL 文本。函数实现及 EXECUTE 权限由数据库发布控制。默认只读；mode=write 须经独立宿主授权，可用于预留序号，禁止网络副作用和隐藏业务流程；序号可能因回滚或重试留有空洞。","inputs":[{"key":"mode","type":"string","required":false,"description":"read（默认）或 write，必须为字面量；write 需独立宿主白名单，禁止用于路由解析。"},{"key":"datasource","type":"string","required":true},{"key":"functionName","type":"string","required":true,"description":"schema.function，必须在宿主能力清单中。"},{"key":"args","type":"unknown[]","required":true,"description":"有序标量参数，最多 32 项。"},{"key":"fields","type":"string[]","required":true},{"key":"limit","type":"number","required":false,"defaultValue":1}],"outputs":[{"key":"data","type":"object|null"},{"key":"datas","type":"object[]"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"函数未获授权。"},{"code":"BLOCK_SQL_UNSUPPORTED","description":"数据源或结果集不符合受控函数契约。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":true}],"examples":[]}
 */
export const executeCallDbFunctionBlock: BlockExecutor = async ({ inputs, executeSql, databaseType }) => {
  if (!['postgres', 'mysql'].includes(databaseType ?? '')) throw mokelayError('BLOCK_SQL_UNSUPPORTED', '不支持的受控数据库函数类型。', 400)
  const p = callDbFunctionInputs.parse(inputs)
  const fn = identifierSql(p.functionName, 'functionName', 'BLOCK_SQL_UNSUPPORTED')
  const fields = sql.join(p.fields.map(name => sql.identifier(name)), sql`, `)
  const args = sql.join(p.args.map(value => sql`${value}`), sql`, `)
  const result = await executeSql(databaseType === 'mysql' ? sql`CALL ${fn}(${args})` : sql`SELECT ${fields} FROM ${fn}(${args}) LIMIT ${p.limit}`)
  const rows = result.rows.slice(0, p.limit).map(row => {
    if (p.fields.some(field => !Object.hasOwn(row, field))) throw mokelayError('BLOCK_SQL_UNSUPPORTED', '受控数据库函数结果缺少声明字段。', 500)
    return Object.fromEntries(p.fields.map(field => [field, row[field]]))
  })
  return { data: rows[0] ?? null, datas: rows }
}
