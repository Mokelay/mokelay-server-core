import { getSingleParam, processorConfigError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {
 *   "version": 1,
 *   "functionName": "env_value",
 *   "displayName": "环境变量值",
 *   "category": "runtime",
 *   "description": "读取宿主 publicConfig 白名单中的非敏感配置；不再直接读取环境变量。",
 *   "inputs": [
 *     {
 *       "key": "value",
 *       "type": "unknown",
 *       "required": false,
 *       "description": "当前值会被忽略。"
 *     }
 *   ],
 *   "params": [
 *     {
 *       "key": "envKey",
 *       "type": "string",
 *       "required": true,
 *       "description": "唯一参数，宿主 publicConfig 中公开的 key。"
 *     }
 *   ],
 *   "outputs": [
 *     {
 *       "key": "value",
 *       "type": "string|undefined",
 *       "description": "返回 publicConfig[envKey.trim()]；未公开的 key 抛错。"
 *     }
 *   ],
 *   "errors": [
 *     {
 *       "code": "PROCESSOR_INVALID_CONFIG",
 *       "description": "param 必须是非空环境变量 key。"
 *     }
 *   ],
 *   "config": [
 *     {
 *       "key": "processor",
 *       "type": "string",
 *       "required": true,
 *       "value": "env_value",
 *       "description": "Processor 名称；可使用字符串简写或对象配置。"
 *     },
 *     {
 *       "key": "param",
 *       "type": "string",
 *       "required": true,
 *       "description": "环境变量 key。"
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
 *       "key": "usesPublicConfig",
 *       "type": "boolean",
 *       "value": true,
 *       "description": "仅访问宿主传入的白名单。"
 *     },
 *     {
 *       "key": "sideEffect",
 *       "type": "string",
 *       "value": "read-public-config",
 *       "description": "只读取宿主配置，不写入外部系统。"
 *     }
 *   ],
 *   "examples": [
 *     {
 *       "title": "读取 R2 前缀",
 *       "input": null,
 *       "processor": {
 *         "processor": "env_value",
 *         "param": "MOKELAY_APIS_R2_PREFIX"
 *       },
 *       "output": "mokelay/apis"
 *     }
 *   ]
 * }
 */
export const envValueProcessor: ProcessorExecutor = ({ params, context }) => {
  const envKey = getSingleParam('env_value', params)

  if (typeof envKey !== 'string' || !envKey.trim()) {
    processorConfigError('env_value', 'param 必须是非空环境变量 key。')
  }

  const config = context?.publicConfig
  if (!config || !Object.prototype.hasOwnProperty.call(config, envKey.trim())) {
    processorConfigError('env_value', '配置项未被宿主公开。')
  }
  return config[envKey.trim()]
}
