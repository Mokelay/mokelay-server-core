import { mokelayError } from '../mokelay-error.js'
import { mergeJsonObjects, ObjectCompositionError, validateObjectMergeArguments } from './object-composition.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"object_merge","category":"transform","displayName":"组合对象字段","description":"将对象集合的互不重名顶层字段组成新对象；重复字段拒绝，嵌套值深复制。保留 null、false、0 和空字符串；空集合返回 {}。不接受参数。最多100个对象、1000个结果字段、32层、50000个JSON节点和2 MiB输入；拒绝原型键、访问器、循环和非JSON值。","inputs":[{"key":"value","type":"object[]","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"不接受参数；提供参数时返回 PROCESSOR_INVALID_CONFIG。"}],"outputs":[{"key":"value","type":"object"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"不接受参数。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"输入、重复字段或JSON类型无效。"},{"code":"RUNTIME_LIMIT_EXCEEDED","description":"对象组合超过资源预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[{"title":"组合可选响应字段","input":[{"id":"item-1"},{},{"enabled":false,"count":0}],"processor":"object_merge","output":{"id":"item-1","enabled":false,"count":0}}]}
 */
export const objectMergeProcessor: ProcessorExecutor = ({ value, params, label }) => {
  try { validateObjectMergeArguments(params); return mergeJsonObjects(value) }
  catch (error) {
    if (error instanceof ObjectCompositionError && error.kind === 'config') processorConfigError('object_merge', error.message)
    if (error instanceof ObjectCompositionError && error.kind === 'limit') throw mokelayError('RUNTIME_LIMIT_EXCEEDED', error.message, 400)
    return processorValidationError('object_merge', label, error instanceof ObjectCompositionError ? error.message : '对象组合无效。')
  }
}
