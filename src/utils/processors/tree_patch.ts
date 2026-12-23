import { patchTree, prepareTreePatch } from './tree-inspection.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"tree_patch","category":"transform","displayName":"受控内容树字段映射","description":"在隔离副本上按nodeId+field+精确before值写入after标量，仅允许静态类型/字段白名单；不改ID、类型、布局或客户端原对象。全部修改后重验跨节点约束，失败丢弃候选。之后仍需schema_check校验完整输出形状。","inputs":[{"key":"value","type":"{tree:JSON,patches:Array<{nodeId:string,field:string,before:scalar,after:scalar}>}","required":true}],"params":[{"key":"options","type":"object","required":true,"description":"静态{inspection:tree_inspect规则,fields:{类型:[字段]},maxPatches?}。重复目标、不存在目标、前值不符及非白名单字段拒绝。不证明映射是否获得业务授权。"}],"outputs":[{"key":"value","type":"JSON"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"白名单或预算无效。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"映射冲突或候选树不合法。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const treePatchProcessor: ProcessorExecutor = ({ value, params, label, limits }) => {
  if (params.length !== 1) return processorConfigError('tree_patch', '需要一个静态规则参数。')
  try { prepareTreePatch(params[0], limits?.maxItems) } catch (error) { return processorConfigError('tree_patch', (error as Error).message) }
  try { return patchTree(value, params[0], limits?.maxItems) } catch (error) { return processorValidationError('tree_patch', label, (error as Error).message) }
}
