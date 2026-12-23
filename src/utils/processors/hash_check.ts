import { verifyPassword } from '../password.js'
import { processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {
 *   "version": 1,
 *   "functionName": "hash_check",
 *   "displayName": "校验密码 Hash",
 *   "category": "security",
 *   "description": "验证已存储的 scrypt 或 Argon2id PHC；成本和长度先验检查。默认成功返回原 hash、不匹配抛出；第二参数 test 返回布尔值。密码按原字节验证。",
 *   "inputs": [
 *     {
 *       "key": "value",
 *       "type": "string",
 *       "required": true,
 *       "description": "已存储的密码 hash 字符串。"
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
 *       "key": "plainPassword",
 *       "type": "string",
 *       "required": true,
 *       "description": "唯一参数，用户提交的明文密码。"
 *     },
 *     {
 *       "key": "mode",
 *       "type": "string",
 *       "required": false,
 *       "description": "可选 test，返回匹配布尔值，便于 DSL 持久记录失败次数。"
 *     }
 *   ],
 *   "outputs": [
 *     {
 *       "key": "value",
 *       "type": "string|boolean",
 *       "description": "默认成功返回原 hash；test 模式返回匹配布尔值。"
 *     }
 *   ],
 *   "errors": [
 *     {
 *       "code": "PROCESSOR_VALIDATION_FAILED",
 *       "description": "hash 或明文密码不是字符串，或 hash 校验不通过时抛出。"
 *     }
 *   ],
 *   "config": [
 *     {
 *       "key": "processor",
 *       "type": "string",
 *       "required": true,
 *       "value": "hash_check",
 *       "description": "Processor 名称；可使用字符串简写或对象配置。"
 *     },
 *     {
 *       "key": "param",
 *       "type": "string",
 *       "required": true,
 *       "description": "明文密码。"
 *     }
 *   ],
 *   "runtime": [
 *     {
 *       "key": "async",
 *       "type": "boolean",
 *       "value": true,
 *       "description": "异步执行。"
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
 *       "title": "登录时校验密码",
 *       "input": "<password-hash>",
 *       "processor": {
 *         "processor": "hash_check",
 *         "param": "plain-password"
 *       },
 *       "output": "<password-hash>"
 *     }
 *   ]
 * }
 */
export const hashCheckProcessor: ProcessorExecutor = async ({ value, params, label, execution }) => {
  const [plainPassword, mode] = params
  if(params.length<1 || params.length>2 || (mode!==undefined&&mode!=='test') || typeof value!=='string' || typeof plainPassword!=='string') processorValidationError('hash_check',label,'需要字符串 hash、明文密码和可选 test 模式。')
  const matches = await verifyPassword(value, plainPassword, execution)
  if(mode==='test')return matches
  if(!matches)processorValidationError('hash_check',label,'hash 校验不通过。')
  return value
}
