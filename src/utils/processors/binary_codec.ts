import { z } from 'zod'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

const encoding = z.enum(['utf8', 'base64', 'base64url', 'hex', 'bytes'])
const schema = z.object({ from: encoding, to: encoding, maxBytes: z.number().int().positive().max(16 * 1024 * 1024).optional() }).strict()
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"binary_codec","displayName":"字节编码转换","category":"transform","description":"UTF-8、规范 Base64、Base64URL、Hex 和运行时字节之间转换，默认 1 MiB，可显式提升至 16 MiB；UTF-8 解码拒绝无效序列。","inputs":[{"key":"value","type":"string|Uint8Array","required":true}],"params":[{"key":"options","type":"object","required":true,"description":"from/to: utf8、base64、base64url、hex 或 bytes。可配置 maxBytes。"}],"outputs":[{"key":"value","type":"string|Uint8Array"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"编码无效或超过预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const binaryCodecProcessor: ProcessorExecutor = ({ value, params, label }) => {
  const parsed = schema.safeParse(params[0])
  if (params.length !== 1 || !parsed.success) return processorConfigError('binary_codec', '需要 from/to 编码。')
  const { from, to, maxBytes = 1024 * 1024 } = parsed.data
  try {
    let bytes: Buffer
    if (from === 'bytes') {
      if (!(value instanceof Uint8Array) || value.byteLength > maxBytes) throw new Error()
      bytes = Buffer.from(value)
    } else {
      if (typeof value !== 'string' || value.length > Math.max(4, 2 * maxBytes)) throw new Error()
      if (from === 'hex' && !/^(?:[a-fA-F0-9]{2})*$/.test(value)) throw new Error()
      if (from === 'base64url' && !/^[A-Za-z0-9_-]*$/.test(value)) throw new Error()
      bytes = Buffer.from(value, from)
      if ((from === 'base64' || from === 'base64url') && bytes.toString(from) !== value) throw new Error()
    }
    if (bytes.byteLength > maxBytes) throw new Error()
    if (to === 'bytes') return bytes
    return to === 'utf8' ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : bytes.toString(to)
  } catch { return processorValidationError('binary_codec', label, '编码无效或超过预算。') }
}
