import { checkTimezone } from './timezone-name.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"timezone_check","category":"validation","displayName":"校验IANA时区","description":"校验当前运行环境识别的命名IANA时区；保留合法别名，拒绝固定偏移量与未知值。","inputs":[{"key":"value","type":"string","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"不接受参数；必须省略 param 或使用空参数数组。"}],"outputs":[{"key":"value","type":"string"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"时区无效。"}],"config":[],"runtime":[],"examples":[]}
 */
export const timezoneCheckProcessor: ProcessorExecutor = ({ value, params, label }) => {
  if (params.length) processorConfigError('timezone_check', '不接受参数。')
  try { return checkTimezone(value) }
  catch (error) { return processorValidationError('timezone_check', label, (error as Error).message) }
}
