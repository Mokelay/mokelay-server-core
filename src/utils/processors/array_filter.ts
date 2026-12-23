import {collectionArguments} from './collection-budget.js'
import { checkJsonContract, compileJsonContract } from '../json-contract.js'
import { processorConfigError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"array_filter","category":"transform","displayName":"按契约筛选集合","description":"保留满足 JSON Schema 的元素；不修改元素，不查询授权事实。默认1000项，显式预算受宿主与10000硬限约束，JSON仍限2MiB。","inputs":[{"key":"value","type":"unknown[]","required":true}],"params":[{"key":"schema","type":"object","required":true,"description":"纯筛选条件的 JSON Schema；可使用param:[Schema,{maxItems:5000}]增加显式预算。"}],"outputs":[{"key":"value","type":"unknown[]"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"筛选契约无效。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const arrayFilterProcessor: ProcessorExecutor = ({ value, params, label, limits }) => {
  let options: ReturnType<typeof collectionArguments>
  try { options = collectionArguments('array_filter', params, limits?.maxItems) }
  catch (error) { return processorConfigError('array_filter', (error as Error).message) }
  checkJsonContract(value, { type: 'array', maxItems: options.maxItems }, label)
  const predicate = compileJsonContract(options.argument)
  return (value as unknown[]).filter(item => predicate(item))
}
