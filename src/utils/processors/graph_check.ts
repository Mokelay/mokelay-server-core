import { checkDirectedGraph } from './graph-check.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"graph_check","displayName":"有向图校验","category":"transform","description":"读取{nodes?:string[],edges:{from:string,to:string}[]}，计算无环性、稳定拓扑序及最长路径边数；发现环时返回空序列与null深度。最多1024节点、4096边及1MiB，拒绝重复边、显式节点列表之外的引用。提交前仍需在锁内复验。","inputs":[{"key":"value","type":"object","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"不接受参数；必须省略 param 或使用空参数数组。"}],"outputs":[{"key":"value","type":"object"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"图结构或资源预算不合法。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const graphCheckProcessor: ProcessorExecutor = ({ value, params, label }) => {
  if (params.length) processorConfigError('graph_check', '不接受参数。')
  try { return checkDirectedGraph(value) }
  catch (error) { return processorValidationError('graph_check', label, (error as Error).message) }
}
