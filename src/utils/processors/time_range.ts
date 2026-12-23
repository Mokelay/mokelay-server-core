import { shiftTimeRange, validateTimeRangeOptions } from './time-range.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"time_range","category":"transform","displayName":"精确时间区间平移","description":"将区间平移到指定结束位置。date保留民用日跨度，time保留精确至纳秒的实际时长；不访问数据库、不修改候选输入。","inputs":[{"key":"value","type":"object","required":true,"description":"{kind:date|time,start:string|null,end:string}；开始不能晚于结束。"}],"params":[{"key":"param","type":"object","required":true,"description":"{operation:shift_end,end:新的日期或带时区时间点}，end可使用模板。"}],"outputs":[{"key":"value","type":"object","description":"{kind,start,end}，缺省起点保持null。"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"配置无效。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"区间格式、顺序或范围无效。"}],"config":[],"runtime":[],"examples":[]}
 */
export const timeRangeProcessor: ProcessorExecutor = ({ value, params, label }) => {
  if (params.length !== 1) processorConfigError('time_range', '需要一个显式配置参数。')
  try { validateTimeRangeOptions(params[0]) }
  catch (error) { processorConfigError('time_range', (error as Error).message) }
  try { return shiftTimeRange(value, params[0]) }
  catch (error) { processorValidationError('time_range', label, (error as Error).message) }
}
