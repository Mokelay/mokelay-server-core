import { compileExecution } from '../src/utils/orchestration-compiler.js'
import { blockDefinitions } from '../src/utils/blocks/index.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { expect, it, vi } from 'vitest'
import { createInputs, executeCreateBlock } from '../src/utils/blocks/create.js'
import type { BlockExecutorInput } from '../src/utils/orchestration-schema.js'

it.each([
  ['mysql', { name: 'x' }, true], ['postgres', { name: 'x' }, true],
  ['postgres', { id: null }, true], ['postgres', { id: '' }, true], ['postgres', { id: '1' }, 'true'],
])('rejects invalid identity overrides before database work (%s)', async (databaseType, fields, overrideSystemValue) => {
  const executeSql = vi.fn()
  await expect(executeCreateBlock({ databaseType, executeSql, inputs: { table: 'items', idField: 'id', fields, overrideSystemValue } } as unknown as BlockExecutorInput))
    .rejects.toMatchObject({ data: { code: 'BLOCK_INVALID_FIELDS' } })
  expect(executeSql).not.toHaveBeenCalled()
})
it('publishes a typed optional identity switch without dropping legacy extensions', () => {
  const legacy = { datasource: 'Test', table: 'items', idField: 'id', fields: { name: 'x' }, extension: 1 }
  expect(createInputs.parse(legacy)).toEqual(legacy)
  expect(createInputs.safeParse({ ...legacy, overrideSystemValue: 'true' }).success).toBe(false)
  expect(createInputs.parse({ ...legacy, overrideSystemValue: true }).overrideSystemValue).toBe(true)
})

it('preflights existing extension inputs and typed ID templates without changing their fields', async () => {
  const root = { schemaVersion: 2, module: 'organization', uuid: 'create', fragment: true, params: ['id'], transaction: { datasource: 'Test' }, blocks: [
    { uuid: 'starter', nextBlock: 'write' }, { uuid: 'write', functionName: 'create', inputs: { datasource: 'Test', table: 'items', idField: 'id', fields: { id: { template: '{{params.id}}' } }, extension: 1, overrideSystemValue: true }, outputs: ['uuid'], nextBlock: null },
  ], response: { id: { template: '{{blocks.write.outputs.uuid}}' } } }
  const options = { resolveCapabilities: () => ({ blocks: ['create'], modules: ['organization'], datasources: { Test: { read: [], write: ['items'] } } }) }
  const compiled = await compileExecution(root as never, async () => root, blockDefinitions, new Set(), options, createExecutionContext())
  expect(compiled.apis.get('create')?.blocks).toMatchObject(root.blocks)
})
