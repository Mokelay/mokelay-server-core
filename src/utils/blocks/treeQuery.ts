import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { mokelayError } from '../mokelay-error.js'
import type { BlockExecutor } from '../orchestration-schema.js'
import { identifierSql } from './shared.js'
const field = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/)
export const treeQueryInputs = z.object({
  datasource: z.string().min(1), table: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/),
  idField: field.default('id'), parentField: field.default('parent_id'), fields: z.array(field).min(1).max(64),
  startIds: z.array(z.union([z.string().min(1).max(128), z.number().int().safe()])).max(100),
  direction: z.enum(['ancestors','descendants']).default('ancestors'),
  maxDepth: z.number().int().min(0).max(64).default(32), maxNodes: z.number().int().min(1).max(10000).default(1000),
}).strict()
/**
 * @serverBlockDoc
 * {"version":1,"functionName":"treeQuery","displayName":"层级查询","category":"database","description":"PostgreSQL/MySQL 递归查询祖先或后代，包含起点；使用当前共享事务和 RLS，限制层数和节点数，遇到环或截断拒绝返回不完整结果。只返回指定字段。",
 * "inputs":[{"key":"datasource","type":"string","required":true},{"key":"table","type":"string","required":true},{"key":"idField","type":"string","required":false,"defaultValue":"id"},{"key":"parentField","type":"string","required":false,"defaultValue":"parent_id"},{"key":"fields","type":"string[]","required":true},{"key":"startIds","type":"Array<string|number>","required":true,"description":"最多 100 个起点，空数组返回空集合。"},{"key":"direction","type":"ancestors|descendants","required":false,"defaultValue":"ancestors"},{"key":"maxDepth","type":"number","required":false,"defaultValue":32},{"key":"maxNodes","type":"number","required":false,"defaultValue":1000}],
 * "outputs":[{"key":"datas","type":"object[]","description":"每项 {node,rootId,depth,level}：node 为所选字段；rootId 为起点 ID 文本；depth 为距起点边数；祖先模式 level 为该链根起算深度，后代模式 level 等于 depth。重复祖先按起点分别保留。"}],
 * "errors":[{"code":"RUNTIME_LIMIT_EXCEEDED","description":"深度或节点数超限，拒绝部分结果。"},{"code":"BLOCK_INVALID_CONDITIONS","description":"层级中发现环。"},{"code":"BLOCK_SQL_UNSUPPORTED","description":"数据源不支持递归查询。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":true}],"examples":[]}
 */
export const executeTreeQueryBlock: BlockExecutor = async ({ inputs, executeSql, databaseType }) => {
  if (!['postgres', 'mysql'].includes(databaseType ?? '')) throw mokelayError('BLOCK_SQL_UNSUPPORTED', '层级查询需要支持递归查询的数据源。', 400)
  const p = treeQueryInputs.parse(inputs)
  if (!p.startIds.length) return { datas: [] }
  const selected = [...new Set([...p.fields, p.idField, p.parentField])]
  const col = (alias: string, name: string) => sql`${sql.identifier(alias)}.${sql.identifier(name)}`
  const fields = sql.join(selected.map(name=>col('t',name)),sql`, `)
  const table = identifierSql(p.table, 'table', 'BLOCK_INVALID_TABLE')
  const edge = p.direction === 'ancestors' ? sql`${col('t',p.idField)}=${col('w',p.parentField)}` : sql`${col('t',p.parentField)}=${col('w',p.idField)}`
  // MySQL erases source-column metadata on recursive CTE output. Select the
  // node from the same guarded table in the final statement so the driver's
  // boolean/int64/time decoding matches read/list without guessing column types.
  // The join remains in the same statement snapshot and database RLS scope.
  const query = databaseType === 'mysql' ? sql`WITH RECURSIVE walk AS (
    SELECT ${fields}, CAST(${col('t',p.idField)} AS CHAR(128)) AS _mk_root, 0 AS _mk_depth,
      JSON_ARRAY(CAST(${col('t',p.idField)} AS CHAR)) AS _mk_path, 0 AS _mk_cycle
    FROM ${table} AS t WHERE ${col('t',p.idField)} IN (${sql.join(p.startIds.map(id=>sql`${id}`),sql`, `)})
    UNION ALL
    SELECT ${fields}, w._mk_root, w._mk_depth+1,
      JSON_ARRAY_APPEND(w._mk_path,'$',CAST(${col('t',p.idField)} AS CHAR)),
      JSON_CONTAINS(w._mk_path,JSON_QUOTE(CAST(${col('t',p.idField)} AS CHAR)))
    FROM ${table} AS t JOIN walk AS w ON ${edge}
    WHERE NOT w._mk_cycle AND w._mk_depth<=${p.maxDepth}
    LIMIT ${p.maxNodes+1}
  ) SELECT ${sql.join(p.fields.map(name=>col('t',name)),sql`, `)}, w._mk_root, w._mk_depth, w._mk_cycle
    FROM walk AS w JOIN ${table} AS t ON ${col('t',p.idField)}=${col('w',p.idField)}`
  : sql`WITH RECURSIVE walk AS (
    SELECT ${fields}, ${col('t',p.idField)}::text AS _mk_root, 0 AS _mk_depth,
      ARRAY[${col('t',p.idField)}::text] AS _mk_path, false AS _mk_cycle
    FROM ${table} AS t WHERE ${col('t',p.idField)} IN (${sql.join(p.startIds.map(id=>sql`${id}`),sql`, `)})
    UNION ALL
    SELECT ${fields}, w._mk_root, w._mk_depth+1, w._mk_path || ${col('t',p.idField)}::text,
      ${col('t',p.idField)}::text=ANY(w._mk_path)
    FROM ${table} AS t JOIN walk AS w ON ${edge}
    WHERE NOT w._mk_cycle AND w._mk_depth<=${p.maxDepth}
  ) SELECT ${sql.join(p.fields.map(name=>sql.identifier(name)),sql`, `)}, _mk_root, _mk_depth, _mk_cycle
    FROM walk LIMIT ${p.maxNodes+1}`
  const result = await executeSql(query)
  const rows = result.rows
  if (rows.length>p.maxNodes || rows.some(row=>Number(row._mk_depth)>p.maxDepth)) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', '层级查询超过节点或深度预算。', 400)
  if (rows.some(row=>row._mk_cycle === true || Number(row._mk_cycle) === 1)) throw mokelayError('BLOCK_INVALID_CONDITIONS', '层级数据存在循环。', 409)
  const levels = new Map<string,number>()
  for (const row of rows) levels.set(String(row._mk_root),Math.max(levels.get(String(row._mk_root))??0,Number(row._mk_depth)))
  return { datas: rows.map(row=>({ node: Object.fromEntries(p.fields.map(name=>[name,row[name]])), rootId:String(row._mk_root), depth:Number(row._mk_depth), level:p.direction==='ancestors'?levels.get(String(row._mk_root))!-Number(row._mk_depth):Number(row._mk_depth) })) }
}
