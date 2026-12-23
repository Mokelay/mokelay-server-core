import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { BlockExecutor } from '../orchestration-schema.js'
import { mokelayError } from '../mokelay-error.js'
import { ObjectOperationError, runObjectOperation } from './objectOperation.js'
const text = (max: number) => z.string().min(1).max(max).refine(value => !/[\x00-\x1f\x7f]/.test(value))
export const putObjectInputShape = z.object({ providerRef: text(128), objectKey: text(1024), sourceRef: text(128), expectedBytes: z.number().int().min(0).max(104857600), expectedSha256: z.string().regex(/^[a-f0-9]{64}$/), maxBytes: z.number().int().min(1).max(104857600) }).strict()
export const putObjectInputs = putObjectInputShape.refine(p => p.expectedBytes <= p.maxBytes)
const metadataSchema = z.object({ versionKey: text(200).nullable(), etag: text(1024).nullable() }).strict()
/**
 * @serverBlockDoc
 * {"version":1,"functionName":"putObject","category":"integration","displayName":"流式写入受控对象","description":"宿主分别批准字节源和不可变候选对象。流式检查实际大小和SHA-256，只有完整消费及存储确认后返回元数据；不把正文放入DSL变量。失败候选由预登记的回收流程清理，不更新业务权威状态。","inputs":[{"key":"providerRef","type":"string","required":true,"description":"宿主批准的引用，可包含请求授权证明；调试轨迹必须脱敏，不可记录或复用其他请求的值。"},{"key":"objectKey","type":"string","required":true},{"key":"sourceRef","type":"string","required":true},{"key":"expectedBytes","type":"number","required":true},{"key":"expectedSha256","type":"string","required":true},{"key":"maxBytes","type":"number","required":true}],"outputs":[{"key":"sizeBytes","type":"number|null"},{"key":"sha256","type":"string|null"},{"key":"versionKey","type":"string|null"},{"key":"etag","type":"string|null"},{"key":"errorCode","type":"string|null"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"宿主未批准字节源或对象写入。"}],"config":[],"runtime":[{"key":"sideEffect","value":"external"},{"key":"requiresDatasource","value":false}],"examples":[]}
 */
export const executePutObjectBlock: BlockExecutor = async ({ inputs, resolveByteSource, resolveObjectWriter, execution }) => {
  const p = putObjectInputs.parse(inputs)
  if (!resolveByteSource || !resolveObjectWriter) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主未批准字节源或对象写入。', 403)
  const target = await resolveObjectWriter(p.providerRef, p.objectKey)
  const source = await resolveByteSource(p.sourceRef)
  for (const maximum of [target.maxBytes, source.maxBytes]) if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 104857600) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主对象写入预算无效。', 503)
  if (typeof target.write !== 'function' || typeof source.read !== 'function') throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主对象写入适配器无效。', 503)
  const empty = { sizeBytes: null, sha256: null, versionKey: null, etag: null }, limit = Math.min(p.maxBytes, target.maxBytes, source.maxBytes)
  if (p.expectedBytes > limit) return { ...empty, errorCode: 'OBJECT_TOO_LARGE' }
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, finished = false, sizeBytes = 0, sha256: string | null = null
  let validationError: ObjectOperationError | undefined
  const fail = (code: ConstructorParameters<typeof ObjectOperationError>[0]): never => { validationError = new ObjectOperationError(code); throw validationError }
  const result = await runObjectOperation(target.timeoutMs, async signal => {
    const pending = source.read(signal)
    void pending.then(body => { if (signal.aborted) void body.cancel().catch(() => {}) }, () => {})
    const body = await pending
    if (signal.aborted) { void body.cancel().catch(() => {}); throw new Error('Cancelled') }
    reader = body.getReader(); const hash = createHash('sha256')
    const verified = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const item = await reader!.read()
          if (signal.aborted) throw new Error('Cancelled')
          if (item.done) {
            if (sizeBytes !== p.expectedBytes) fail('OBJECT_SIZE_MISMATCH')
            sha256 = hash.digest('hex')
            if (sha256 !== p.expectedSha256) fail('OBJECT_DIGEST_MISMATCH')
            finished = true; controller.close(); return
          }
          if (!(item.value instanceof Uint8Array)) fail('OBJECT_INVALID_RESPONSE')
          sizeBytes += item.value.byteLength
          if (sizeBytes > limit) fail('OBJECT_TOO_LARGE')
          if (sizeBytes > p.expectedBytes) fail('OBJECT_SIZE_MISMATCH')
          // A provider may reuse input buffers; isolate bytes before hashing/enqueueing.
          const bytes = new Uint8Array(item.value); hash.update(bytes); controller.enqueue(bytes)
        } catch (error) { controller.error(error) }
      },
      cancel(reason) { return reader!.cancel(reason) },
    }, { highWaterMark: 0 })
    let stored: unknown
    try { stored = await target.write(verified, { sizeBytes: p.expectedBytes, sha256: p.expectedSha256 }, signal) }
    catch (error) { throw validationError ?? error }
    if (validationError) throw validationError
    if (!finished) fail('OBJECT_INVALID_RESPONSE')
    const metadata = metadataSchema.safeParse(stored)
    if (!metadata.success) fail('OBJECT_INVALID_RESPONSE')
    return metadata.data
  }, execution)
  if (reader) { if (!finished) void reader.cancel().catch(() => {}); reader.releaseLock() }
  if (result.errorCode) return { ...empty, errorCode: result.errorCode }
  return { sizeBytes, sha256, ...result.value, errorCode: null }
}
