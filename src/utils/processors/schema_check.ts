import { checkJsonContract } from '../json-contract.js'
import { getSingleParam, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"schema_check","displayName":"结构化契约校验","category":"validation",
 * "description":"使用 JSON Schema 校验嵌套对象、数组及联合类型；保留缺失、null、false、0，不强制转换或删除字段。",
 * "inputs":[{"key":"value","type":"unknown","required":true}],
 * "params":[{"key":"schema","type":"object","required":true,"description":"完整 JSON Schema，只允许本地引用；不接受网络引用。"}],
 * "outputs":[{"key":"value","type":"unknown"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"字段不符合契约。"},{"code":"PROCESSOR_INVALID_CONFIG","description":"Schema 无效。"}],"config":[],"runtime":[],"examples":[]}
 */
export const schemaCheckProcessor: ProcessorExecutor = ({ value, params, label }) => checkJsonContract(value, getSingleParam('schema_check', params), label)
