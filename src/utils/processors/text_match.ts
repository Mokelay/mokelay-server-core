import { mokelayError } from '../mokelay-error.js'
import { matchText, TextMatchError } from './text-match.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"text_match","category":"transform","displayName":"字面文本匹配","description":"字面匹配文本，支持精确/前缀/子串、NFC/NFKC、大小写及无调全拼/姓氏全拼。输入4096字符（拼音512），查询256字符；仅query可用模板。空查询按字面语义匹配。","inputs":[{"key":"value","type":"string","required":true}],"params":[{"key":"options","type":"object","required":true,"description":"query必填；mode exact|prefix|contains（默认contains）；caseSensitive默认false；normalization默认NFC；phonetic none|pinyin|pinyin_surname（默认none）。拼音不含首字母缩写，ü等同v，忽略空白。"}],"outputs":[{"key":"value","type":"boolean"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"参数无效。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"输入类型无效。"},{"code":"RUNTIME_LIMIT_EXCEEDED","description":"输入或输出超过预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const textMatchProcessor: ProcessorExecutor = ({ value, params, label }) => {
  if (params.length !== 1) processorConfigError('text_match', '参数数量无效。')
  try { return matchText(value, params[0]) }
  catch (error) {
    if (error instanceof TextMatchError && error.kind === 'config') processorConfigError('text_match', error.message)
    if (error instanceof TextMatchError && error.kind === 'limit') throw mokelayError('RUNTIME_LIMIT_EXCEEDED', error.message, 400)
    return processorValidationError('text_match', label, error instanceof TextMatchError ? error.message : '输入无效。')
  }
}
