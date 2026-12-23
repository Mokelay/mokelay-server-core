import { checkFiniteNumber, checkJsonNumber, numberCheckMode } from './json-number.js'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {
 *   "version": 1,
 *   "functionName": "number_check",
 *   "displayName": "数字校验",
 *   "category": "validation",
 *   "description": "默认保留有限数字校验；显式 json-safe 模式限制 JSON 十进制格式、2000 字符及安全数值范围，拒绝转换后十进制值改变。返回原值，不执行转换。",
 *   "inputs": [
 *     {
 *       "key": "value",
 *       "type": "number|string",
 *       "required": true,
 *       "description": "待校验数字或数字字符串。"
 *     },
 *     {
 *       "key": "label",
 *       "type": "string",
 *       "required": false,
 *       "description": "校验失败时拼接到错误信息中的字段标签。"
 *     }
 *   ],
 *   "params": [
 *     {
 *       "key": "param",
 *       "type": "object",
 *       "required": false,
 *       "defaultValue": [],
 *       "description": "可选 {mode: 'json-safe' | 'legacy'}。未声明 mode 保持旧配置行为；json-safe 要求十进制文本与 Number 的最短十进制输出等值，绝对值不超过 MAX_SAFE_INTEGER。"
 *     }
 *   ],
 *   "outputs": [
 *     {
 *       "key": "value",
 *       "type": "number|string",
 *       "description": "校验通过时返回原值，不做类型转换。"
 *     }
 *   ],
 *   "errors": [
 *     {
 *       "code": "PROCESSOR_VALIDATION_FAILED",
 *       "description": "数字格式、大小预算或所选模式的精度检查失败。"
 *     }
 *   ],
 *   "config": [
 *     {
 *       "key": "processor",
 *       "type": "string",
 *       "required": true,
 *       "value": "number_check",
 *       "description": "Processor 名称；可使用字符串简写或对象配置。"
 *     }
 *   ],
 *   "runtime": [
 *     {
 *       "key": "async",
 *       "type": "boolean",
 *       "value": false,
 *       "description": "同步执行。"
 *     },
 *     {
 *       "key": "requiresDatasource",
 *       "type": "boolean",
 *       "value": false,
 *       "description": "不需要数据库连接。"
 *     },
 *     {
 *       "key": "sideEffect",
 *       "type": "string",
 *       "value": "none",
 *       "description": "不写入外部系统。"
 *     }
 *   ],
 *   "examples": [
 *     {
 *       "title": "基础用法",
 *       "input": "42",
 *       "processor": {
 *         "processor": "number_check"
 *       },
 *       "output": "42"
 *     }
 *   ]
 * }
 */
export const numberCheckProcessor: ProcessorExecutor = ({ value, params, label }) => {
  let mode: ReturnType<typeof numberCheckMode>
  try { mode = numberCheckMode(params) }
  catch (error) { return processorConfigError('number_check', (error as Error).message) }
  try { return mode === 'json-safe' ? checkJsonNumber(value) : checkFiniteNumber(value) }
  catch (error) { return processorValidationError('number_check', label, (error as Error).message) }
}
