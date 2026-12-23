import {
  compileRegex,
  processorConfigError,
  processorValidationError,
  type ProcessorExecutor,
} from './shared.js'

/**
 * @serverProcessorDoc
 * {
 *   "version": 1,
 *   "functionName": "regex",
 *   "displayName": "正则校验",
 *   "category": "validation",
 *   "description": "默认校验字符串必须匹配正则；param 第二项 test 返回布尔匹配结果。",
 *   "inputs": [
 *     {
 *       "key": "value",
 *       "type": "string",
 *       "required": true,
 *       "description": "待校验字符串。"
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
 *       "key": "pattern",
 *       "type": "string",
 *       "required": true,
 *       "description": "首个参数，非空正则字符串，可写为 \"^[a-z]+$\" 或 \"/^[a-z]+$/i\"。"
 *     }
 *     , { "key": "mode", "type": "string", "required": false, "description": "可选 test；返回布尔匹配结果。" }
 *   ],
 *   "outputs": [
 *     {
 *       "key": "value",
 *       "type": "string | boolean",
 *       "description": "默认返回原值；test 模式返回 boolean。"
 *     }
 *   ],
 *   "errors": [
 *     {
 *       "code": "PROCESSOR_INVALID_CONFIG",
 *       "description": "param 不是非空正则字符串，或正则表达式无法编译时抛出。"
 *     },
 *     {
 *       "code": "PROCESSOR_VALIDATION_FAILED",
 *       "description": "value 不是字符串或不匹配正则时抛出。"
 *     }
 *   ],
 *   "config": [
 *     {
 *       "key": "processor",
 *       "type": "string",
 *       "required": true,
 *       "value": "regex",
 *       "description": "Processor 名称；可使用字符串简写或对象配置。"
 *     },
 *     {
 *       "key": "param",
 *       "type": "string",
 *       "required": true,
 *       "description": "正则字符串。"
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
 *       "title": "校验标识符",
 *       "input": "app_123",
 *       "processor": {
 *         "processor": "regex",
 *         "param": "^[A-Za-z0-9_]+$"
 *       },
 *       "output": "app_123"
 *     }
 *   ]
 * }
 */
export const regexProcessor: ProcessorExecutor = ({ value, params, label }) => {
  if (params.length < 1 || params.length > 2 || (params.length === 2 && params[1] !== 'test')) processorConfigError('regex', '第二个参数仅支持 test。')
  const regex = compileRegex('regex', params[0])
  if (params[1] === 'test') return typeof value === 'string' && regex.test(value)

  if (typeof value !== 'string' || !regex.test(value)) {
    processorValidationError('regex', label, `不符合正则 ${regex.toString()}。`)
  }

  return value
}
