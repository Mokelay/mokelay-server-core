import {crdtProcessor} from './crdt-engine.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"crdt_diff","category":"transform","displayName":"计算状态差异","description":"以 Base64 编码的 state_data 和客户端 state_vector 求 updateV1 差异和服务端向量。","inputs":[{"key":"value","type":"object","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"无需参数。"}],"outputs":[{"key":"value","type":"object"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"协作数据无效或超出处理预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const crdtDiffProcessor=crdtProcessor('crdt_diff')
