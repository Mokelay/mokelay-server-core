import { expect, it } from 'vitest'
import { createExecutionContext, type ExecutionContext } from '../src/utils/execution-context.js'
import { initializeTransactionContext } from '../src/utils/db.js'
import { PgDialect } from 'drizzle-orm/pg-core'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
const valid = { entrypoint: 'internal' as const, operator: { id: 'operator_one', policy: 'platform.jobs.retry' }, databaseScope: { operator: 'jobs' as const } }
it('operator identity is immutable, inherited and separate from untrusted command parameters', async () => {
 const context = createExecutionContext(valid)
 expect(Object.isFrozen(context.operator)).toBe(true)
 const apis: Record<string, unknown> = {
  root: { schemaVersion: 2, uuid: 'root', module: 'jobs', fragment: true, params: ['operator'], blocks: [{ uuid: 'starter', nextBlock: 'call' }, { uuid: 'call', functionName: 'executeFragment', inputs: { fragmentUuid: 'child', params: {} }, outputs: ['result'], nextBlock: null }], response: { identity: { template: '{{blocks.call.outputs.result.identity}}' } } },
  child: { schemaVersion: 2, uuid: 'child', module: 'jobs', fragment: true, params: [], blocks: [{ uuid: 'starter', nextBlock: null }], response: { identity: { template: '{{operator}}' } } },
 }
 const result = await executeFragmentCommand({ fragmentUuid: 'root', params: { operator: { id: 'forged' } } }, { context, loadApiJson: async id => apis[id], resolveCapabilities: () => ({ blocks: ['executeFragment'], modules: ['jobs'], datasources: {} }) })
 expect(result.data).toEqual({ identity: valid.operator })
})
it('rejects mixed, missing or externally supplied operator authority', () => {
 const invalid: unknown[] = [ { ...valid, entrypoint: 'http' }, { ...valid, entrypoint: 'worker' }, { ...valid, databaseScope: {} }, { databaseScope: valid.databaseScope },
  { ...valid, principal: { tenantId: '1' } }, { ...valid, browser: { id: '1', publicId: '00000000-0000-4000-8000-000000000001' } },
  ...['authFlow','worker','service','staff','routingTenantId'].map(key => ({ ...valid, databaseScope: { ...valid.databaseScope, [key]: key === 'worker' ? true : 'invalid' } })),
  { ...valid, operator: { id: 'bad actor', policy: valid.operator.policy } }, { ...valid, operator: { id: 'operator', policy: '../admin' } },
 ]
 for (const value of invalid) expect(() => createExecutionContext(value as Partial<ExecutionContext>)).toThrow()
})
it('sets and clears the operator GUC on the transaction connection', async () => {
 const params: unknown[][] = [], dialect = new PgDialect()
 const execute = async (query: import('drizzle-orm').SQL) => { params.push(dialect.sqlToQuery(query).params); return { databaseType: 'postgres' as const, rows: [] } }
 await initializeTransactionContext(execute, { rls: true, context: createExecutionContext(valid) })
 expect(params.flat()).toContain('jobs')
 params.length = 0
 await initializeTransactionContext(execute, { rls: true, context: createExecutionContext({ principal: { tenantId: '7' } }) })
 expect(params.flat()).not.toContain('jobs')
 expect(params.flat()).toContain('')
})
