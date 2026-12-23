import { addInteger, validateIntegerAddArgument } from './integer-sum.js'
import { getSingleParam, processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {
 *   "version":1,"functionName":"integer_add","displayName":"整数加法","category":"transform",
 *   "description":"默认对安全整数求和并返回number；显式{representation:int64,addend:十进制字符串}模式返回精确有符号64位整数字符串。", "inputs":[{"key":"value","type":"number|string","required":true}],
 *   "params":[{"key":"addend","type":"number|object","required":true,"description":"安全整数，或{representation: int64, addend: 规范十进制字符串}；int64输入和输出均为字符串。"}],
 *   "outputs":[{"key":"value","type":"number|string"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"输入或结果不是安全整数。"}],
 *   "config":[],"runtime":[],"examples":[{"title":"计算下一个整数","input":"7","processor":{"processor":"integer_add","param":1},"output":8}]
 * }
 */
export const integerAddProcessor: ProcessorExecutor = ({ value, params, label }) => {
  const addend = getSingleParam('integer_add', params)
  try { validateIntegerAddArgument(addend) }
  catch (error) { processorConfigError('integer_add', (error as Error).message) }
  try { return addInteger(value, addend) }
  catch (error) { processorValidationError('integer_add', label, (error as Error).message) }
}
