import { normalizeTime, validateDatetimeOptions } from './normalized-time.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"datetime_normalize","category":"transform","displayName":"规范化时间点","description":"将带时区 ISO 时间或运行时 UTC 时间规范化为 ISO UTC，可按 UTC 固定秒数对齐窗口，再增加整数秒或减去固定 UTC 天数或分钟数；{format:local_date|local_datetime,timeZone:IANA时区}输出当地民用日期或保留纳秒的当地时间，不按UTC日期截取。","inputs":[{"key":"value","type":"string","required":true}],"params":[{"key":"param","type":"number|object","required":false,"description":"可选安全整数偏移秒数，或 {offsetSeconds,floorSeconds,precision}；subtractDays 或 subtractMinutes 为非负安全整数或模板，与 offsetSeconds 三者互斥，每天固定86400秒，每分钟60秒，乘积和结果时间必须在范围内；precision 默认 millisecond，显式 microsecond/nanosecond 保留数据库或计算精度；floorSeconds 为 1–86400 的 UTC 固定窗口。当地日期或时间使用 {format:local_date|local_datetime,timeZone}，不能同时提供floorSeconds。"}],"outputs":[{"key":"value","type":"string"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"输入无效。"}],"config":[],"runtime":[],"examples":[]}
 */
export const datetimeNormalizeProcessor: ProcessorExecutor = ({ value, params, label }) => {
  if (params.length > 1) processorConfigError('datetime_normalize', '最多接受一个参数。')
  try { validateDatetimeOptions(params[0]) }
  catch (error) { processorConfigError('datetime_normalize', (error as Error).message) }
  try { return normalizeTime(value, params[0]) }
  catch (error) { processorValidationError('datetime_normalize', label, (error as Error).message) }
}
