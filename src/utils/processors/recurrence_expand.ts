import { expandRecurrence, validateRecurrenceOptions } from './recurrence-engine.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"recurrence_expand","category":"transform","displayName":"有界循环展开","description":"按原始当地锚点展开日/周/月/年循环；IANA时区、DST兼容消歧、跳过无效日期或月末夹取。输出实例、绑定游标和明确完成状态，不进行数据库或任务操作。","inputs":[{"key":"value","type":"object","required":true,"description":"{anchor,timeZone,frequency,interval,weekdays?,monthDay?,nthWeekday?,yearMonth?,until?,count?,durationSeconds?,spanDays?}"}],"params":[{"key":"param","type":"object","required":true,"description":"{invalidDay:skip|constrain,from?,to?,cursor?,limit?:1..1000,maxPeriods?:1..2000}。无时长按开始点筛选，有时长按重叠筛选（end>from且start<to）；日期锚点使用日期窗口，时间锚点使用UTC时间点。游标仅供可信DSL续算。"}],"outputs":[{"key":"value","type":"object","description":"{items:[{ordinal,date,local,instant}],nextCursor,exhausted,scannedPeriods}；预算耗尽不能当成系列结束。"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"配置无效。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"规则、日期或游标无效。"}],"config":[],"runtime":[],"examples":[]}
 */
export const recurrenceExpandProcessor: ProcessorExecutor = ({ value, params, label }) => {
  if (params.length !== 1) processorConfigError('recurrence_expand', '需要一个显式配置参数。')
  try { validateRecurrenceOptions(params[0]) }
  catch (error) { processorConfigError('recurrence_expand', (error as Error).message) }
  try { return expandRecurrence(value, params[0]) }
  catch (error) { processorValidationError('recurrence_expand', label, (error as Error).message) }
}
