import { Resolver } from 'node:dns/promises'
import { z } from 'zod'
import type { ApprovedDnsTarget, BlockExecutor } from '../orchestration-schema.js'
import type { ExecutionContext } from '../execution-context.js'
import { mokelayError } from '../mokelay-error.js'

const dnsName = /^(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.?$/
export const dnsLookupInputs = z.object({ resolverRef: z.string().regex(/^[a-z][a-z0-9_.-]{0,127}$/), name: z.string().min(3).max(254).regex(dnsName), recordType: z.literal('TXT').default('TXT') }).strict()
/**
 * @serverBlockDoc
 * {"version":1,"functionName":"dnsLookup","displayName":"查询受控DNS记录","category":"integration","description":"通过宿主登记的解析器查询TXT记录，限制超时、条数与字节数；结果仅为外部事实，所有权验证由DSL编排。","inputs":[{"key":"resolverRef","type":"string","required":true},{"key":"name","type":"string","required":true},{"key":"recordType","type":"string","required":false,"description":"当前仅支持TXT。"}],"outputs":[{"key":"records","type":"string[]"},{"key":"errorCode","type":"string|null"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"解析器未获宿主授权。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":false},{"key":"sideEffect","value":"external"}],"examples":[]}
 */
export const executeDnsLookupBlock: BlockExecutor = async ({ inputs, resolveDnsTarget, execution }) => {
  const p = dnsLookupInputs.parse(inputs)
  if (!resolveDnsTarget) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主未登记 DNS 解析器。', 403)
  return lookupApprovedTxt(await resolveDnsTarget(p.resolverRef, p.name), p.name, execution)
}

export async function lookupApprovedTxt(target: ApprovedDnsTarget, name: string, execution?: ExecutionContext) {
  if (!Number.isSafeInteger(target.timeoutMs) || target.timeoutMs < 1 || target.timeoutMs > 10000
    || !Number.isSafeInteger(target.maxRecords) || target.maxRecords < 1 || target.maxRecords > 100
    || !Number.isSafeInteger(target.maxResponseBytes) || target.maxResponseBytes < 1 || target.maxResponseBytes > 65536
    || (target.servers !== undefined && (!Array.isArray(target.servers) || !target.servers.length || target.servers.length > 3))) throw mokelayError('RUNTIME_CAPABILITY_DENIED', 'DNS 解析器契约无效。', 503)
  const remaining = Math.floor(Math.min(target.timeoutMs, (execution?.deadline ?? Infinity) - Date.now()))
  if (remaining < 1 || execution?.signal?.aborted) return { records: [], errorCode: 'DNS_TIMEOUT' }
  const resolver = new Resolver({ timeout: remaining, tries: 1 })
  try { if (target.servers) resolver.setServers([...target.servers]) }
  catch { throw mokelayError('RUNTIME_CAPABILITY_DENIED', 'DNS 解析器地址无效。', 503) }
  let cancelled = false
  const cancel = () => { cancelled = true; resolver.cancel() }
  execution?.signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, remaining)
  try {
    const answers = await resolver.resolveTxt(name)
    const records = answers.map(chunks => chunks.join(''))
    if (records.length > target.maxRecords || records.reduce((bytes, value) => bytes + Buffer.byteLength(value, 'utf8'), 0) > target.maxResponseBytes) return { records: [], errorCode: 'DNS_RESPONSE_TOO_LARGE' }
    return { records, errorCode: null }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENODATA' || code === 'ENOTFOUND') return { records: [], errorCode: null }
    return { records: [], errorCode: cancelled || code === 'ETIMEOUT' || code === 'ECANCELLED' ? 'DNS_TIMEOUT' : 'DNS_LOOKUP_FAILED' }
  } finally { clearTimeout(timer); execution?.signal?.removeEventListener('abort', cancel) }
}
