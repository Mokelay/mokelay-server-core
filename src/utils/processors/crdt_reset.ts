import {crdtProcessor} from './crdt-engine.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"crdt_reset","category":"transform","displayName":"重新编码文档","description":"读取渲染文档 {schema_version:1,blocks}，编码独立 Yjs updateV1 状态，不继承旧逻辑时钟。","inputs":[{"key":"value","type":"object","required":true}],"params":[{"key":"options","type":"object","required":false,"description":"regenerate:true 重建块 UUID，mapping 为文件绑定映射数组 [{from,to}]。"}],"outputs":[{"key":"value","type":"object"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"协作数据无效或超出处理预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const crdtResetProcessor=crdtProcessor('crdt_reset')
