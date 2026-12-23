import { processorValidationError, type ProcessorExecutor } from './shared.js'

import { evaluatePolicy } from './policy-evaluation.js'
export { evaluatePolicy } from './policy-evaluation.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"policy_evaluate","displayName":"合并分层策略","category":"transform","description":"对 DSL 已读取的候选事实按 priority 数组字典序选择最小层级，同层按显式 reducer 合并。无候选才使用 fallback；空交集保持为空。不会读取授权事实或代替业务授权。最多 512 个候选、64 个字段和 1 MiB 文本。",
 * "inputs":[{"key":"value","type":"object","required":true,"description":"{candidates:[{id,priority:number[],rules}],fallback:rules}；所有 rules 必须含 reducer 声明的完整字段。"}],"params":[{"key":"options","type":"object","required":true,"description":"{reducers:{field:min|max|all|any|intersection|union|{kind:rank,order:string[],direction?:min|max}}}；rank 默认取顺序中的较强项 max。"}],"outputs":[{"key":"value","type":"object","description":"{rules,matchedIds,priority}，不改变输入。"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"输入、归并规则或预算不符合契约。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const policyEvaluateProcessor: ProcessorExecutor = ({value,params,label}) => {
  try { if(params.length!==1)throw new Error();return evaluatePolicy(value,params[0]) }
  catch { return processorValidationError('policy_evaluate',label,'策略事实或归并规则无效，或超过计算预算。') }
}
