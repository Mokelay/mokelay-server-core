import { normalizeDomain } from './domain-name.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"domain_normalize","category":"validation","displayName":"规范化域名","description":"IDNA转ASCII、小写及移除末尾根点；拒绝URL、IP、非法标签及超长值，不证明域名所有权。","inputs":[{"key":"value","type":"string","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"不接受参数；必须省略 param 或使用空参数数组。"}],"outputs":[{"key":"value","type":"string"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"域名无效。"}],"config":[],"runtime":[],"examples":[]}
 */
export const domainNormalizeProcessor: ProcessorExecutor = ({ value, params, label }) => {
  if (params.length) processorConfigError('domain_normalize', '不接受参数。')
  try { return normalizeDomain(value) }
  catch (error) { return processorValidationError('domain_normalize', label, (error as Error).message) }
}
