import { z } from 'zod'
import { processorConfigError, type ProcessorExecutor } from './shared.js'

const options = z.object({ allowedPrefixes: z.array(z.string().startsWith('/').max(256)).min(1).max(64), fallback: z.string().startsWith('/').max(256) }).strict()
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"url_path","displayName":"站内返回路径","category":"transform","description":"解码后检查站内路径及前缀白名单；外域、反斜杠、控制字符、双重编码及越界路径返回配置的安全默认路径。","inputs":[{"key":"value","type":"string","required":true}],"params":[{"key":"options","type":"object","required":true,"description":"allowedPrefixes 为站内路径前缀数组，fallback 为安全默认路径。"}],"outputs":[{"key":"value","type":"string"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"白名单或默认路径无效。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const urlPathProcessor: ProcessorExecutor = ({ value, params }) => {
  const result = options.safeParse(params[0])
  const safe = (path: string) => /^\/(?!\/)/.test(path) && !/[\\\x00-\x20\x7f%?#]/.test(path) && !path.split('/').some(part => part === '.' || part === '..')
  if (params.length !== 1 || !result.success || !safe(result.data.fallback) || result.data.allowedPrefixes.some(path => !safe(path))) return processorConfigError('url_path', '需要安全的路径白名单及默认路径。')
  const p = result.data
  if (typeof value !== 'string' || value.length > 1024) return p.fallback
  try {
    const decoded = decodeURIComponent(value)
    if (!safe(decoded)) return p.fallback
    const allowed = p.allowedPrefixes.some(prefix => decoded === prefix || (prefix !== '/' && decoded.startsWith(prefix.replace(/\/$/, '') + '/')))
    return allowed ? decoded : p.fallback
  } catch { return p.fallback }
}
