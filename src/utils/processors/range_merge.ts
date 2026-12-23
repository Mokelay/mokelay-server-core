import { mergeRanges, validateRangeMergeOptions } from './range-merge.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"range_merge","category":"transform","displayName":"精确闭区间合并","description":"对canonical正int64文本端点{start,end}排序并合并重叠或相邻闭区间，不展开逐序号、不填空洞。可从已证明连续前缀推进水位；覆盖位置数不等于业务消息数。","inputs":[{"key":"value","type":"Array<{start:string,end:string}>","required":true}],"params":[{"key":"options","type":"object","required":false,"description":"可选{maxRanges,prefix:{start,through}}；默认1000、硬限10000且受宿主数量预算。maxRanges必须静态，prefix事实可模板；through可为0且不能小于start减一。"}],"outputs":[{"key":"value","type":"{ranges:ExactRange[],coveredCount:string,continuousThrough:string|null}"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"配置无效或超过宿主预算。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"范围非canonical、超int64、倒置或超过预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const rangeMergeProcessor: ProcessorExecutor = ({ value, params, label, limits }) => {
  if (params.length > 1) return processorConfigError('range_merge', '最多一个配置参数。')
  try { validateRangeMergeOptions(params[0], false, limits?.maxItems) } catch (error) { return processorConfigError('range_merge', (error as Error).message) }
  try { return mergeRanges(value, params[0], limits?.maxItems) } catch (error) { return processorValidationError('range_merge', label, (error as Error).message) }
}
