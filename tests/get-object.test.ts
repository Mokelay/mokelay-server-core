import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { executeGetObjectBlock, ObjectReadError } from '../src/utils/blocks/getObject.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import type { ApprovedObjectReader, BlockExecutorInput } from '../src/utils/orchestration-schema.js'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const bytes = new TextEncoder().encode('\uFEFFid,name\r\n001,张😀\r\n')
const inputs = { providerRef: 'files.import', objectKey: 'private/object', versionKey: 'v1', expectedSha256: hash(bytes), maxBytes: 1024, encoding: 'utf8' }
const body = (chunks: Uint8Array[], cancel?: () => void) => new ReadableStream<Uint8Array>({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close() }, cancel })
const run = (target: ApprovedObjectReader, patch: Record<string, unknown> = {}, execution = createExecutionContext({ entrypoint: 'worker', principal: { tenantId: '2' } })) => executeGetObjectBlock({ inputs: { ...inputs, ...patch }, execution, resolveObjectReader: async () => target } as BlockExecutorInput)
const target = (content = bytes): ApprovedObjectReader => ({ timeoutMs: 1000, maxBytes: 1024, read: async () => ({ body: body([content.slice(0, 8), content.slice(8)]), sizeBytes: content.length, versionKey: 'v1' }) })
it('returns exact verified UTF-8 bytes and a version without stripping BOM or coercing IDs', async () => {
  expect(await run(target())).toEqual({ content: '\uFEFFid,name\r\n001,张😀\r\n', sizeBytes: bytes.length, sha256: hash(bytes), versionKey: 'v1', errorCode: null })
  expect(await run(target(), { encoding: 'base64' })).toMatchObject({ content: Buffer.from(bytes).toString('base64'), errorCode: null })
})
it('requires host approval and sends the requested reference, key and version to that boundary', async () => {
  await expect(executeGetObjectBlock({ inputs } as BlockExecutorInput)).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
  const resolveObjectReader = vi.fn(async () => target()); await executeGetObjectBlock({ inputs, resolveObjectReader } as BlockExecutorInput)
  expect(resolveObjectReader).toHaveBeenCalledWith('files.import', 'private/object', 'v1')
})
it('rejects digest, size and object-version mismatches with no partial content', async () => {
  for (const [patch, response, code] of [[{ expectedSha256: 'a'.repeat(64) }, {}, 'OBJECT_DIGEST_MISMATCH'], [{}, { sizeBytes: bytes.length + 1 }, 'OBJECT_SIZE_MISMATCH'], [{}, { versionKey: 'v2' }, 'OBJECT_VERSION_MISMATCH']] as const) {
    const result = await run({ ...target(), read: async () => ({ body: body([bytes]), sizeBytes: bytes.length, versionKey: 'v1', ...response }) }, patch)
    expect(result).toEqual({ content: null, sizeBytes: null, sha256: null, versionKey: null, errorCode: code })
  }
})
it('checks actual chunk sizes, host ceilings and encoded output instead of trusting metadata', async () => {
  const cancelled = vi.fn(), reader: ApprovedObjectReader = { timeoutMs: 1000, maxBytes: 10, read: async () => ({ body: new ReadableStream({ start(c) { c.enqueue(bytes) }, cancel: cancelled }), versionKey: 'v1' }) }
  expect(await run(reader)).toMatchObject({ content: null, errorCode: 'OBJECT_TOO_LARGE' }); expect(cancelled).toHaveBeenCalledOnce()
  expect(await run(target(), { maxBytes: bytes.length, encoding: 'base64' })).toMatchObject({ content: null, errorCode: 'OBJECT_TOO_LARGE' })
})
it('rejects invalid UTF-8 and invalid host metadata without returning bytes', async () => {
  const invalid = Uint8Array.of(0xff, 0xfe)
  expect(await run(target(invalid), { expectedSha256: hash(invalid) })).toMatchObject({ errorCode: 'OBJECT_INVALID_RESPONSE', content: null })
  expect(await run({ ...target(), read: async () => ({ body: body([bytes]), sizeBytes: -1, versionKey: 'v1' }) })).toMatchObject({ errorCode: 'OBJECT_INVALID_RESPONSE', content: null })
})
it('times out an unresponsive provider and cancels a stalled stream', async () => {
  expect(await run({ timeoutMs: 10, maxBytes: 1000, read: () => new Promise(() => {}) })).toMatchObject({ errorCode: 'OBJECT_TIMEOUT', content: null })
  const cancelled = vi.fn(); expect(await run({ timeoutMs: 10, maxBytes: 1000, read: async () => ({ body: new ReadableStream({ cancel: cancelled }), versionKey: 'v1' }) })).toMatchObject({ errorCode: 'OBJECT_TIMEOUT', content: null }); expect(cancelled).toHaveBeenCalledOnce()
})
it('honors cancellation and the remaining execution deadline before reading', async () => {
  const controller = new AbortController(); controller.abort(); const read = vi.fn(target().read)
  expect(await run({ ...target(), read }, {}, createExecutionContext({ entrypoint: 'worker', signal: controller.signal }))).toMatchObject({ errorCode: 'OBJECT_TIMEOUT' }); expect(read).not.toHaveBeenCalled()
  expect(await run({ ...target(), read }, {}, createExecutionContext({ entrypoint: 'worker', deadline: Date.now() - 1 }))).toMatchObject({ errorCode: 'OBJECT_TIMEOUT' }); expect(read).not.toHaveBeenCalled()
})
it('uses safe provider error codes and does not expose provider messages', async () => {
  for (const exception of [new ObjectReadError('OBJECT_NOT_FOUND'), new Error('SYNTHETIC_PRIVATE_URL_AND_CREDENTIAL')]) {
    const result = await run({ ...target(), read: async () => { throw exception } }); expect(result.content).toBeNull(); expect(JSON.stringify(result)).not.toContain('SYNTHETIC_PRIVATE'); expect(result.errorCode).toBe(exception instanceof ObjectReadError ? 'OBJECT_NOT_FOUND' : 'OBJECT_UNAVAILABLE')
  }
})
it('propagates only the host-owned execution identity and forbids object I/O in an automatically retried transaction', async () => {
  const api = { schemaVersion: 2, module: 'files', uuid: 'root', fragment: true, params: [], blocks: [{ uuid: 'starter', nextBlock: 'object' }, { uuid: 'object', functionName: 'getObject', inputs, outputs: ['content'], nextBlock: null }], response: { content: { template: '{{blocks.object.outputs.content}}' } } }
  const context = createExecutionContext({ entrypoint: 'worker', principal: { tenantId: '2' } }), resolver = vi.fn(async () => target()), transaction = vi.fn()
  const options = { context, loadApiJson: async () => api, resolveObjectReader: resolver, executeTransaction: transaction, resolveCapabilities: () => ({ blocks: ['getObject'], modules: ['files'], datasources: { Lark: { read: [], write: [] } } }) }
  expect((await executeFragmentCommand({ fragmentUuid: 'root', params: {} }, options)).data).toMatchObject({ content: '\uFEFFid,name\r\n001,张😀\r\n' }); expect(resolver.mock.calls[0]).toEqual(['files.import', 'private/object', 'v1', 'files', context])
  await expect(executeFragmentCommand({ fragmentUuid: 'root', params: {} }, { ...options, loadApiJson: async () => ({ ...api, transaction: { datasource: 'Lark', retries: 1 } }) })).rejects.toMatchObject({ data: { code: 'TRANSACTION_SIDE_EFFECT_FORBIDDEN' } }); expect(transaction).not.toHaveBeenCalled()
})
