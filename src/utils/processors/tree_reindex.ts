import { reindexTree, prepareTreeInspection } from './tree-inspection.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"tree_reindex","category":"transform","displayName":"内容树副本节点重编号","description":"在独立副本上按集合序号和稳定遍历次序重建节点 ID。仅修改配置的节点 ID 字段。外部引用字段保留原值，合并后仍需重新校验。","inputs":[{"key":"value","type":"{tree:JSON,index:integer}","required":true}],"params":[{"key":"options","type":"object","required":true,"description":"静态{idKey,typeKey,types:{类型:{textKeys?,urlKeys?,visible?}},collections?:{组:{types,fields,maxItems?}},maxNodes?,maxDepth?,maxBytes?,maxTextCodepoints?}；默认1000节点/8层/128KiB/10000码点，节点同时受宿主预算。"}],"outputs":[{"key":"value","type":"JSON","description":"校验通过且节点 ID 已独立编号的副本。"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"规则或预算无效。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"内容树或跨节点事实不合法。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const treeReindexProcessor: ProcessorExecutor = ({ value, params, label, limits }) => {
  if (params.length !== 1) return processorConfigError('tree_reindex', '需要一个静态规则参数。')
  try { prepareTreeInspection(params[0], limits?.maxItems) } catch (error) { return processorConfigError('tree_reindex', (error as Error).message) }
  try { return reindexTree(value, params[0], limits?.maxItems) } catch (error) { return processorValidationError('tree_reindex', label, (error as Error).message) }
}
