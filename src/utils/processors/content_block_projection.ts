import {contentBlockProjection} from './content-blocks.js'
import {processorConfigError,processorValidationError,type ProcessorExecutor} from './shared.js'
const name='content_block_projection'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"content_block_projection","displayName":"受限正文投影","category":"transform","description":"对已授权的 v1 正文按类型白名单输出展示块，屏蔽文件、成员和文档引用，列出正文图片引用。最多 10000 块、1000 个附件和 2 MiB。图片访问须由调用方另行鉴权。","inputs":[{"key":"value","type":"object","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"无需参数。"}],"outputs":[{"key":"value","type":"object","description":"document 为裁剪后的正文，image_ids 为去重图片绑定 ID。"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"正文结构或资源预算无效。"},{"code":"PROCESSOR_INVALID_CONFIG","description":"不接受参数。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const contentBlockProjectionProcessor:ProcessorExecutor=({value,params,label})=>{
 if(params.length)return processorConfigError(name,'不接受参数。')
 try{return contentBlockProjection(value,params)}
 catch{return processorValidationError(name,label,'正文结构或资源预算无效。')}
}
