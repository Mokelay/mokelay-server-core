import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { BlockExecutor } from '../orchestration-schema.js'
import { mokelayError } from '../mokelay-error.js'

export const getObjectInputs = z.object({ providerRef: z.string().min(1).max(128), objectKey: z.string().min(1).max(1024), versionKey: z.string().min(1).max(200).optional(), expectedSha256: z.string().regex(/^[a-f0-9]{64}$/), maxBytes: z.number().int().min(1).max(8 * 1024 * 1024), encoding: z.enum(['utf8', 'base64']) }).strict()
/** Provider adapters translate errors without leaking storage URLs or credentials. */
export class ObjectReadError extends Error {
  constructor(readonly code: 'OBJECT_NOT_FOUND' | 'OBJECT_UNAVAILABLE') { super(code) }
}
/**
 * @serverBlockDoc
 * {"version":1,"functionName":"getObject","category":"integration","displayName":"受控读取对象","description":"宿主按providerRef、对象键、版本和可信上下文批准读取。逐块限制字节并校验SHA-256，只返回完整候选文本或Base64；不返回存储URL或凭据。当前有界模式最多8MiB，文件流下载由协议适配器承担。","inputs":[{"key":"providerRef","type":"string","required":true,"description":"宿主批准的引用，可包含请求授权证明；调试轨迹必须脱敏，不可记录或复用其他请求的值。"},{"key":"objectKey","type":"string","required":true},{"key":"versionKey","type":"string","required":false},{"key":"expectedSha256","type":"string","required":true},{"key":"maxBytes","type":"number","required":true,"description":"原始字节和编码结果各自上限，1–8388608。"},{"key":"encoding","type":"string","required":true,"description":"utf8或base64。"}],"outputs":[{"key":"content","type":"string|null"},{"key":"sizeBytes","type":"number|null"},{"key":"sha256","type":"string|null"},{"key":"versionKey","type":"string|null"},{"key":"errorCode","type":"string|null"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"宿主未批准对象读取。"}],"config":[],"runtime":[{"key":"sideEffect","value":"external"},{"key":"requiresDatasource","value":false}],"examples":[]}
 */
export const executeGetObjectBlock: BlockExecutor = async ({ inputs, resolveObjectReader, execution }) => {
  const p = getObjectInputs.parse(inputs)
  if (!resolveObjectReader) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主未批准对象读取。', 403)
  const target = await resolveObjectReader(p.providerRef, p.objectKey, p.versionKey)
  if (!Number.isSafeInteger(target.timeoutMs) || target.timeoutMs < 1 || target.timeoutMs > 60_000 || !Number.isSafeInteger(target.maxBytes) || target.maxBytes < 1 || target.maxBytes > 8 * 1024 * 1024 || typeof target.read !== 'function') throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主对象读取预算无效。', 503)
  const limit = Math.min(p.maxBytes, target.maxBytes), controller = new AbortController()
  const cancel = () => controller.abort()
  let rejectAbort!: (reason: Error) => void
  const interrupted = new Promise<never>((_, reject) => { rejectAbort = reject })
  // Mark handled even if cancellation occurs before the first race is awaited.
  void interrupted.catch(() => {})
  controller.signal.addEventListener('abort', () => rejectAbort(new Error('Object read cancelled')), { once: true })
  execution?.signal?.addEventListener('abort', cancel, { once: true })
  if (execution?.signal?.aborted || (execution?.deadline ?? Infinity) <= Date.now()) cancel()
  const timer = setTimeout(cancel, Math.max(1, Math.min(target.timeoutMs, (execution?.deadline ?? Infinity) - Date.now())))
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, finished = false
  const fail = (errorCode: string) => ({ content: null, sizeBytes: null, sha256: null, versionKey: null, errorCode })
  try {
    if (controller.signal.aborted) return fail('OBJECT_TIMEOUT')
    const pending = target.read(controller.signal)
    void pending.then(result => { if (controller.signal.aborted) void result.body.cancel().catch(() => {}) }, () => {})
    const object = await Promise.race([pending, interrupted])
    reader = object.body.getReader()
    if (object.versionKey !== undefined && object.versionKey !== null && (typeof object.versionKey !== 'string' || !object.versionKey.length || object.versionKey.length > 200)) return fail('OBJECT_INVALID_RESPONSE')
    if (object.sizeBytes !== undefined && (!Number.isSafeInteger(object.sizeBytes) || object.sizeBytes < 0)) return fail('OBJECT_INVALID_RESPONSE')
    if (object.sizeBytes !== undefined && object.sizeBytes > limit) return fail('OBJECT_TOO_LARGE')
    if (p.versionKey !== undefined && object.versionKey !== p.versionKey) return fail('OBJECT_VERSION_MISMATCH')
    const chunks: Uint8Array[] = [], hash = createHash('sha256'); let sizeBytes = 0
    while (true) {
      const item = await Promise.race([reader.read(), interrupted]); if (item.done) { finished = true; break }
      if (!(item.value instanceof Uint8Array)) return fail('OBJECT_INVALID_RESPONSE')
      sizeBytes += item.value.byteLength
      if (sizeBytes > limit) return fail('OBJECT_TOO_LARGE')
      // Isolate mutable producer buffers before the next read.
      const bytes = new Uint8Array(item.value); hash.update(bytes); chunks.push(bytes)
    }
    if (object.sizeBytes !== undefined && object.sizeBytes !== sizeBytes) return fail('OBJECT_SIZE_MISMATCH')
    const sha256 = hash.digest('hex'); if (sha256 !== p.expectedSha256) return fail('OBJECT_DIGEST_MISMATCH')
    const bytes = Buffer.concat(chunks), content = p.encoding === 'base64' ? bytes.toString('base64') : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    if (new TextEncoder().encode(content).byteLength > limit) return fail('OBJECT_TOO_LARGE')
    if (controller.signal.aborted || (execution?.deadline ?? Infinity) <= Date.now()) return fail('OBJECT_TIMEOUT')
    return { content, sizeBytes, sha256, versionKey: object.versionKey ?? null, errorCode: null }
  } catch (error) {
    return fail(controller.signal.aborted ? 'OBJECT_TIMEOUT' : error instanceof ObjectReadError ? error.code : error instanceof TypeError ? 'OBJECT_INVALID_RESPONSE' : 'OBJECT_UNAVAILABLE')
  } finally {
    clearTimeout(timer); execution?.signal?.removeEventListener('abort', cancel)
    if (reader) {
      if (!finished) void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    controller.abort()
  }
}
