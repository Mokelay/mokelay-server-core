import { mokelayError, moduleError, mokelayErrorCodes, type MokelayErrorCode } from '../mokelay-error.js'
import type { BlockExecutor } from '../orchestration-schema.js'

/**
 * @serverBlockDoc
 * {
 *   "version": 1, "functionName": "assert", "displayName": "断言条件", "category": "flow",
 *   "description": "检查一个布尔条件，失败时抛出配置的错误。",
 *   "inputs": [
 *     {"key":"condition","type":"boolean","required":true,"description":"由模板或 Processor 产生的布尔值。"},
 *     {"key":"code","type":"MokelayErrorCode","required":true,"description":"框架错误码或宿主为当前模块注册的错误码；必须为字面量。"},
 *     {"key":"message","type":"string","required":false,"description":"框架错误的信息；模块错误使用宿主批准的信息。"},
 *     {"key":"statusCode","type":"number","required":false,"description":"错误状态码，默认 400；模块错误使用注册状态码。"},
 *     {"key":"details","type":"object","required":false,"description":"结构化详情，需通过宿主注册的详情 Schema。"}
 *   ],
 *   "outputs": [], "errors": [{"code":"API_JSON_INVALID_SCHEMA","description":"断言配置无效。"}], "config": [],
 *   "runtime": [{"key":"requiresDatasource","value":false}],
 *   "examples": [{"title":"要求存在记录","block":{"uuid":"require_record","functionName":"assert","inputs":{"condition":{"template":"{{blocks.lookup.outputs.data}}","processors":["not_null"]},"code":"REQUEST_INVALID_BODY","message":"记录不存在。"},"nextBlock":null}}]
 * }
 */
export const executeAssertBlock: BlockExecutor = async ({ inputs, moduleErrors }) => {
  const { condition, code, message, statusCode = 400 } = inputs
  const definition = typeof code === 'string' && Object.hasOwn(moduleErrors ?? {}, code) ? moduleErrors![code] : undefined
  if (definition) {
    if (typeof condition !== 'boolean') throw mokelayError('API_JSON_INVALID_SCHEMA', 'assert 需要布尔条件。', 400)
    // Validate details even when the assertion succeeds.
    const error = moduleError(String(code), definition, inputs.details)
    if (!condition) throw error
    return {}
  }
  if (typeof condition !== 'boolean' || !mokelayErrorCodes.includes(code as MokelayErrorCode)
    || typeof message !== 'string' || !message.trim()
    || typeof statusCode !== 'number' || !Number.isInteger(statusCode) || statusCode < 400 || statusCode > 599) {
    throw mokelayError('API_JSON_INVALID_SCHEMA', 'assert 需要布尔条件、有效错误码、消息和错误状态码。', 400)
  }
  if (!condition) throw mokelayError(code as MokelayErrorCode, message, statusCode)
  return {}
}
