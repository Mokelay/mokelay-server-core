import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { assertExecutionActive } from '../execution-context.js'
import { mokelayError } from '../mokelay-error.js'
import type { BlockExecutor } from '../orchestration-schema.js'

export const verifyTotpInputs = z.object({
  credentialRef: z.string().min(1).max(512),
  code: z.string().regex(/^[0-9]{6}(?:[0-9]{2})?$/),
  at: z.string().datetime({ offset: true }).optional(),
  algorithm: z.enum(['sha1', 'sha256', 'sha512']).default('sha1'),
  digits: z.union([z.literal(6), z.literal(8)]).default(6),
  periodSeconds: z.number().int().min(15).max(120).default(30),
  window: z.number().int().min(0).max(2).default(1),
}).strict()

/**
 * @serverBlockDoc
 * {"version":1,"functionName":"verifyTotp","displayName":"验证 TOTP","category":"utility","description":"RFC 6238：通过宿主凭据引用验证时间口令，完整比较有界窗口；返回匹配时间步，不消费证明。防重放和失败限流由事务 DSL 执行。","inputs":[{"key":"credentialRef","type":"string","required":true,"description":"宿主批准的密钥引用，禁止明文 seed。"},{"key":"code","type":"string","required":true},{"key":"at","type":"string","required":false,"description":"宿主时间节点的 RFC3339 时间；省略时读取宿主时钟。"},{"key":"algorithm","type":"sha1|sha256|sha512","required":false,"defaultValue":"sha1"},{"key":"digits","type":"number","required":false,"defaultValue":6},{"key":"periodSeconds","type":"number","required":false,"defaultValue":30},{"key":"window","type":"number","required":false,"defaultValue":1,"description":"前后最多 2 个时间步。"}],"outputs":[{"key":"valid","type":"boolean"},{"key":"step","type":"string|null","description":"匹配的非负十进制时间步；在锁内与 last_used_step 比较并消费。"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"凭据引用未获宿主授权或密钥长度无效。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":false},{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const executeVerifyTotpBlock: BlockExecutor = async ({ inputs, resolveCredential, execution }) => {
  const p = verifyTotpInputs.parse(inputs)
  if (execution) assertExecutionActive(execution)
  if (!resolveCredential) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主未配置 TOTP 凭据引用。', 403)
  const milliseconds = p.at === undefined ? Date.now() : Date.parse(p.at)
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) throw mokelayError('API_JSON_INVALID_SCHEMA', 'TOTP 时间必须是 Unix 纪元后的有效时间。', 400)
  const counter = BigInt(Math.floor(milliseconds / (p.periodSeconds * 1000)))
  const secret = Buffer.from(await resolveCredential(p.credentialRef, 'verifyTotp'))
  try {
    if (execution) assertExecutionActive(execution)
    if (secret.length < 16 || secret.length > 64) throw mokelayError('RUNTIME_CAPABILITY_DENIED', 'TOTP 密钥需要 16–64 字节。', 403)
    const supplied = Buffer.from(p.code), bytes = Buffer.alloc(8)
    let matched: string | null = null
    // RFC 4226 dynamic truncation; RFC 6238 moving factor. Do not return early
    // on a match, and keep the latest matching step if a window has a collision.
    for (let offset = -p.window; offset <= p.window; offset++) {
      const step = counter + BigInt(offset)
      if (step < 0n) continue
      bytes.writeBigUInt64BE(step)
      const hmac = createHmac(p.algorithm, secret).update(bytes).digest()
      const start = hmac[hmac.length - 1]! & 15
      const truncated = hmac.readUInt32BE(start) & 0x7fffffff
      const expected = Buffer.from(String(truncated % (10 ** p.digits)).padStart(p.digits, '0'))
      if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) matched = step.toString()
    }
    if (execution) assertExecutionActive(execution)
    return { valid: matched !== null, step: matched }
  } finally {
    // Only clear our copy, never mutate a host's cached credential buffer.
    secret.fill(0)
  }
}
