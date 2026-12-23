import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it } from 'vitest'
import { initializeTransactionContext, type TransactionSqlExecutor } from '../src/utils/db.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { mysqlContextResetSql, mysqlContextVariables } from '../src/utils/mysql-runtime.js'

// Pure encoding tests; these do not authenticate HTTP credentials or prove RLS.
async function settings(context: Parameters<typeof createExecutionContext>[0]) {
  const values = new Map<string, unknown>()
  const query: TransactionSqlExecutor = async statement => {
    const built = new PgDialect().sqlToQuery(statement)
    values.set(String(built.params[0]), built.params[1]); return { databaseType: 'postgres', rows: [] }
  }
  await initializeTransactionContext(query, { rls: true, context: createExecutionContext(context) })
  return values
}

it.each(['cookie', 'bearer'] as const)('SQL identity preserves actual %s account/session without consuming a request field', async credentialKind => {
  const values = await settings({ principal: { tenantId: '7', memberId: '8', accountId: '9007199254740993', sessionId: '9007199254740995', credentialKind } })
  expect(values.get('app.account_id')).toBe('9007199254740993')
  expect(values.get('app.session_id')).toBe('9007199254740995')
})

it('a controlled subject changes only the data partition, never the actor account/session', async () => {
  const values = await settings({ principal: { tenantId: '7', memberId: '8', accountId: '9', sessionId: '10' }, databaseScope: { subject: { tenantId: '11', memberId: '12' } } })
  expect(values.get('app.tenant_id')).toBe('11'); expect(values.get('app.member_id')).toBe('12')
  expect(values.get('app.account_id')).toBe('9'); expect(values.get('app.session_id')).toBe('10')
})

it('a neutral Worker or routed pre-auth request writes empty markers interpreted as SQL NULL', async () => {
  for (const databaseScope of [{ worker: true }, { authFlow: 'pre_auth' as const, routingTenantId: '7' }]) {
    const values = await settings({ databaseScope })
    expect(values.get('app.account_id')).toBe(''); expect(values.get('app.session_id')).toBe('')
  }
})

it('reinitializing the same SQL context removes a prior principal from a Worker scope', async () => {
  const values = new Map<string, unknown>()
  const query: TransactionSqlExecutor = async statement => { const built = new PgDialect().sqlToQuery(statement); values.set(String(built.params[0]), built.params[1]); return { databaseType: 'postgres', rows: [] } }
  await initializeTransactionContext(query, { rls: true, context: createExecutionContext({ principal: { tenantId: '7', accountId: '9', sessionId: '10' } }) })
  expect(values.get('app.session_id')).toBe('10')
  await initializeTransactionContext(query, { rls: true, context: createExecutionContext({ entrypoint: 'worker', databaseScope: { worker: true } }) })
  expect(values.get('app.account_id')).toBe(''); expect(values.get('app.session_id')).toBe('')
})

it('every MySQL checkout/return reset explicitly clears both identity markers', () => {
  expect(mysqlContextVariables).toContain('account_id'); expect(mysqlContextVariables).toContain('session_id')
  expect(mysqlContextResetSql).toContain('@mokelay_app_account_id=NULL')
  expect(mysqlContextResetSql).toContain('@mokelay_app_session_id=NULL')
})
