import { timeAvailability } from './time-availability.js'
import { processorConfigError,processorValidationError,type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"time_availability","category":"transform","displayName":"时间窗口与空闲候选","description":"按 IANA 时区展开每周开放时段，裁剪合并半开区间并计算补集，或按网格筛选多方可用时段。输入限 8 MiB，默认 93 日，最多 200 方。","inputs":[{"key":"value","type":"object","required":true,"description":"operation 为 validate、window 或 slots；timezone、start_at、end_at、weekly、busy、blocked 或 required、optional、duration_minutes。"}],"params":[{"key":"param","type":"never","required":false,"description":"无需参数。"}],"outputs":[{"key":"value","type":"object"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"时间或工作区间参数无效。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const timeAvailabilityProcessor:ProcessorExecutor=({value,params,label,limits})=>{
 if(params.length)processorConfigError('time_availability','不接受参数。')
 try{return timeAvailability(value,limits?.maxItems)}
 catch(error){return processorValidationError('time_availability',label,(error as Error).message)}
}
