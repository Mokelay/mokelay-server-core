import { GetObjectCommand } from '@aws-sdk/client-s3'
import { createHash } from 'node:crypto'
import { ObjectOperationError } from './blocks/objectOperation.js'
import { createPrivateS3Client, safeS3ObjectError, type PrivateS3Configuration } from './s3-object-operations.js'

/** A host-approved immutable object selection. Never constructed directly from
 * request parameters: authorization and authoritative metadata come from DSL. */
export type ObjectStreamSelection = Readonly<{
  sizeBytes: number
  versionKey?: string
  etag?: string
  sha256: string
  range?: Readonly<{ start: number; end: number }>
}>

/** Stream bytes outside JSON variables, with bounded buffering and lifetime.
 * Headers are verified before exposing the body. A corrupt/truncated stream
 * fails the response; callers must not turn a mid-stream error into JSON 200.
 * Whole-object downloads verify SHA-256; a range relies on the exact immutable
 * object version and the previously verified full-object digest. */
export async function readS3ObjectStream(configuration: PrivateS3Configuration, objectKey: string, selection: ObjectStreamSelection,
  options: { signal?: AbortSignal; timeoutMs: number }) {
  const { sizeBytes, versionKey, etag, sha256, range } = selection
  const validText = (s: unknown, max: number) => typeof s === 'string' && s.length > 0 && s.length <= max && !/[\x00-\x1f\x7f]/.test(s)
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > 104857600 || !/^[a-f0-9]{64}$/.test(sha256)
    || !validText(objectKey, 1024) || (versionKey !== undefined && !validText(versionKey, 200)) || (etag !== undefined && !validText(etag, 1024))
    || !Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 60000
    || (range && (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end < range.start || range.end >= sizeBytes))) {
    throw new ObjectOperationError('OBJECT_INVALID_RESPONSE')
  }
  const expectedBytes = range ? range.end - range.start + 1 : sizeBytes
  const s3 = createPrivateS3Client({ ...configuration }), cancellation = new AbortController()
  const abort = () => cancellation.abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  if (options.signal?.aborted) abort()
  const timer = setTimeout(abort, options.timeoutMs)
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, disposed = false
  let exposed: ReadableStreamDefaultController<Uint8Array> | undefined
  const clean = (cancel: boolean) => {
    if (disposed) return
    disposed = true; clearTimeout(timer); options.signal?.removeEventListener('abort', abort)
    cancellation.signal.removeEventListener('abort', failAbort)
    if (reader) {
      if (cancel) void reader.cancel().catch(() => {}).finally(() => { try { reader!.releaseLock() } catch {} })
      else reader.releaseLock()
    }
    s3.destroy()
  }
  const failAbort = () => { exposed?.error(new ObjectOperationError('OBJECT_UNAVAILABLE')); clean(true) }
  cancellation.signal.addEventListener('abort', failAbort, { once: true })
  try {
    if (cancellation.signal.aborted) throw new ObjectOperationError('OBJECT_UNAVAILABLE')
    const response = await s3.send(new GetObjectCommand({ Bucket: configuration.bucket, Key: objectKey,
      ...(versionKey !== undefined ? { VersionId: versionKey } : {}), ...(etag !== undefined ? { IfMatch: etag } : {}),
      ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}) }), { abortSignal: cancellation.signal })
    if (!response.Body) throw new ObjectOperationError('OBJECT_INVALID_RESPONSE')
    reader = response.Body.transformToWebStream().getReader()
    if (disposed || cancellation.signal.aborted) { void reader.cancel().catch(() => {}).finally(() => { try { reader!.releaseLock() } catch {} }); throw new ObjectOperationError('OBJECT_UNAVAILABLE') }
    if (versionKey !== undefined && response.VersionId !== versionKey) throw new ObjectOperationError('OBJECT_VERSION_MISMATCH')
    if (etag !== undefined && response.ETag !== etag) throw new ObjectOperationError('OBJECT_VERSION_MISMATCH')
    if (response.ContentLength !== expectedBytes) throw new ObjectOperationError('OBJECT_SIZE_MISMATCH')
    if (response.$metadata.httpStatusCode !== (range ? 206 : 200)
      || response.ContentRange !== (range ? `bytes ${range.start}-${range.end}/${sizeBytes}` : undefined)) throw new ObjectOperationError('OBJECT_INVALID_RESPONSE')
    let bytes = 0, tail: Uint8Array | undefined
    const hash = range ? undefined : createHash('sha256')
    return { sizeBytes: expectedBytes, versionKey: response.VersionId ?? null, etag: response.ETag ?? null,
      body: new ReadableStream<Uint8Array>({
        start(controller) { exposed = controller },
        async pull(controller) {
          try {
            const item = await reader!.read()
            if (disposed) return
            if (item.done) {
              if (bytes !== expectedBytes) throw new ObjectOperationError('OBJECT_SIZE_MISMATCH')
              if (hash && hash.digest('hex') !== sha256) throw new ObjectOperationError('OBJECT_DIGEST_MISMATCH')
              if (tail) controller.enqueue(tail)
              controller.close(); clean(false); return
            }
            if (!(item.value instanceof Uint8Array)) throw new ObjectOperationError('OBJECT_INVALID_RESPONSE')
            bytes += item.value.byteLength
            if (bytes > expectedBytes) throw new ObjectOperationError('OBJECT_SIZE_MISMATCH')
            const chunk = new Uint8Array(item.value); hash?.update(chunk)
            // Hold the final chunk until the digest is verified. Otherwise an
            // HTTP client could accept Content-Length bytes before EOF fails.
            if (hash) { if (tail) controller.enqueue(tail); tail = chunk }
            else controller.enqueue(chunk)
          } catch (error) {
            if (!disposed) { controller.error(error instanceof ObjectOperationError ? error : safeS3ObjectError(error)); clean(true) }
          }
        },
        cancel() { clean(true) },
      }, { highWaterMark: 65536, size: chunk => chunk.byteLength }),
    }
  } catch (error) { clean(true); throw error instanceof ObjectOperationError ? error : safeS3ObjectError(error) }
}
