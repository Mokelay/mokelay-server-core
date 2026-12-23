import { processorValidationError, type ProcessorExecutor } from './shared.js'
import { z } from 'zod'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"contact_normalize","displayName":"规范化联系方式","category":"transform","description":"规范化 phone/email 对象；手机号需要显式国际前缀，仅去除 ASCII 排版字符；邮箱保留本地部分大小写、点与标签，仅转换域名。返回脱敏显示，不证明号码存在或拥有权。","inputs":[{"key":"value","type":"object","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"无需参数。"}],"outputs":[{"key":"value","type":"object"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"联系方式语法无效。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[{"title":"邮箱域名规范化","processor":"contact_normalize","input":{"kind":"email","value":"User+tag@EXAMPLE.COM"},"output":{"kind":"email","issuer":"email:exact-local","value":"User+tag@example.com","masked":"U***@example.com"}}]}
 */
export const contactNormalizeProcessor: ProcessorExecutor = ({ value, label }) => {
  const input = z.object({ kind: z.enum(['phone','email']), value: z.string().min(1).max(320) }).strict().safeParse(value)
  if (!input.success) return processorValidationError('contact_normalize', label, '需要 kind/value 联系方式。')
  const raw = input.data.value.trim()
  if (input.data.kind === 'phone') {
    const normalized = raw.replace(/[ ()-]/g, '')
    if (!/^\+[1-9][0-9]{7,14}$/.test(normalized)) return processorValidationError('contact_normalize', label, '手机号需要 E.164 国际前缀。')
    return { kind: 'phone', issuer: 'phone:e164', value: normalized, masked: normalized.slice(0, 3) + '****' + normalized.slice(-4) }
  }
  const parts = raw.split('@')
  if (parts.length !== 2 || parts[0]!.length > 64 || /[\s/\\?#:%]/u.test(parts[1]!)) return processorValidationError('contact_normalize', label, '邮箱格式无效。')
  let domain: string
  try { domain = new URL('https://' + parts[1]).hostname.toLowerCase() } catch { return processorValidationError('contact_normalize', label, '邮箱域名无效。') }
  const normalized = parts[0] + '@' + domain
  if (!z.string().email().max(320).safeParse(normalized).success) return processorValidationError('contact_normalize', label, '邮箱格式无效。')
  const displayDomain = domain.length > 120 ? domain.slice(0, 117) + '...' : domain
  return { kind: 'email', issuer: 'email:exact-local', value: normalized, masked: Array.from(parts[0]!)[0] + '***@' + displayDomain }
}
