import {collectionArguments} from './collection-budget.js'
import { checkJsonContract } from '../json-contract.js'
import { mokelayError } from '../mokelay-error.js'
import { ArrayProjectionError, projectArray } from './array-projection.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"array_map","category":"transform","displayName":"集合字段投影","description":"按 JSON Pointer 投影每项，或用 fields 将多个指针及标量常量组成对象。保留 null、false、0；缺失字段拒绝执行。默认最多1000项、64个输出字段；显式maxItems受宿主与10000硬限约束，输入和输出各限2 MiB。不会读取数据库或执行表达式。","inputs":[{"key":"value","type":"unknown[]","required":true}],"params":[{"key":"projection","type":"string|object","required":true,"description":"字符串为JSON Pointer，空串表示元素本身；或 {fields:{target_id:{pointer:'/public_id'},include_descendants:{constant:false}}}。显式预算使用{projection:原投影,maxItems:5000}。每个字段恰有pointer或constant；常量仅允许JSON标量。"}],"outputs":[{"key":"value","type":"unknown[]"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"投影配置无效。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"集合或路径无效。"},{"code":"RUNTIME_LIMIT_EXCEEDED","description":"投影输入或输出超过预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const arrayMapProcessor: ProcessorExecutor = ({ value, params, label, limits }) => {
  let options: ReturnType<typeof collectionArguments>
  try { options = collectionArguments('array_map', params, limits?.maxItems) }
  catch (error) { return processorConfigError('array_map', (error as Error).message) }
  checkJsonContract(value, { type: 'array', maxItems: options.maxItems }, label)
  try { return projectArray(value, options.argument, options.maxItems) }
  catch (error) {
    if (error instanceof ArrayProjectionError && error.kind === 'config') processorConfigError('array_map', error.message)
    if (error instanceof ArrayProjectionError && error.kind === 'limit') throw mokelayError('RUNTIME_LIMIT_EXCEEDED', error.message, 400)
    return processorValidationError('array_map', label, error instanceof ArrayProjectionError ? error.message : '投影值无效。')
  }
}
