import {processorConfigError,processorValidationError,type ProcessorExecutor} from './shared.js'
import {contentTextProjection, ContentTextOptionsError} from './content-text.js'
const NAME='content_text_projection'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"content_text_projection","displayName":"内容纯文本投影","category":"transform","description":"从 v1 blocks 的 text 和 cells 提取纯文本，或将纯文本裁剪成包含查询词的摘要。仅处理已授权内容，按 NFC 规范化和 Unicode 码点计数。","inputs":[{"key":"value","type":"unknown","required":true}],"params":[{"key":"options","type":"object","required":false,"description":"可选 maxCodepoints 为 1–260000 的整数；query 为最多 200 码点的字面量查询词。"}],"outputs":[{"key":"value","type":"string"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"输入结构或预算无效。"},{"code":"PROCESSOR_INVALID_CONFIG","description":"选项无效。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const contentTextProjectionProcessor:ProcessorExecutor=({value,params,label})=>{
 try{return contentTextProjection(value,params)}
 catch(error){
   if(error instanceof ContentTextOptionsError)return processorConfigError(NAME,error.message)
   return processorValidationError(NAME,label,(error as Error).message)
 }
}
