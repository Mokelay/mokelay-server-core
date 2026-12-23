import {collectionArguments} from './collection-budget.js'
import { uniqueScalars, uniqueByPointers } from './array-unique.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"array_unique","category":"transform","displayName":"稳定集合去重","description":"稳定保留JSON标量首次出现的顺序，不做类型转换；默认最多1000项、1MiB；显式maxItems受宿主与10000硬限约束，默认仅接受标量；显式keyPointers按1至8个静态JSON Pointer的复合标量键去重，类型敏感、保留首项完整对象，不修改输入；禁止缺失、访问器及原型路径。","inputs":[{"key":"value","type":"array","required":true}],"params":[{"key":"param","type":"object","required":false,"description":"可省略，或{maxItems:5000,keyPointers:['/tenant_id','/member_id']}；maxItems为静态正整数且不超过宿主预算；keyPointers可省略以沿用标量语义。"}],"outputs":[{"key":"value","type":"array"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"不是预算内的标量数组。"}],"config":[],"runtime":[],"examples":[]}
 */
export const arrayUniqueProcessor: ProcessorExecutor = ({ value, params, label, limits }) => {
  let options: ReturnType<typeof collectionArguments>
  try { options = collectionArguments('array_unique', params, limits?.maxItems) }
  catch (error) { return processorConfigError('array_unique', (error as Error).message) }
  try { return options.argument === undefined ? uniqueScalars(value, options.maxItems) : uniqueByPointers(value, options.argument, options.maxItems) }
  catch (error) { return processorValidationError('array_unique', label, (error as Error).message) }
}
