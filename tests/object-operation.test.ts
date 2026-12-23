import { expect, it, vi } from 'vitest'
import { executeHeadObjectBlock } from '../src/utils/blocks/headObject.js'
import { executeDeleteObjectBlock } from '../src/utils/blocks/deleteObject.js'
import { ObjectOperationError } from '../src/utils/blocks/objectOperation.js'
import { objectOperationInputError } from '../src/utils/blocks/object-operation-contract.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import type { ApprovedObjectMetadata, BlockExecutorInput } from '../src/utils/orchestration-schema.js'
const inputs = { providerRef: 'files.private', objectKey: 'private/object', versionKey: 'immutable-1' }
const metadata = { sizeBytes: 104857600, versionKey: 'immutable-1', etag: 'opaque-etag', contentType: 'application/octet-stream' }
const head = (target: ApprovedObjectMetadata, patch = {}, execution = createExecutionContext({ entrypoint: 'worker' })) => executeHeadObjectBlock({ inputs: { ...inputs, ...patch }, resolveObjectMetadata: async () => target, execution } as BlockExecutorInput)
const remove = (fn: (signal: AbortSignal) => Promise<void>, timeoutMs = 1000, execution = createExecutionContext({ entrypoint: 'worker' })) => executeDeleteObjectBlock({ inputs, resolveObjectRemover: async () => ({ timeoutMs, remove: fn }), execution } as BlockExecutorInput)
it('head returns exact bounded metadata and keeps a zero-byte object distinguishable from absence', async () => {
 expect(await head({ timeoutMs: 1000, head: async () => metadata })).toEqual({ found: true, ...metadata, errorCode: null })
 expect(await head({ timeoutMs: 1000, head: async () => ({ ...metadata, sizeBytes: 0 }) })).toMatchObject({ found: true, sizeBytes: 0 })
 expect(await head({ timeoutMs: 1000, head: async () => { throw new ObjectOperationError('OBJECT_NOT_FOUND') } })).toEqual({ found: false, sizeBytes: null, versionKey: null, etag: null, contentType: null, errorCode: null })
})
it('rejects malformed metadata, invented fields, control characters and stale versions without exposing coordinates', async () => {
 for (const patch of [{ sizeBytes: -1 }, { sizeBytes: Number.MAX_SAFE_INTEGER + 1 }, { sizeBytes: '1' }, { versionKey: '' }, { etag: 'secret\r\n' }, { contentType: 'text/plain\n' }, { bucket: 'must-not-escape' }]) {
  expect(await head({ timeoutMs: 1000, head: async () => ({ ...metadata, ...patch }) as any })).toEqual({ found: null, sizeBytes: null, versionKey: null, etag: null, contentType: null, errorCode: 'OBJECT_INVALID_RESPONSE' })
 }
 expect(await head({ timeoutMs: 1000, head: async () => ({ ...metadata, versionKey: 'another' }) })).toMatchObject({ found: null, errorCode: 'OBJECT_VERSION_MISMATCH' })
})
it('requires operation-specific host approval before touching storage', async () => {
 for (const execute of [executeHeadObjectBlock, executeDeleteObjectBlock]) await expect(execute({ inputs } as BlockExecutorInput)).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
 const resolveObjectMetadata = vi.fn(async () => ({ timeoutMs: 1000, head: async () => metadata }))
 await executeHeadObjectBlock({ inputs, resolveObjectMetadata } as BlockExecutorInput)
 expect(resolveObjectMetadata).toHaveBeenCalledWith('files.private', 'private/object', 'immutable-1')
 const resolveObjectRemover = vi.fn(async () => ({ timeoutMs: 1000, remove: async () => {} }))
 await executeDeleteObjectBlock({ inputs, resolveObjectRemover } as BlockExecutorInput)
 expect(resolveObjectRemover).toHaveBeenCalledWith('files.private', 'private/object', 'immutable-1')
})
it('physical deletion treats known absence as success and reports uncertain failures without claiming no bytes were deleted', async () => {
 expect(await remove(async () => {})).toEqual({ deleted: true, errorCode: null })
 expect(await remove(async () => { throw new ObjectOperationError('OBJECT_NOT_FOUND') })).toEqual({ deleted: true, errorCode: null })
 expect(await remove(async () => { throw new ObjectOperationError('OBJECT_VERSION_MISMATCH') })).toEqual({ deleted: null, errorCode: 'OBJECT_VERSION_MISMATCH' })
 expect(await remove(async () => { throw new Error('SYNTHETIC_SECRET_STORAGE_URL') })).toEqual({ deleted: null, errorCode: 'OBJECT_UNAVAILABLE' })
})
it('times out stalled providers, aborts their signal and never retries a deletion', async () => {
 let signal: AbortSignal | undefined
 const operation = vi.fn((s: AbortSignal) => { signal = s; return new Promise<void>(() => {}) })
 expect(await remove(operation, 10)).toEqual({ deleted: null, errorCode: 'OBJECT_TIMEOUT' }); expect(operation).toHaveBeenCalledOnce(); expect(signal!.aborted).toBe(true)
 expect(await head({ timeoutMs: 10, head: () => new Promise(() => {}) })).toMatchObject({ found: null, errorCode: 'OBJECT_TIMEOUT' })
})
it('honors caller cancellation and exhausted budgets before making an external call', async () => {
 const controller = new AbortController(); controller.abort(); const operation = vi.fn(async () => {})
 for (const context of [createExecutionContext({ entrypoint: 'worker', signal: controller.signal }), createExecutionContext({ entrypoint: 'worker', deadline: Date.now()-1 })]) {
  expect(await remove(operation, 1000, context)).toEqual({ deleted: null, errorCode: 'OBJECT_TIMEOUT' })
 }
 expect(operation).not.toHaveBeenCalled()
 for (const timeout of [0, 60001, NaN]) await expect(remove(operation, timeout)).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
})
it('prevalidates literal and template inputs without allowing provider URLs, credentials or metadata injection', () => {
 for (const operation of ['headObject', 'deleteObject'] as const) {
  expect(objectOperationInputError(inputs, operation)).toBeNull()
  expect(objectOperationInputError({ ...inputs, objectKey: { template: '{{params.key}}' } }, operation, x => !!x && typeof x === 'object' && 'template' in x)).toBeNull()
  for (const patch of [{ objectKey: 'x\n' }, { versionKey: '' }, { providerRef: '' }, { accessKey: 'secret' }, { objectKey: { template: '' } }]) expect(objectOperationInputError({ ...inputs, ...patch }, operation)).not.toBeNull()
 }
})
for (const functionName of ['headObject', 'deleteObject'] as const) it(functionName+' propagates trusted identity, honors module capabilities and rejects automatic-transaction-retry side effects before opening a connection', async () => {
 const api = { schemaVersion: 2, module: 'files', uuid: 'object-root', fragment: true, params: [], blocks: [{ uuid: 'starter', nextBlock: 'object' }, { uuid: 'object', functionName, inputs, outputs: [functionName === 'headObject' ? 'found' : 'deleted'], nextBlock: null }], response: { done: { template: '{{blocks.object.outputs.'+(functionName === 'headObject' ? 'found' : 'deleted')+'}}' } } }
 const context = createExecutionContext({ entrypoint: 'worker', principal: { tenantId: '7', memberId: '9' } }), transaction = vi.fn()
 const resolver = vi.fn(async () => ({ timeoutMs: 1000, head: async () => metadata, remove: async () => {} }))
 const options = { context, loadApiJson: async () => api, resolveObjectMetadata: resolver, resolveObjectRemover: resolver, executeTransaction: transaction, resolveCapabilities: () => ({ blocks: [functionName], modules: ['files'], datasources: { Lark: { read: [], write: [] } } }) }
 expect((await executeFragmentCommand({ fragmentUuid: api.uuid, params: {} }, options)).data).toEqual({ done: true })
 expect(resolver.mock.calls[0]).toEqual(['files.private', 'private/object', 'immutable-1', 'files', context])
 await expect(executeFragmentCommand({ fragmentUuid: api.uuid, params: {} }, { ...options, loadApiJson: async () => ({ ...api, transaction: { datasource: 'Lark', retries: 1 } }) })).rejects.toMatchObject({ data: { code: 'TRANSACTION_SIDE_EFFECT_FORBIDDEN' } })
 expect(transaction).not.toHaveBeenCalled()
 await expect(executeFragmentCommand({ fragmentUuid: api.uuid, params: {} }, { ...options, resolveCapabilities: () => ({ blocks: [], modules: ['files'], datasources: {} }) })).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
 expect(resolver).toHaveBeenCalledOnce()
})
