import { arrayHistogram } from './array-histogram.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"array_histogram","category":"transform","displayName":"分组计数与占比","description":"按 JSON 值分组，保持首次出现顺序，返回 value、count、ratio。空数组返回空数组。最多 1000 项和 1 MiB。","inputs":[{"key":"value","type":"array","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"无需参数。"}],"outputs":[{"key":"value","type":"array"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"输入不是预算内的 JSON 数组。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const arrayHistogramProcessor: ProcessorExecutor = ({value,params,label,limits}) => {
  if (params.length) processorConfigError('array_histogram','不接受参数。')
  try {return arrayHistogram(value,limits?.maxItems)}
  catch (error) {return processorValidationError('array_histogram',label,(error as Error).message)}
}
