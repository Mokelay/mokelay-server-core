import { arrayWindow } from './array-window.js'
import { processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"array_slice","displayName":"有界集合分批","category":"transform","description":"从非负索引选择指定数量，不修改原集合。输入最多10000项、8 MiB和200000个JSON节点，输出最多1000项。","inputs":[{"key":"value","type":"array","required":true}],"params":[{"key":"start","type":"integer","required":true,"description":"从0开始的非负安全整数，支持模板。"},{"key":"count","type":"integer","required":true,"description":"1至1000的静态整数；不足时返回剩余项。"}],"outputs":[{"key":"value","type":"array"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"输入、索引或预算无效。"},{"code":"PROCESSOR_INVALID_CONFIG","description":"缺少参数或数量不是有效静态整数。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const arraySliceProcessor: ProcessorExecutor = ({ value, params, label }) => {
  try { return arrayWindow(value, params) }
  catch { return processorValidationError('array_slice', label, '集合分批输入、索引或预算无效。') }
}
