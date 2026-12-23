import { createError } from 'h3'
import { sql, type SQL } from 'drizzle-orm'
import type { ExecutionContext } from './execution-context.js'
import { assertExecutionActive } from './execution-context.js'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { drizzle as drizzleMysql, type MySql2Database } from 'drizzle-orm/mysql2'
import { drizzle as drizzlePostgres, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { createPool, type Pool, type ResultSetHeader } from 'mysql2/promise'
import postgres from 'postgres'
import { mokelayError } from './mokelay-error.js'
import { mapMysqlSchemas, mysqlContextResetSql, mysqlRuntimePolicy } from './mysql-runtime.js'

export type DatabaseType = 'postgres' | 'mysql'

type PostgresDatabase = PostgresJsDatabase<Record<string, never>> & { $client: postgres.Sql }
type MysqlDatabase = MySql2Database<Record<string, never>> & { $client: Pool }

type PostgresDatabaseConnection = {
  databaseType: 'postgres'
  client: postgres.Sql
  db: PostgresDatabase
}

type MysqlDatabaseConnection = {
  databaseType: 'mysql'
  client: Pool
  dialect: MySqlDialect
  db: MysqlDatabase
}

type DatabaseConnection = PostgresDatabaseConnection | MysqlDatabaseConnection

export type SqlExecutionResult<T extends Record<string, unknown> = Record<string, unknown>> = {
  databaseType: DatabaseType
  rows: T[]
  affectedRows?: number
  insertId?: number | string | bigint
}

export type TransactionIsolationLevel = 'read committed' | 'repeatable read' | 'serializable'

export type TransactionOptions = {
  isolationLevel?: TransactionIsolationLevel
  /** Number of retries after the first attempt for serialization/deadlock failures. */
  retries?: number
  context?: ExecutionContext
  rls?: boolean
}

export type TransactionSqlExecutor = <T extends Record<string, unknown> = Record<string, unknown>>(
  query: SQL,
) => Promise<SqlExecutionResult<T>>

export type TransactionRunner = <T>(
  callback: (executeSql: TransactionSqlExecutor) => Promise<T>,
  options?: TransactionOptions,
) => Promise<T>

const defaultTransactionRetries = 2
const maxTransactionRetries = 10

export function normalizeTransactionRetries(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return defaultTransactionRetries
  return Math.min(maxTransactionRetries, Math.max(0, Math.trunc(value)))
}

const globalForDb = globalThis as typeof globalThis & {
  __mokelayPostgresClient?: postgres.Sql
  __mokelayDb?: PostgresDatabase
  __mokelayDatasourceDbs?: Map<string, DatabaseConnection>
}

const mokelayDatabaseUrlEnvName = 'Mokelay_DATABASE_URL'
const datasourceNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/

function createPostgresClient(databaseUrl: string) {
  return postgres(databaseUrl, {
    max: 5,
    prepare: false,
  })
}

function createMysqlClient(databaseUrl: string, datasource: string) {
  return createPool({
    uri: databaseUrl,
    waitForConnections: true,
    connectionLimit: 5,
    ...(mysqlRuntimePolicy(datasource) ? {
      supportBigNumbers: true, bigNumberStrings: true, timezone: 'Z',
      typeCast: (field: import('mysql2').Field, next: () => unknown) => {
        if (field.type === 'TINY' && field.length === 1) {
          const value = field.string(); return value === null ? null : value === '1'
        }
        // DATE is a civil date, not a UTC instant; preserve it across host timezones.
        if (field.type === 'DATE') return field.string()
        if (field.type === 'DATETIME' || field.type === 'TIMESTAMP') {
          const value = field.string(); return value === null ? null : value.replace(' ', 'T') + 'Z'
        }
        return next()
      },
    } : {}),
  })
}

function createPostgresDatabaseConnection(databaseUrl: string): PostgresDatabaseConnection {
  const client = createPostgresClient(databaseUrl)

  return {
    databaseType: 'postgres',
    client,
    db: drizzlePostgres(client),
  }
}

function createMysqlDatabaseConnection(databaseUrl: string, datasource: string): MysqlDatabaseConnection {
  const client = createMysqlClient(databaseUrl, datasource)

  return {
    databaseType: 'mysql',
    client,
    dialect: new MySqlDialect(),
    db: drizzleMysql(client),
  }
}

function datasourceConnections() {
  if (!globalForDb.__mokelayDatasourceDbs) {
    globalForDb.__mokelayDatasourceDbs = new Map()
  }

  return globalForDb.__mokelayDatasourceDbs
}

export function detectDatabaseType(databaseUrl: string): DatabaseType {
  let protocol: string

  try {
    protocol = new URL(databaseUrl).protocol.replace(/:$/, '').toLowerCase()
  } catch (error) {
    console.error('数据库连接 URL 不是合法 URL:', error)
    throw mokelayError('BLOCK_DATASOURCE_UNSUPPORTED_DATABASE', '数据库连接 URL 不是合法 URL。', 500, error)
  }

  if (protocol === 'postgres' || protocol === 'postgresql') {
    return 'postgres'
  }

  if (protocol === 'mysql') {
    return 'mysql'
  }

  throw mokelayError(
    'BLOCK_DATASOURCE_UNSUPPORTED_DATABASE',
    `不支持的数据库类型：${protocol || 'unknown'}。`,
    500,
  )
}

function createDatabaseConnection(databaseUrl: string, datasource: string): DatabaseConnection {
  const databaseType = detectDatabaseType(databaseUrl)

  return databaseType === 'postgres'
    ? createPostgresDatabaseConnection(databaseUrl)
    : createMysqlDatabaseConnection(databaseUrl, datasource)
}

export function normalizeDatasourceName(datasource: unknown) {
  if (typeof datasource !== 'string' || !datasource.trim()) {
    throw mokelayError('BLOCK_INVALID_DATASOURCE', 'datasource 必须是非空字符串。', 400)
  }

  const name = datasource.trim()

  if (!datasourceNamePattern.test(name)) {
    throw mokelayError('BLOCK_INVALID_DATASOURCE', 'datasource 只能包含字母、数字、下划线，且不能以数字开头。', 400)
  }

  return name
}

export function datasourceDatabaseUrlEnvName(datasource: unknown) {
  return `${normalizeDatasourceName(datasource)}_DATABASE_URL`
}

function buildDatabaseUrlFromParts(datasource: string): { envName: string; databaseUrl: string } {
  const typeEnvName = `${datasource}_Type`
  const hostEnvName = `${datasource}_Host`

  const databaseType = process.env[typeEnvName]

  if (databaseType !== 'postgres' && databaseType !== 'mysql') {
    throw mokelayError(
      'BLOCK_DATASOURCE_UNSUPPORTED_DATABASE',
      `${typeEnvName} 必须是 'postgres' 或 'mysql'。`,
      500,
    )
  }

  const host = process.env[hostEnvName]

  if (!host) {
    throw mokelayError(
      'BLOCK_DATASOURCE_URL_MISSING',
      `${hostEnvName} 未配置。`,
      500,
    )
  }

  const port = process.env[`${datasource}_Port`]
  const schema = process.env[`${datasource}_Schema`] ?? ''
  const user = process.env[`${datasource}_User`] ?? ''
  const password = process.env[`${datasource}_Password`] ?? ''

  const hostWithPort = port ? `${host}:${port}` : host
  const databaseUrl = `${databaseType}://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${hostWithPort}/${schema}`

  return { envName: hostEnvName, databaseUrl }
}

export function datasourceDatabaseUrl(datasource: unknown) {
  const name = normalizeDatasourceName(datasource)
  const envName = `${name}_DATABASE_URL`
  const databaseUrl = process.env[envName]

  if (databaseUrl) {
    return { envName, databaseUrl }
  }

  if (Object.prototype.hasOwnProperty.call(process.env, envName)) {
    throw mokelayError(
      'BLOCK_DATASOURCE_URL_MISSING',
      `${envName} is not configured.`,
      500,
    )
  }

  return buildDatabaseUrlFromParts(name)
}

export function datasourceDatabaseType(datasource: unknown) {
  return detectDatabaseType(datasourceDatabaseUrl(datasource).databaseUrl)
}

export function mokelayDatabaseUrl() {
  const databaseUrl = process.env[mokelayDatabaseUrlEnvName]

  if (!databaseUrl) {
    throw createError({
      statusCode: 500,
      message: `${mokelayDatabaseUrlEnvName} is not configured.`,
    })
  }

  return databaseUrl
}

export function useDb() {
  const databaseUrl = mokelayDatabaseUrl()

  if (!globalForDb.__mokelayPostgresClient) {
    globalForDb.__mokelayPostgresClient = createPostgresClient(databaseUrl)
  }

  if (!globalForDb.__mokelayDb) {
    globalForDb.__mokelayDb = drizzlePostgres(globalForDb.__mokelayPostgresClient)
  }

  return globalForDb.__mokelayDb
}

export function useDatasourceConnection(datasource: string) {
  const { envName, databaseUrl } = datasourceDatabaseUrl(datasource)
  const cacheKey = `${envName}:${databaseUrl}`
  const connections = datasourceConnections()
  let connection = connections.get(cacheKey)

  if (!connection) {
    connection = createDatabaseConnection(databaseUrl, datasource)
    connections.set(cacheKey, connection)
  }

  return connection
}

/**
 * Closes and evicts a cached datasource connection, if one was opened.
 * This is primarily useful for finite-lived CLI commands and test runners.
 */
export async function closeDatasourceConnection(datasource: string) {
  const { envName, databaseUrl } = datasourceDatabaseUrl(datasource)
  const cacheKey = `${envName}:${databaseUrl}`
  const connections = datasourceConnections()
  const connection = connections.get(cacheKey)

  if (!connection) return false

  connections.delete(cacheKey)
  await connection.client.end()
  return true
}

export function useDatasourceDb(datasource: string) {
  return useDatasourceConnection(datasource).db
}

function isResultSetHeader(value: unknown): value is ResultSetHeader {
  return typeof value === 'object'
    && value !== null
    && 'affectedRows' in value
    && 'insertId' in value
}

export async function executeDatasourceSql<T extends Record<string, unknown> = Record<string, unknown>>(
  query: SQL,
  datasource: string,
): Promise<SqlExecutionResult<T>> {
  const connection = useDatasourceConnection(datasource)

  if (connection.databaseType === 'postgres') {
    const rows = await connection.db.execute<T>(query)

    return {
      databaseType: connection.databaseType,
      rows: Array.from(rows) as T[],
    }
  }

  const builtQuery = connection.dialect.sqlToQuery(query)
  if (mysqlRuntimePolicy(datasource)) throw mokelayError('TRANSACTION_REQUIRED', '受限 MySQL 数据源必须在可信上下文事务内执行。', 403)
  const [result] = await connection.client.query(mapMysqlSchemas(builtQuery.sql, datasource), builtQuery.params as any[])

  if (Array.isArray(result)) {
    return {
      databaseType: connection.databaseType,
      rows: result as T[],
    }
  }

  return {
    databaseType: connection.databaseType,
    rows: [],
    affectedRows: isResultSetHeader(result) ? result.affectedRows : undefined,
    insertId: isResultSetHeader(result) ? result.insertId : undefined,
  }
}

function normalizeIsolationLevel(value: TransactionIsolationLevel | undefined) {
  return (value ?? 'serializable').toUpperCase()
}

function transactionErrorCode(error: unknown) {
  if (typeof error !== 'object' || error === null) return undefined
  const record = error as Record<string, unknown>
  const code = record.code ?? record.sqlState ?? record.sqlstate
  return typeof code === 'string' || typeof code === 'number' ? String(code) : undefined
}

function isRetryableTransactionError(error: unknown) {
  let current = error
  const seen = new Set<object>()

  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current)
    const code = transactionErrorCode(current)
    if (
      code === '40001'
      || code === '40P01'
      || code === '1213'
      || code === '1205'
      || code === 'ER_LOCK_DEADLOCK'
      || code === 'ER_LOCK_WAIT_TIMEOUT'
    ) return true
    current = 'cause' in current ? current.cause : undefined
  }

  // PostgreSQL serialization_failure/deadlock_detected; MySQL ER_LOCK_DEADLOCK/
  // ER_LOCK_WAIT_TIMEOUT and their SQLSTATE equivalents.
  return false
}

async function executePostgresTransaction<T>(
  connection: PostgresDatabaseConnection,
  callback: (executeSql: TransactionSqlExecutor) => Promise<T>,
  isolationLevel: string,
  options: TransactionOptions,
) {
  return await connection.db.transaction(async (transactionDb) => {
    const executeSql: TransactionSqlExecutor = async <Row extends Record<string, unknown>>(query: SQL) => {
      const rows = await transactionDb.execute<Row>(query)
      return {
        databaseType: 'postgres',
        rows: Array.from(rows) as Row[],
      }
    }

    await initializeTransactionContext(executeSql, options)
    return await callback(executeSql)
  }, {
    isolationLevel: isolationLevel.toLowerCase() as TransactionIsolationLevel,
  })
}

async function executeMysqlTransaction<T>(
  connection: MysqlDatabaseConnection,
  callback: (executeSql: TransactionSqlExecutor) => Promise<T>,
  isolationLevel: string,
  options: TransactionOptions,
  datasource: string,
) {
  const client = await connection.client.getConnection()
  let reusable = true

  try {
    if (mysqlRuntimePolicy(datasource)) {
      await client.query(mysqlContextResetSql)
      await client.query("SET time_zone='+00:00'")
    }
    await client.query(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`)
    await client.beginTransaction()

    const executeSql: TransactionSqlExecutor = async <Row extends Record<string, unknown>>(query: SQL) => {
      if (options.context) assertExecutionActive(options.context)
      const builtQuery = connection.dialect.sqlToQuery(query)
      const timeout = options.context?.deadline === undefined ? undefined : Math.max(1, options.context.deadline - Date.now())
      const [result] = await client.query({ sql: mapMysqlSchemas(builtQuery.sql, datasource), ...(timeout === undefined ? {} : { timeout }) }, builtQuery.params as any[])

      if (Array.isArray(result)) {
        const sets = result.filter(Array.isArray)
        if (sets.length) {
          if (sets.length !== 1) throw mokelayError('BLOCK_SQL_UNSUPPORTED', '受控数据库过程必须返回一个结果集。', 500)
          return { databaseType: 'mysql', rows: sets[0] as Row[] }
        }
        return { databaseType: 'mysql', rows: result as Row[] }
      }

      return {
        databaseType: 'mysql',
        rows: [],
        affectedRows: isResultSetHeader(result) ? result.affectedRows : undefined,
        insertId: isResultSetHeader(result) ? result.insertId : undefined,
      }
    }

    await initializeTransactionContext(executeSql, options, datasource)
    const value = await callback(executeSql)
    if (options.context) assertExecutionActive(options.context)
    await client.commit()
    return value
  } catch (error) {
    try {
      await client.rollback()
    } catch {
      // Preserve the transaction's original failure.
    }
    throw error
  } finally {
    if (mysqlRuntimePolicy(datasource)) {
      try { await client.query(mysqlContextResetSql) }
      catch { reusable = false; client.destroy() }
    }
    if (reusable) client.release()
  }
}

/**
 * Runs all SQL through a single physical datasource connection. Callers should
 * still lock their own application-level serialization row inside the callback.
 */
export async function executeDatasourceTransaction<T>(
  datasource: string,
  callback: (executeSql: TransactionSqlExecutor) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const connection = useDatasourceConnection(datasource)
  const isolationLevel = normalizeIsolationLevel(options.isolationLevel)
  const retries = normalizeTransactionRetries(options.retries)
  if (connection.databaseType === 'mysql' && options.rls && !mysqlRuntimePolicy(datasource)) {
    throw mokelayError('BLOCK_SQL_UNSUPPORTED', 'MySQL 行隔离需要宿主安装受限视图和可信上下文适配。', 400)
  }
  if (connection.databaseType === 'mysql' && mysqlRuntimePolicy(datasource) && !options.rls) {
    throw mokelayError('RUNTIME_CONTEXT_INVALID', '受限 MySQL 数据源不能关闭可信上下文隔离。', 403)
  }

  for (let attempt = 0; ; attempt += 1) {
    try {
      if (options.context) assertExecutionActive(options.context)
      return connection.databaseType === 'postgres'
        ? await executePostgresTransaction(connection, callback, isolationLevel, options)
        : await executeMysqlTransaction(connection, callback, isolationLevel, options, datasource)
    } catch (error) {
      if (attempt >= retries || !isRetryableTransactionError(error)) throw error
    }
  }
}

/** SET LOCAL equivalents, bound values, on the same physical transaction connection. */
export async function initializeTransactionContext(executeSql: TransactionSqlExecutor, options: TransactionOptions, datasource?: string) {
  const context = options.context
  const mysql = datasource !== undefined && datasourceDatabaseType(datasource) === 'mysql'
  if (options.rls && !context?.principal && !context?.databaseScope) {
    throw mokelayError('RUNTIME_CONTEXT_INVALID', 'RLS 事务缺少可信身份或启动范围。', 403)
  }
  if (options.rls) {
    const principal = context?.principal
    const settings: Record<string, string> = {
      'app.tenant_id': context?.databaseScope?.subject?.tenantId ?? principal?.tenantId ?? context?.databaseScope?.routingTenantId ?? '',
      'app.member_id': context?.databaseScope?.subject?.memberId ?? principal?.memberId ?? '',
      'app.member_public_id': context?.databaseScope?.subject ? '' : principal?.memberPublicId ?? '',
      // Original host principal only: a scoped subject never acquires a session.
      'app.account_id': principal?.accountId ?? '',
      'app.session_id': principal?.sessionId ?? '',
      'app.data_scope': context?.databaseScope?.subject?.partition ?? '',
      'app.auth_flow_scope': context?.databaseScope?.authFlow ?? '',
      'app.worker_scope': context?.databaseScope?.worker ? '1' : '',
      'app.service_scope': context?.databaseScope?.service ?? '',
      'app.staff_scope': context?.databaseScope?.staff ?? '',
      'app.operator_scope': context?.databaseScope?.operator ?? '',
    }
    if (mysql) {
      if (!mysqlRuntimePolicy(datasource!)) throw mokelayError('RUNTIME_CONTEXT_INVALID', 'MySQL 缺少宿主隔离配置。', 403)
      for (const [name, value] of Object.entries(settings)) await executeSql(sql`SET ${sql.raw('@mokelay_' + name.replace('.', '_'))}=${value}`)
    } else {
      for (const [name, value] of Object.entries(settings)) await executeSql(sql`SELECT set_config(${name}, ${value}, true)`)
    }
  }
  if (!mysql && context?.deadline !== undefined) {
    assertExecutionActive(context)
    const remaining = Math.max(1, Math.floor(context.deadline - Date.now()))
    await executeSql(sql`SELECT set_config('statement_timeout', ${String(remaining)}, true)`)
    await executeSql(sql`SELECT set_config('lock_timeout', ${String(Math.min(remaining, 5000))}, true)`)
  }
}
