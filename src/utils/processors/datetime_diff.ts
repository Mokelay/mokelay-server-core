import { datetimeDifference, datetimeDifferenceOptions } from './datetime-diff.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"datetime_diff","displayName":"计算时间差","category":"transform","description":"保留至纳秒精度后计算输入时间减 from，向下取整。milliseconds 为整毫秒，默认 seconds，days 为固定 UTC 86400 秒天数，非本地日历天；支持显式时区及运行时 UTC 时间。","inputs":[{"key":"value","type":"string|Date","required":true}],"params":[{"key":"from","type":"object","required":true,"description":"对象含 from 起始时间，可使用模板；可选 unit: milliseconds|seconds|days，默认 seconds。"}],"outputs":[{"key":"value","type":"integer"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"时间点无效或超出整数预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const datetimeDiffProcessor: ProcessorExecutor = ({value,params,label}) => {
  let options: ReturnType<typeof datetimeDifferenceOptions>
  try { if(params.length!==1)throw new Error();options=datetimeDifferenceOptions(params[0]) }
  catch { return processorConfigError('datetime_diff','需要 from 起始时间，可选 unit 为 milliseconds、seconds 或 days。') }
  try{return datetimeDifference(value,options.from,options.unit)}catch{return processorValidationError('datetime_diff',label,'时间点无效或超出预算。')}
}
