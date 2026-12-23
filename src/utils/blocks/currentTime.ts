import { z } from 'zod'
import type { BlockExecutor } from '../orchestration-schema.js'

export const currentTimeInputs = z.object({}).strict()

/**
 * @serverBlockDoc
 * {"version":1,"functionName":"currentTime","displayName":"读取当前时间","category":"utility","description":"在节点执行时读取宿主时钟；用于取得锁后的过期复验。不会复用请求开始时间。","inputs":[],"outputs":[{"key":"value","type":"string","description":"UTC RFC3339 时间。"}],"errors":[],"config":[],"runtime":[{"key":"requiresDatasource","value":false}],"examples":[]}
 */
export const executeCurrentTimeBlock: BlockExecutor = async () => ({ value: new Date().toISOString() })
