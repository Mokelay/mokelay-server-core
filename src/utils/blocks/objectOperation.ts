import { z } from 'zod'
import type { ExecutionContext } from '../execution-context.js'
import { mokelayError } from '../mokelay-error.js'

const text = (maximum: number) => z.string().min(1).max(maximum).refine(value => !/[\x00-\x1f\x7f]/.test(value))
export const objectOperationInputs = z.object({ providerRef: text(128), objectKey: text(1024), versionKey: text(200).optional() }).strict()
export const objectMetadataSchema = z.object({ sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), versionKey: text(200).nullable(), etag: text(1024).nullable(), contentType: text(200).nullable() }).strict()
/** Adapters translate provider errors into these codes; raw errors never escape. */
export class ObjectOperationError extends Error {
  constructor(readonly code: 'OBJECT_NOT_FOUND' | 'OBJECT_UNAVAILABLE' | 'OBJECT_VERSION_MISMATCH' | 'OBJECT_CONFLICT' | 'OBJECT_TOO_LARGE' | 'OBJECT_SIZE_MISMATCH' | 'OBJECT_DIGEST_MISMATCH' | 'OBJECT_INVALID_RESPONSE') { super(code) }
}
/** No retry here: callers must decide whether another external operation is safe. */
export async function runObjectOperation<T>(timeoutMs: number, execute: (signal: AbortSignal) => Promise<T>, execution?: ExecutionContext): Promise<{ value: T; errorCode: null } | { value: null; errorCode: string }> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000 || typeof execute !== 'function') throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主对象操作预算无效。', 503)
  const controller = new AbortController(), cancel = () => controller.abort()
  let rejectAbort!: (reason: Error) => void
  const interrupted = new Promise<never>((_, reject) => { rejectAbort = reject }); void interrupted.catch(() => {})
  controller.signal.addEventListener('abort', () => rejectAbort(new Error('Object operation cancelled')), { once: true })
  execution?.signal?.addEventListener('abort', cancel, { once: true })
  if (execution?.signal?.aborted || (execution?.deadline ?? Infinity) <= Date.now()) cancel()
  const timer = setTimeout(cancel, Math.max(1, Math.min(timeoutMs, (execution?.deadline ?? Infinity) - Date.now())))
  try {
    if (controller.signal.aborted) return { value: null, errorCode: 'OBJECT_TIMEOUT' }
    const value = await Promise.race([execute(controller.signal), interrupted])
    if (controller.signal.aborted || (execution?.deadline ?? Infinity) <= Date.now()) return { value: null, errorCode: 'OBJECT_TIMEOUT' }
    return { value, errorCode: null }
  } catch (error) {
    return { value: null, errorCode: controller.signal.aborted ? 'OBJECT_TIMEOUT' : error instanceof ObjectOperationError ? error.code : 'OBJECT_UNAVAILABLE' }
  } finally { clearTimeout(timer); execution?.signal?.removeEventListener('abort', cancel); controller.abort() }
}
