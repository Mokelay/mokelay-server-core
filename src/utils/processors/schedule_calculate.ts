import { calculateSchedule } from './schedule-engine.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"schedule_calculate","category":"transform","displayName":"日历排期计算","description":"按有向无环图计算自由调整、固定间距或避免重叠的候选排期和全部关键路径节点。最多1000个节点、4000条边、1MiB及100项变化。","inputs":[{"key":"value","type":"object","required":true,"description":"{nodes:[{id,version,schedule}],edges:[{from,to,lag_days}],target,schedule,mode}。mode 取 free、fixed、avoid_overlap。"}],"params":[{"key":"param","type":"never","required":false,"description":"无需参数。"}],"outputs":[{"key":"value","type":"object","description":"{status,changes,critical}。status 取 ok、cycle、conflict。"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"日期、时区、图或预算不合法。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const scheduleCalculateProcessor: ProcessorExecutor = ({value,params,label}) => {
  if(params.length)processorConfigError('schedule_calculate','不接受参数。')
  try{return calculateSchedule(value)}
  catch{return processorValidationError('schedule_calculate',label,'排期输入无效或超出计算预算。')}
}
