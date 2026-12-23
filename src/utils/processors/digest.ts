import { createHash } from 'node:crypto'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"digest","category":"transform","displayName":"计算摘要","description":"对 UTF-8 字符串或字节序列计算 SHA-256，输出 hex 或 base64url；不用于密码存储。","inputs":[{"key":"value","type":"string|Uint8Array","required":true}],"params":[{"key":"param","type":"string|number","required":false,"description":"可选 hex 或 base64url，默认 hex。"}],"outputs":[{"key":"value","type":"string|Uint8Array"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"输入无效。"}],"config":[],"runtime":[],"examples":[]}
 */
export const digestProcessor: ProcessorExecutor = ({ value, params, label }) => {
  const encoding = params[0] ?? 'hex'
  if (params.length > 1 || !['hex', 'base64url'].includes(String(encoding))) processorConfigError('digest', '编码必须是 hex 或 base64url。')
  if ((typeof value !== 'string' && !(value instanceof Uint8Array)) || Buffer.byteLength(value) > 1024 * 1024) processorValidationError('digest', label, '必须为不超过 1MiB 的 UTF-8 字符串或字节序列。')
  return createHash('sha256').update(value).digest(encoding as 'hex' | 'base64url')
}
