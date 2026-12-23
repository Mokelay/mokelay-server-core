import { appendUrlQuery } from './url-query.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"url_query","displayName":"构造 HTTPS 查询地址","category":"transform","description":"向宿主已批准的 HTTPS 地址编码追加查询参数；拒绝用户信息、片段、重复键和有损 Unicode，不执行网络访问。","inputs":[{"key":"value","type":"string","required":true}],"params":[{"key":"query","type":"object","required":true,"description":"对象含 query 字符串映射；最多 32 项，不覆盖已有参数，输出最多 8KiB。"}],"outputs":[{"key":"value","type":"string"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"地址、查询值或资源预算无效。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const urlQueryProcessor: ProcessorExecutor = ({ value, params, label }) => {
  const options = params[0]
  if (params.length !== 1 || !options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).length !== 1 || !Object.prototype.hasOwnProperty.call(options, 'query')) return processorConfigError('url_query', '需要唯一 query 字符串映射配置。')
  try { return appendUrlQuery(value, (options as {query:unknown}).query) }
  catch { return processorValidationError('url_query', label, 'HTTPS 地址、查询参数或预算无效。') }
}
