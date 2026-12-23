import { createHmac, timingSafeEqual, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { mokelayError } from '../mokelay-error.js'
import type { BlockExecutor } from '../orchestration-schema.js'

export const secretCryptoInputs = z.object({
  operation: z.enum(['hmac', 'verifyHmac', 'encrypt', 'decrypt']), credentialRef: z.string().min(1).max(128),
  data: z.string().max(2 * 1024 * 1024), signature: z.string().max(128).optional(),
  aad: z.string().max(1024).optional(),
}).strict()

/**
 * @serverBlockDoc
 * {"version":1,"functionName":"secretCrypto","displayName":"受控密钥运算","category":"utility",
 * "description":"宿主授权密钥引用的 HMAC-SHA256 和 AES-256-GCM；随机 96 位 nonce、128 位 tag，AAD 绑定用途。密钥不进入 DSL。",
 * "inputs":[{"key":"operation","type":"hmac|verifyHmac|encrypt|decrypt","required":true},{"key":"credentialRef","type":"string","required":true},{"key":"data","type":"string","required":true},{"key":"signature","type":"string","required":false},{"key":"aad","type":"string","required":false}],
 * "outputs":[{"key":"value","type":"string|null","description":"HMAC、v1 Base64URL 密文或解密 UTF-8；验证失败返回 null。"},{"key":"valid","type":"boolean","description":"认证结果；解密失败不返回候选明文。"}],
 * "errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"密钥引用未获授权。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":false}],"examples":[]}
 */
export const executeSecretCryptoBlock: BlockExecutor = async ({ inputs, resolveCredential }) => {
  const p = secretCryptoInputs.parse(inputs)
  if (p.operation !== 'decrypt' && Buffer.byteLength(p.data, 'utf8') > 1024 * 1024) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', '密钥运算输入超过 1 MiB。', 400)
  if (!resolveCredential) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主未配置密钥引用。', 403)
  if (p.operation === 'verifyHmac' && p.signature === undefined) throw mokelayError('API_JSON_INVALID_SCHEMA', '验签需要 signature。', 400)
  const key = await resolveCredential(p.credentialRef, p.operation)
  if (p.operation === 'encrypt' || p.operation === 'decrypt') {
    if (key.byteLength !== 32) throw mokelayError('RUNTIME_CAPABILITY_DENIED', 'AES-256-GCM 需要 32 字节密钥。', 500)
    if (p.operation === 'encrypt') {
      const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(p.aad ?? '', 'utf8'))
      const encrypted = Buffer.concat([cipher.update(p.data, 'utf8'), cipher.final()])
      return { value: `v1.${Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url')}`, valid: true }
    }
    try {
      if (!/^v1\.[A-Za-z0-9_-]+$/.test(p.data)) throw new Error()
      const packed = Buffer.from(p.data.slice(3), 'base64url')
      if (packed.length < 28 || packed.length > 1024 * 1024 + 28 || packed.toString('base64url') !== p.data.slice(3)) throw new Error()
      const cipher = createDecipheriv('aes-256-gcm', key, packed.subarray(0, 12))
      cipher.setAuthTag(packed.subarray(12, 28)); cipher.setAAD(Buffer.from(p.aad ?? '', 'utf8'))
      const clear = Buffer.concat([cipher.update(packed.subarray(28)), cipher.final()])
      return { value: new TextDecoder('utf-8', { fatal: true }).decode(clear), valid: true }
    } catch { return { value: null, valid: false } }
  }
  if (key.byteLength < 32) throw mokelayError('RUNTIME_CAPABILITY_DENIED', 'HMAC 密钥至少需要 256 位。', 500)
  const mac = createHmac('sha256', key).update(p.data).digest('base64url')
  if (p.operation === 'hmac') return { value: mac, valid: true }
  const supplied = Buffer.from(p.signature!, 'utf8'), expected = Buffer.from(mac, 'utf8')
  return { value: null, valid: supplied.length === expected.length && timingSafeEqual(supplied, expected) }
}
