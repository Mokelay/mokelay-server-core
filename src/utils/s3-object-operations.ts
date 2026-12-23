import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { Readable } from 'node:stream'
import type { ApprovedObjectMetadata, ApprovedObjectRemover, ApprovedObjectWriter } from './orchestration-schema.js'
import { ObjectOperationError } from './blocks/objectOperation.js'

/** Supplied only by a host that has approved endpoint, bucket, key and caller.
 * This configuration is never accepted from DSL inputs or included in outputs. */
export type PrivateS3Configuration = Readonly<{ endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string; sessionToken?: string }>
const quiet = { debug() {}, info() {}, warn() {}, error() {} }
export function createPrivateS3Client(c: PrivateS3Configuration) {
  return new S3Client({ endpoint: c.endpoint, region: c.region, forcePathStyle: true, maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED', logger: quiet,
    credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, ...(c.sessionToken ? { sessionToken: c.sessionToken } : {}) } })
}
export function safeS3ObjectError(error: unknown): ObjectOperationError {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null
  const status = e?.$metadata?.httpStatusCode
  return new ObjectOperationError(status === 404 || e?.name === 'NoSuchKey' || e?.name === 'NoSuchVersion' ? 'OBJECT_NOT_FOUND'
    : status === 409 || status === 412 ? 'OBJECT_CONFLICT' : e?.name === 'BadDigest' ? 'OBJECT_DIGEST_MISMATCH' : 'OBJECT_UNAVAILABLE')
}
export function s3ObjectMetadata(configuration: PrivateS3Configuration, objectKey: string, versionKey?: string, timeoutMs = 10000): ApprovedObjectMetadata {
  const c = { ...configuration }
  return { timeoutMs, head: async signal => {
    const s3 = createPrivateS3Client(c)
    try {
      const result = await s3.send(new HeadObjectCommand({ Bucket: c.bucket, Key: objectKey, ...(versionKey !== undefined ? { VersionId: versionKey } : {}) }), { abortSignal: signal })
      // Missing size must fail the core metadata contract, never become a zero-byte object.
      return { sizeBytes: result.ContentLength ?? NaN, versionKey: result.VersionId ?? null, etag: result.ETag ?? null, contentType: result.ContentType ?? null }
    } catch (error) { throw safeS3ObjectError(error) } finally { s3.destroy() }
  } }
}
export function s3ObjectRemover(configuration: PrivateS3Configuration, objectKey: string, versionKey?: string, timeoutMs = 10000): ApprovedObjectRemover {
  const c = { ...configuration }
  return { timeoutMs, remove: async signal => {
    const s3 = createPrivateS3Client(c)
    try { await s3.send(new DeleteObjectCommand({ Bucket: c.bucket, Key: objectKey, ...(versionKey !== undefined ? { VersionId: versionKey } : {}) }), { abortSignal: signal }) }
    catch (error) { throw safeS3ObjectError(error) } finally { s3.destroy() }
  } }
}
export function s3ObjectWriter(configuration: PrivateS3Configuration, objectKey: string, maxBytes: number, timeoutMs = 60000): ApprovedObjectWriter {
  const c = { ...configuration }
  return { timeoutMs, maxBytes, write: async (body, expected, signal) => {
    const s3 = createPrivateS3Client(c), reader = body.getReader(), cancellation = new AbortController()
    const abort = () => cancellation.abort(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    let finished = false
    let streamError: unknown
    const upload = Readable.from((async function* () {
      try { while (true) { const item = await reader.read(); if (item.done) { finished = true; return } yield item.value } }
      finally { if (!finished) void reader.cancel().catch(() => {}); reader.releaseLock() }
    })(), { objectMode: false, highWaterMark: 65536 })
    // The SDK may remove its listener after an early HTTP rejection, while the
    // source still has a pending read. Retain our listener through destruction
    // and abort the request on source failure; do not leave an uncaught error.
    upload.on('error', error => { streamError = error; cancellation.abort(error) })
    try {
      const result = await s3.send(new PutObjectCommand({ Bucket: c.bucket, Key: objectKey, Body: upload,
        ContentLength: expected.sizeBytes, ChecksumSHA256: Buffer.from(expected.sha256, 'hex').toString('base64'),
        ContentType: 'application/octet-stream', IfNoneMatch: '*' }), { abortSignal: cancellation.signal })
      if (streamError) throw streamError
      return { versionKey: result.VersionId ?? null, etag: result.ETag ?? null }
    } catch (error) { throw streamError instanceof ObjectOperationError ? streamError : safeS3ObjectError(error) } finally {
      signal.removeEventListener('abort', abort)
      upload.destroy(); s3.destroy()
      // If the SDK rejects before it starts consuming the iterator, its finally
      // block has not run. Cancelling still releases the approved byte source.
      if (!finished) { void reader.cancel().catch(() => {}); try { reader.releaseLock() } catch {} }
    }
  } }
}
