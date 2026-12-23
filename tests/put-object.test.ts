import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { executePutObjectBlock } from '../src/utils/blocks/putObject.js'
import { ObjectOperationError } from '../src/utils/blocks/objectOperation.js'
import { objectWriteInputError } from '../src/utils/blocks/object-operation-contract.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import type { ApprovedByteSource, ApprovedObjectWriter, BlockExecutorInput } from '../src/utils/orchestration-schema.js'
const bytes = new TextEncoder().encode('实际字节\u0000\r\n😀'), hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex')
const inputs = { providerRef: 'private.candidates', objectKey: 'private/unique-candidate', sourceRef: 'request.body', expectedBytes: bytes.length, expectedSha256: hash(bytes), maxBytes: 1024 }
const stream = (data = bytes) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(data.slice(0, 5)); c.enqueue(data.slice(5)); c.close() } })
async function consume(body: ReadableStream<Uint8Array>) { const reader = body.getReader(), chunks: Uint8Array[] = []; try { while (true) { const next = await reader.read(); if (next.done) break; chunks.push(next.value) } return Buffer.concat(chunks) } finally { reader.releaseLock() } }
const source = (): ApprovedByteSource => ({ maxBytes: 1024, read: async () => stream() })
const writer = (): ApprovedObjectWriter => ({ timeoutMs: 1000, maxBytes: 1024, write: async body => { expect(await consume(body)).toEqual(Buffer.from(bytes)); return { versionKey: 'v1', etag: 'opaque' } } })
const run = (target = writer(), origin = source(), patch = {}, execution = createExecutionContext({ entrypoint: 'http' })) => executePutObjectBlock({ inputs: { ...inputs, ...patch }, resolveObjectWriter: async () => target, resolveByteSource: async () => origin, execution } as BlockExecutorInput)
it('streams exact binary bytes and exposes only verified completion metadata, including zero-byte objects', async () => {
 expect(await run()).toEqual({ sizeBytes: bytes.length, sha256: hash(bytes), versionKey: 'v1', etag: 'opaque', errorCode: null })
 expect(await run({ ...writer(), write: async body => { expect(await consume(body)).toHaveLength(0); return { versionKey: null, etag: null } } }, { ...source(), read: async () => stream(new Uint8Array()) }, { expectedBytes: 0, expectedSha256: hash(new Uint8Array()) })).toEqual({ sizeBytes: 0, sha256: hash(new Uint8Array()), versionKey: null, etag: null, errorCode: null })
})
it('requires independent write and byte-source approval without allowing inline client bytes to manufacture a trusted source', async () => {
 for (const options of [{}, { resolveObjectWriter: async () => writer() }, { resolveByteSource: async () => source() }]) await expect(executePutObjectBlock({ inputs, ...options } as BlockExecutorInput)).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
 await expect(run(writer(), source(), { bytes: 'client payload' })).rejects.toBeDefined()
 const read = vi.fn(source().read)
 expect(await run({ ...writer(), maxBytes: 1 }, { ...source(), read })).toMatchObject({ sizeBytes: null, errorCode: 'OBJECT_TOO_LARGE' }); expect(read).not.toHaveBeenCalled()
})
it('fails an incomplete stream or wrong digest before the writer can observe successful end-of-stream', async () => {
 for (const [patch, code] of [[{ expectedBytes: bytes.length+1 }, 'OBJECT_SIZE_MISMATCH'], [{ expectedBytes: bytes.length-1 }, 'OBJECT_SIZE_MISMATCH'], [{ expectedSha256: '0'.repeat(64) }, 'OBJECT_DIGEST_MISMATCH']] as const) {
  let reachedEnd = false
  const result = await run({ ...writer(), write: async body => { await consume(body); reachedEnd = true; return { versionKey: 'v1', etag: 'opaque' } } }, source(), patch)
  expect(result).toEqual({ sizeBytes: null, sha256: null, versionKey: null, etag: null, errorCode: code }); expect(reachedEnd).toBe(false)
 }
})
it('limits actual streamed bytes and cancels sources after failure without returning partial success', async () => {
 const cancel = vi.fn(), data = new Uint8Array(1025)
 const result = await run({ ...writer(), write: async body => { await consume(body); return { versionKey: null, etag: null } } }, { maxBytes: 1024, read: async () => new ReadableStream({ start(c) { c.enqueue(data) }, cancel }) })
 expect(result).toMatchObject({ sizeBytes: null, errorCode: 'OBJECT_TOO_LARGE' }); expect(cancel).toHaveBeenCalledOnce()
})
it('rejects a provider that does not fully consume the source or returns unbounded/unexpected metadata', async () => {
 const cancelled = vi.fn()
 expect(await run({ ...writer(), write: async () => ({ versionKey: null, etag: null }) }, { maxBytes: 1024, read: async () => new ReadableStream({ cancel: cancelled }) })).toMatchObject({ errorCode: 'OBJECT_INVALID_RESPONSE' }); expect(cancelled).toHaveBeenCalledOnce()
 for (const value of [{ versionKey: '' }, { etag: 'bad\n' }, { secret: 'must-not-leak' }]) expect(await run({ ...writer(), write: async body => { await consume(body); return { versionKey: null, etag: null, ...value } } })).toMatchObject({ errorCode: 'OBJECT_INVALID_RESPONSE', sizeBytes: null })
})
it('does not let a writer swallow source validation errors and then claim successful storage', async () => {
 expect(await run({ ...writer(), write: async body => { try { await consume(body) } catch {} return { versionKey: 'invented', etag: null } } }, source(), { expectedSha256: '0'.repeat(64) })).toMatchObject({ errorCode: 'OBJECT_DIGEST_MISMATCH', versionKey: null })
})
it('bounds stalled source opening, stream reads and provider writes with cancellation', async () => {
 const cancelled = vi.fn(), write = vi.fn(async () => ({ versionKey: null, etag: null }))
 expect(await run({ ...writer(), timeoutMs: 10, write }, { maxBytes: 1024, read: () => new Promise(() => {}) })).toMatchObject({ errorCode: 'OBJECT_TIMEOUT' }); expect(write).not.toHaveBeenCalled()
 expect(await run({ ...writer(), timeoutMs: 10 }, { maxBytes: 1024, read: async () => new ReadableStream({ cancel: cancelled }) })).toMatchObject({ errorCode: 'OBJECT_TIMEOUT' }); expect(cancelled).toHaveBeenCalledOnce()
 expect(await run({ ...writer(), timeoutMs: 10, write: () => new Promise(() => {}) })).toMatchObject({ errorCode: 'OBJECT_TIMEOUT' })
})
it('cancels a late-opening source and a pre-aborted execution never consumes it', async () => {
 const cancelled = vi.fn(); let resolve!: (body: ReadableStream<Uint8Array>) => void
 expect(await run({ ...writer(), timeoutMs: 10 }, { maxBytes: 1024, read: () => new Promise(done => { resolve = done }) })).toMatchObject({ errorCode: 'OBJECT_TIMEOUT' })
 resolve(new ReadableStream({ cancel: cancelled })); await vi.waitFor(() => expect(cancelled).toHaveBeenCalled())
 const controller = new AbortController(); controller.abort(); const read = vi.fn(source().read)
 expect(await run(writer(), { ...source(), read }, {}, createExecutionContext({ entrypoint: 'http', signal: controller.signal }))).toMatchObject({ errorCode: 'OBJECT_TIMEOUT' }); expect(read).not.toHaveBeenCalled()
})
it('sanitizes provider failures and preserves an immutable-object conflict as an error', async () => {
 for (const error of [new Error('SYNTHETIC_SECRET_URL'), new ObjectOperationError('OBJECT_CONFLICT')]) {
  const result = await run({ ...writer(), write: async () => { throw error } }); expect(result).toMatchObject({ sizeBytes: null, errorCode: error instanceof ObjectOperationError ? 'OBJECT_CONFLICT' : 'OBJECT_UNAVAILABLE' }); expect(JSON.stringify(result)).not.toContain('SYNTHETIC')
 }
})
it('the shared literal/template contract rejects missing, unknown and inconsistent byte bounds', () => {
 expect(objectWriteInputError(inputs)).toBeNull()
 expect(objectWriteInputError({ ...inputs, expectedBytes: { template: '{{params.bytes}}' } }, v => !!v && typeof v === 'object' && 'template' in v)).toBeNull()
 for (const patch of [{ maxBytes: 0 }, { expectedBytes: 1025 }, { expectedBytes: -1 }, { sourceRef: '' }, { expectedSha256: 'invalid' }, { bucket: 'not-allowed' }]) expect(objectWriteInputError({ ...inputs, ...patch })).not.toBeNull()
})
it('executes via the registered DSL component with trusted host context and rejects auto-retry transactions before I/O', async () => {
 const api = { schemaVersion: 2, module: 'files', uuid: 'upload', fragment: true, params: [], blocks: [{ uuid: 'starter', nextBlock: 'write' }, { uuid: 'write', functionName: 'putObject', inputs, outputs: ['sha256', 'errorCode'], nextBlock: null }], response: { sha256: { template: '{{blocks.write.outputs.sha256}}' } } }
 const context = createExecutionContext({ entrypoint: 'http', principal: { tenantId: '11' } }), resolveObjectWriter = vi.fn(async () => writer()), resolveByteSource = vi.fn(async () => source()), transaction = vi.fn()
 const options = { context, loadApiJson: async () => api, resolveObjectWriter, resolveByteSource, executeTransaction: transaction, resolveCapabilities: () => ({ blocks: ['putObject'], modules: ['files'], datasources: { Lark: { read: [], write: [] } } }) }
 expect((await executeFragmentCommand({ fragmentUuid: 'upload', params: {} }, options)).data).toEqual({ sha256: hash(bytes) })
 expect(resolveObjectWriter.mock.calls[0]).toEqual([inputs.providerRef, inputs.objectKey, 'files', context]); expect(resolveByteSource.mock.calls[0]).toEqual([inputs.sourceRef, 'files', context])
 await expect(executeFragmentCommand({ fragmentUuid: 'upload', params: {} }, { ...options, loadApiJson: async () => ({ ...api, transaction: { datasource: 'Lark', retries: 1 } }) })).rejects.toMatchObject({ data: { code: 'TRANSACTION_SIDE_EFFECT_FORBIDDEN' } }); expect(transaction).not.toHaveBeenCalled(); expect(resolveObjectWriter).toHaveBeenCalledOnce()
})
it('preflights and executes template-driven putObject through the complete DSL without weakening byte validation', async()=>{
 const expression=(path:string)=>({template:'{{'+path+'}}'})
 const api={schemaVersion:2,module:'files',uuid:'files__put_template',fragment:true,params:['value'],blocks:[{uuid:'starter',nextBlock:'put'},
  {uuid:'put',functionName:'putObject',inputs:Object.fromEntries(Object.keys(inputs).map(key=>[key,expression('params.value.'+key)])),outputs:['sizeBytes','sha256','versionKey','etag','errorCode'],nextBlock:null}],response:expression('blocks.put.outputs')}
 let writes=0
 const options={context:createExecutionContext({entrypoint:'internal'}),loadApiJson:async()=>api,
  resolveCapabilities:()=>({blocks:['putObject'],modules:['files'],datasources:{}}),
  resolveByteSource:async()=>source(),resolveObjectWriter:async()=>({...writer(),write:async(body:ReadableStream<Uint8Array>)=>{writes++;await consume(body);return{versionKey:null,etag:null}}})}
 expect((await executeFragmentCommand({fragmentUuid:api.uuid,params:{value:inputs}},options)).data).toMatchObject({sizeBytes:bytes.length,sha256:hash(bytes),errorCode:null})
 await expect(executeFragmentCommand({fragmentUuid:api.uuid,params:{value:{...inputs,maxBytes:1}}},options)).rejects.toBeDefined()
 expect(writes).toBe(1)
 const literal={...api,blocks:[api.blocks[0],{...api.blocks[1],inputs:{...inputs,maxBytes:1}}]}
 await expect(executeFragmentCommand({fragmentUuid:api.uuid,params:{value:inputs}},{...options,loadApiJson:async()=>literal})).rejects.toMatchObject({data:{code:'API_JSON_INVALID_SCHEMA'}})
 expect(writes).toBe(1)
})
