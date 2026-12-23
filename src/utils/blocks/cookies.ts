import { getCookie, getHeader, setCookie } from 'h3'
import { z } from 'zod'
import { requireHttpEvent } from '../execution-context.js'
import { mokelayError } from '../mokelay-error.js'
import type { BlockExecutor } from '../orchestration-schema.js'

export const readCookieInputs = z.object({ name: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).strict()
const cookieOptions = readCookieInputs.extend({
  value: z.string().max(4096),
  path: z.string().startsWith('/').max(1024).default('/'),
  httpOnly: z.boolean().default(true), secure: z.boolean().default(true),
  sameSite: z.enum(['strict', 'lax', 'none']).default('lax'),
}).strict()
// A structural union preserves XOR during template-aware preflight as well as runtime validation.
export const setCookieInputs = z.union([
  cookieOptions.extend({ maxAge: z.number().int().min(0).max(366 * 86400), expires: z.never().optional() }).strict(),
  cookieOptions.extend({ expires: z.string().datetime({ offset: true }), maxAge: z.never().optional() }).strict(),
])

/**
 * @serverBlockDoc
 * {"version":1,"functionName":"readCookie","displayName":"读取 Cookie","category":"session",
 * "description":"读取指定 HTTP Cookie；缺失、重复或超长返回 null。Cookie 值是未认证输入。",
 * "inputs":[{"key":"name","type":"string","required":true,"description":"Cookie 名称。"}],
 * "outputs":[{"key":"value","type":"string|null","description":"原始值，不授予身份。"}],
 * "errors":[{"code":"RUNTIME_TRANSPORT_REQUIRED","description":"需要 HTTP 上下文。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":false}],"examples":[]}
 */
export const executeReadCookieBlock: BlockExecutor = async ({ event, inputs }) => {
  const { name } = readCookieInputs.parse(inputs)
  const http = requireHttpEvent(event)
  const occurrences = (getHeader(http, 'cookie') ?? '').split(';').filter(part => part.trim().startsWith(`${name}=`))
  if (occurrences.length !== 1) return { value: null }
  const value = getCookie(http, name)
  return { value: value && value.length <= 4096 ? value : null }
}

export const readCookiesInputs = z.object({
  prefix: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  maxItems: z.number().int().min(1).max(128).default(30),
}).strict()

/**
 * @serverBlockDoc
 * {"version":1,"functionName":"readCookies","displayName":"按前缀读取 Cookie","category":"session",
 * "description":"读取有界、唯一名称的原始 Cookie；重复、空值及超长值不返回，超出数量上限拒绝。结果不授予身份。",
 * "inputs":[{"key":"prefix","type":"string","required":true},{"key":"maxItems","type":"number","required":false,"defaultValue":30}],
 * "outputs":[{"key":"items","type":"array","description":"原始 name/value 集合，整体为敏感输出。"}],
 * "errors":[{"code":"RUNTIME_LIMIT_EXCEEDED","description":"匹配 Cookie 数量超过上限。"},{"code":"RUNTIME_TRANSPORT_REQUIRED","description":"需要 HTTP 上下文。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":false}],"examples":[]}
 */
export const executeReadCookiesBlock: BlockExecutor = async ({ event, inputs }) => {
  const { prefix, maxItems } = readCookiesInputs.parse(inputs), http = requireHttpEvent(event)
  const counts = new Map<string, number>()
  for (const part of (getHeader(http, 'cookie') ?? '').split(';')) {
    const name = part.trim().split('=', 1)[0]!
    if (!part.includes('=') || !name.startsWith(prefix) || !/^[A-Za-z0-9_-]{1,128}$/.test(name)) continue
    counts.set(name, (counts.get(name) ?? 0) + 1)
    if (counts.size > maxItems) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', '匹配 Cookie 数量超过上限。', 400)
  }
  const items = []
  for (const [name, count] of counts) {
    if (count !== 1) continue
    const value = getCookie(http, name)
    if (value && value.length <= 4096) items.push({ name, value })
  }
  return { items }
}

/**
 * @serverBlockDoc
 * {"version":1,"functionName":"setCookie","displayName":"设置 Cookie","category":"session",
 * "description":"在事务提交后设置 HTTP Cookie，默认 Secure、HttpOnly、SameSite=Lax。",
 * "inputs":[{"key":"name","type":"string","required":true},{"key":"value","type":"string","required":true},{"key":"maxAge","type":"number","required":false},{"key":"expires","type":"string","required":false,"description":"绝对 ISO 到期时间，与 maxAge 二选一。"},{"key":"path","type":"string","required":false},{"key":"secure","type":"boolean","required":false},{"key":"httpOnly","type":"boolean","required":false},{"key":"sameSite","type":"string","required":false}],
 * "outputs":[],"errors":[{"code":"API_JSON_INVALID_SCHEMA","description":"Cookie 参数无效。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":false}],"examples":[]}
 */
export const executeSetCookieBlock: BlockExecutor = async ({ event, inputs }) => {
  const { name, value, expires, ...options } = setCookieInputs.parse(inputs)
  if ((name.startsWith('__Host-') && (!options.secure || options.path !== '/')) || (options.sameSite === 'none' && !options.secure)) {
    throw mokelayError('API_JSON_INVALID_SCHEMA', 'Cookie 安全属性不符合名称或 SameSite 要求。', 400)
  }
  setCookie(requireHttpEvent(event), name, value, { ...options, ...(expires ? { expires: new Date(expires) } : {}) })
  return {}
}
