import { mokelayError } from './mokelay-error.js'

/** Host installation contract, never part of mutable DSL or request input. */
export type MysqlRuntimePolicy = Readonly<{
  isolation: 'guarded-views'
  schemaMappings: Readonly<Record<string, string>>
}>

const policies = new Map<string, MysqlRuntimePolicy>()
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Register only after provisioning and verifying restricted view-only credentials. */
export function registerMysqlRuntime(datasource: string, policy: MysqlRuntimePolicy) {
  if (!identifier.test(datasource) || policy.isolation !== 'guarded-views'
      || Object.entries(policy.schemaMappings).some(([from, to]) => !identifier.test(from) || !identifier.test(to))) {
    throw mokelayError('RUNTIME_CONTEXT_INVALID', 'MySQL 宿主隔离配置无效。', 500)
  }
  const next = Object.freeze({ isolation: policy.isolation, schemaMappings: Object.freeze({ ...policy.schemaMappings }) })
  if (policies.has(datasource) && JSON.stringify(policies.get(datasource)) !== JSON.stringify(next)) {
    throw mokelayError('RUNTIME_CONTEXT_INVALID', '运行中的 MySQL 隔离配置不能替换。', 500)
  }
  policies.set(datasource, next)
  return () => { if (policies.get(datasource) === next) policies.delete(datasource) }
}

export const mysqlRuntimePolicy = (datasource: string) => policies.get(datasource)
export const mysqlPhysicalSchema = (datasource: string, logical: string) => policies.get(datasource)?.schemaMappings[logical] ?? logical

/** Rewrite quoted schema identifiers only; bound values and SQL strings are untouched. */
export function mapMysqlSchemas(sql: string, datasource: string) {
  const map = policies.get(datasource)?.schemaMappings
  if (!map) return sql
  return sql.replace(/'(?:\\.|''|[^'\\])*'|"(?:\\.|""|[^"\\])*"|`(?:``|[^`])*`/g, (token, offset: number) => {
    if (!token.startsWith('`') || !/^\s*\./.test(sql.slice(offset + token.length))) return token
    const mapped = map[token.slice(1, -1).replace(/``/g, '`')]
    return mapped ? '`' + mapped + '`' : token
  })
}

export const mysqlContextVariables = [
  'tenant_id', 'member_id', 'member_public_id', 'account_id', 'session_id', 'data_scope', 'auth_flow_scope',
  'worker_scope', 'service_scope', 'staff_scope', 'operator_scope',
] as const

export const mysqlContextResetSql = 'SET ' + mysqlContextVariables.map(name => '@mokelay_app_' + name + '=NULL').join(',')
