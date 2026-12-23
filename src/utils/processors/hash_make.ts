import { hashPassword, passwordHashOptions } from '../password.js'
import { processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {
 *   "version": 1,
 *   "functionName": "hash_make",
 *   "displayName": "生成密码 Hash",
 *   "category": "security",
 *   "description": "生成随机盐 PHC 密码哈希；无参数保持 scrypt 兼容。显式 profile 支持 Argon2id（默认 64MiB、3 次、1 lane）及受限 scrypt 成本。进程串行计算，排队最多64项。",
 *   "inputs": [
 *     {
 *       "key": "value",
 *       "type": "string",
 *       "required": true,
 *       "description": "明文密码字符串。"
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
 *       "key": "profile",
 *       "type": "object",
 *       "required": false,
 *       "description": "algorithm:argon2id 可配 memoryKiB 19456–65536、iterations 2–6、parallelism 1–4；algorithm:scrypt 可配 cost 16384–131072（二次幂）、blockSize 8、parallelism 1–4。"
 *     }
 *   ],
 *   "outputs": [
 *     {
 *       "key": "value",
 *       "type": "string",
 *       "description": "返回密码 hash 字符串。"
 *     }
 *   ],
 *   "errors": [
 *     {
 *       "code": "PROCESSOR_VALIDATION_FAILED",
 *       "description": "value 不是字符串时抛出。"
 *     }
 *   ],
 *   "config": [
 *     {
 *       "key": "processor",
 *       "type": "string",
 *       "required": true,
 *       "value": "hash_make",
 *       "description": "Processor 名称；可使用字符串简写或对象配置。"
 *     },
 *     {
 *       "key": "param",
 *       "type": "object",
 *       "required": false,
 *       "description": "算法和有界成本 profile；旧配置省略参数时保持 scrypt。"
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
 *       "title": "注册时生成密码 hash",
 *       "input": "plain-password",
 *       "processor": {
 *         "processor": "hash_make"
 *       },
 *       "output": "<password-hash>"
 *     }
 *   ]
 * }
 */
export const hashMakeProcessor: ProcessorExecutor = async ({ value, params, label, execution, schemaVersion }) => {
  if (typeof value !== 'string') processorValidationError('hash_make', label, '必须是字符串。')
  let options
  try {
    if(params.length===0)options=passwordHashOptions()
    else if(params.length===1 && params[0] && typeof params[0]==='object' && !Array.isArray(params[0]))options=passwordHashOptions(params[0])
    else if(schemaVersion!==2)options=passwordHashOptions() // historical unused params
    else throw new Error()
  } catch { return processorValidationError('hash_make',label,'密码算法或成本配置无效。') }
  return await hashPassword(value, options, execution)
}
