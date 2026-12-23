import { mokelayError } from '../mokelay-error.js'
import { joinStrings, ArrayJoinError } from './array-join.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"array_join","category":"transform","displayName":"拼接文本集合","description":"拼接普通密集文本数组，不做类型转换。最多1000项、每项默认4096码点（可静态配置1至10000）、分隔符64码点、输出1 MiB。空集合返回空字符串。","inputs":[{"key":"value","type":"string[]","required":true}],"params":[{"key":"options","type":"object","required":false,"description":"separator静态文本，默认逗号；maxItemCodepoints静态整数1至10000，省略时4096。"}],"outputs":[{"key":"value","type":"string"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"参数无效。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"输入类型无效。"},{"code":"RUNTIME_LIMIT_EXCEEDED","description":"输入或输出超过预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const arrayJoinProcessor: ProcessorExecutor = ({ value, params, label }) => {
  if (params.length > 1) processorConfigError('array_join', '参数数量无效。')
  try { return joinStrings(value, params[0]) }
  catch (error) {
    if (error instanceof ArrayJoinError && error.kind === 'config') processorConfigError('array_join', error.message)
    if (error instanceof ArrayJoinError && error.kind === 'limit') throw mokelayError('RUNTIME_LIMIT_EXCEEDED', error.message, 400)
    return processorValidationError('array_join', label, error instanceof ArrayJoinError ? error.message : '输入无效。')
  }
}
