import { canonicalJson } from './canonical_json.js'
import { processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"json_parse","displayName":"解析 JSON 文本","category":"transform","description":"解析有界 JSON 文本；不求值代码，不修改类型，解析后仍须按业务契约校验。","inputs":[{"key":"value","type":"string","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"无需参数。"}],"outputs":[{"key":"value","type":"unknown"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"JSON 无效或超出资源预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const jsonParseProcessor: ProcessorExecutor = ({ value, label }) => {
  try {
    if (typeof value !== 'string' || Buffer.byteLength(value) > 2 * 1024 * 1024) throw new Error()
    const parsed: unknown = JSON.parse(value)
    canonicalJson(parsed)
    return parsed
  } catch { return processorValidationError('json_parse', label, '需要预算内的 JSON 文本。') }
}
