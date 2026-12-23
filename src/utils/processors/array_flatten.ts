import { flattenArray } from './array-flatten.js'
import {collectionArguments} from './collection-budget.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"array_flatten","displayName":"展开一层集合","category":"transform","description":"展开一层嵌套数组；输入输出默认最多1000项，显式maxItems受宿主与10000硬限约束；1MiB/100000节点/64层，不截断，保留标量和空值。","inputs":[{"key":"value","type":"array","required":true}],"params":[{"key":"param","type":"object","required":false,"description":"可省略或{maxItems:5000}，固定只展开一层，输入输出各受同一数量预算限制。"}],"outputs":[{"key":"value","type":"array"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"集合或预算无效。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const arrayFlattenProcessor:ProcessorExecutor=({value,params,label,limits})=>{
 let options:ReturnType<typeof collectionArguments>
 try{options=collectionArguments('array_flatten',params,limits?.maxItems)}catch(error){return processorConfigError('array_flatten',(error as Error).message)}
 try{return flattenArray(value,options.maxItems)}catch{return processorValidationError('array_flatten',label,'集合无效或展开后超过预算。')}
}
