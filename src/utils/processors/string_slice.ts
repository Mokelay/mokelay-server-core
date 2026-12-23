import { sliceText } from './text-slice.js'
import { processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"string_slice","displayName":"截取 Unicode 文本","category":"transform","description":"按 Unicode 码点截取文本，负索引从尾部计数，不拆开代理对；最多 65536 码点。","inputs":[{"key":"value","type":"string","required":true}],"params":[{"key":"start","type":"integer","required":true,"description":"起始码点索引，可为负数。"},{"key":"end","type":"integer","required":false,"description":"结束码点索引，不包含该位置；省略至末尾。"}],"outputs":[{"key":"value","type":"string"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"文本或整数索引无效或超限。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const stringSliceProcessor: ProcessorExecutor=({value,params,label})=>{
 try{if(params.length<1||params.length>2)throw new Error();return sliceText(value,params[0],params[1])}
 catch{return processorValidationError('string_slice',label,'文本截取参数无效或超过预算。')}
}
