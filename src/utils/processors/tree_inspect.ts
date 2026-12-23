import { inspectTree, prepareTreeInspection } from './tree-inspection.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"tree_inspect","category":"transform","displayName":"受限内容树检查","description":"在schema_check完成形状校验后，按静态节点类型规则计算跨节点事实：唯一ID、节点深度、UTF-8字节、Unicode文本码点、安全HTTP(S)URL及受限字段采集。无数据库、授权或链接抓取。","inputs":[{"key":"value","type":"JSON","required":true}],"params":[{"key":"options","type":"object","required":true,"description":"静态{idKey,typeKey,types:{类型:{textKeys?,urlKeys?,visible?}},collections?:{组:{types,fields,maxItems?}},maxNodes?,maxDepth?,maxBytes?,maxTextCodepoints?}；默认1000节点/8层/128KiB/10000码点，节点同时受宿主预算。"}],"outputs":[{"key":"value","type":"TreeInspection","description":"nodeCount/nodeDepth/jsonBytes/textCodepoints/hasVisibleContent/textParts/collections；数组顺序保留，普通对象键排序遍历。"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"规则或预算无效。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"内容树或跨节点事实不合法。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const treeInspectProcessor: ProcessorExecutor = ({ value, params, label, limits }) => {
  if (params.length !== 1) return processorConfigError('tree_inspect', '需要一个静态规则参数。')
  try { prepareTreeInspection(params[0], limits?.maxItems) } catch (error) { return processorConfigError('tree_inspect', (error as Error).message) }
  try { return inspectTree(value, params[0], limits?.maxItems) } catch (error) { return processorValidationError('tree_inspect', label, (error as Error).message) }
}
