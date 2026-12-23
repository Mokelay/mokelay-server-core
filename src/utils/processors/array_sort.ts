import {collectionArguments} from './collection-budget.js'
import { sortArray } from './array-sort.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"array_sort","displayName":"集合稳定排序","category":"transform","description":"默认最多 1000 项、1MiB；显式maxItems受宿主与10000硬限约束；按 JSON Pointer 和显式类型稳定排序，整数文本和带时区时间保留精度（至纳秒），拒绝无效日历日期及缺失字段。","inputs":[{"key":"value","type":"array","required":true}],"params":[{"key":"keys","type":"object","required":true,"description":"对象含 keys 数组和可选静态maxItems，排序键最多 8 项：pointer/type/direction/nulls。"}],"outputs":[{"key":"value","type":"array"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"数据、排序规则或预算无效。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const arraySortProcessor:ProcessorExecutor=({value,params,label,limits})=>{
 let options:ReturnType<typeof collectionArguments>
 try{options=collectionArguments('array_sort',params,limits?.maxItems)}catch(error){return processorConfigError('array_sort',(error as Error).message)}
 try{return sortArray(value,options.argument,options.maxItems)}
 catch{return processorValidationError('array_sort',label,'集合排序数据或规则无效。')}
}
