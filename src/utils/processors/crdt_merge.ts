import {crdtProcessor} from './crdt-engine.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"crdt_merge","category":"transform","displayName":"合并文档增量","description":"将 Base64 编码的 Yjs updateV1 增量 payload 合入 state_data 的独立候选，返回完整状态、向量、受限渲染投影及引用集合。","inputs":[{"key":"value","type":"object","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"无需参数。"}],"outputs":[{"key":"value","type":"object"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"协作数据无效或超出处理预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const crdtMergeProcessor=crdtProcessor('crdt_merge')
