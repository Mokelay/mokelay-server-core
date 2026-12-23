import { z } from 'zod'
import { createHash, timingSafeEqual } from 'node:crypto'
import type { ApprovedHttpTarget, BlockExecutor } from '../orchestration-schema.js'
import type { ExecutionContext } from '../execution-context.js'
import { mokelayError } from '../mokelay-error.js'
import { canonicalJson } from '../processors/canonical_json.js'

export const httpRequestInputs = z.object({ targetRef: z.string().min(1).max(128), body: z.unknown().optional(), idempotencyKey: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/).optional() }).strict()
/**
 * @serverBlockDoc
 * {"version":1,"functionName":"httpRequest","displayName":"访问登记的供应商","category":"integration","description":"仅访问宿主批准的 targetRef；宿主决定 URL、方法、凭据、超时和响应上限；可用仅宿主可设置的 bodySha256 将请求绑定到 canonical_json 的 UTF-8 SHA-256，内容不符时联网前拒绝。禁止重定向，返回受理响应，网络失败由 DSL 编排持久处理。","inputs":[{"key":"targetRef","type":"string","required":true},{"key":"body","type":"unknown","required":false},{"key":"idempotencyKey","type":"string","required":false}],"outputs":[{"key":"status","type":"number","description":"HTTP 状态，网络失败为 0。"},{"key":"data","type":"unknown|null"},{"key":"errorCode","type":"string|null"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"目标未获宿主授权。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":false},{"key":"sideEffect","value":"external"}],"examples":[]}
 */
export const executeHttpRequestBlock: BlockExecutor = async ({ inputs, resolveHttpTarget, execution }) => {
  const p = httpRequestInputs.parse(inputs)
  if (!resolveHttpTarget) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主未登记外部访问目标。', 403)
  return requestApprovedJson(await resolveHttpTarget(p.targetRef), p, execution)
}

/** Shared host adapter transport; callers supply an already authorized target. */
export async function requestApprovedJson(target: ApprovedHttpTarget, p: { body?: unknown, idempotencyKey?: string }, execution?: ExecutionContext) {
  let url: URL
  try { url = new URL(target.url) } catch { throw mokelayError('RUNTIME_CAPABILITY_DENIED', '供应商地址无效。', 503) }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash || !['GET','POST','PUT','PATCH','DELETE'].includes(target.method)
    || !Number.isSafeInteger(target.timeoutMs) || target.timeoutMs < 1 || target.timeoutMs > 60_000
    || !Number.isSafeInteger(target.maxResponseBytes) || target.maxResponseBytes < 1 || target.maxResponseBytes > 2 * 1024 * 1024) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '供应商契约无效。', 503)
  if (target.transport !== undefined && (url.protocol !== 'https:' || typeof target.transport !== 'function')) {
    throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主专用传输要求 HTTPS 和受信适配器。', 503)
  }
  const body = p.body === undefined ? undefined : canonicalJson(p.body)
  if (target.bodySha256 !== undefined) {
    if (typeof target.bodySha256 !== 'string' || !/^[a-f0-9]{64}$/.test(target.bodySha256) || body === undefined
      || !timingSafeEqual(createHash('sha256').update(body, 'utf8').digest(), Buffer.from(target.bodySha256, 'hex'))) {
      throw mokelayError('RUNTIME_CAPABILITY_DENIED', '请求内容与宿主授权的摘要不一致。', 403)
    }
  }
  if (target.method === 'GET' && body !== undefined) throw mokelayError('API_JSON_INVALID_SCHEMA', 'GET 供应商请求不能含 body。', 400)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  execution?.signal?.addEventListener('abort', cancel, { once: true })
  if (execution?.signal?.aborted) controller.abort()
  const timeout = setTimeout(cancel, Math.max(1, Math.min(target.timeoutMs, (execution?.deadline ?? Infinity) - Date.now())))
  try {
    const dispatch = target.transport ?? fetch
    const response = await dispatch(url, { method: target.method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...target.headers, ...(p.idempotencyKey ? { 'idempotency-key': p.idempotencyKey } : {}) }, body, redirect: 'error', signal: controller.signal })
    if (target.transport && (response.redirected || (response.status >= 300 && response.status < 400))) {
      await response.body?.cancel()
      return { status: response.status, data: null, errorCode: 'HTTP_REDIRECT_DENIED' }
    }
    const reader = response.body?.getReader(), chunks: Uint8Array[] = []
    let size = 0
    if (reader) {
      try { while (true) {
        const item = await reader.read(); if (item.done) break
        size += item.value.byteLength
        if (size > target.maxResponseBytes) { await reader.cancel(); return { status: response.status, data: null, errorCode: 'HTTP_RESPONSE_TOO_LARGE' } }
        chunks.push(item.value)
      } } finally { reader.releaseLock() }
    }
    if (!size) return { status: response.status, data: null, errorCode: null }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
      const data: unknown = JSON.parse(text); canonicalJson(data)
      return { status: response.status, data, errorCode: null }
    } catch { return { status: response.status, data: null, errorCode: 'HTTP_RESPONSE_INVALID' } }
  } catch { return { status: 0, data: null, errorCode: controller.signal.aborted ? 'HTTP_TIMEOUT' : 'HTTP_NETWORK_ERROR' } }
  finally { clearTimeout(timeout); execution?.signal?.removeEventListener('abort', cancel) }
}
