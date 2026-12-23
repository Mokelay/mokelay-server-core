import type { BlockExecutor } from '../orchestration-schema.js'
import { mokelayError } from '../mokelay-error.js'
import { objectOperationInputs, runObjectOperation } from './objectOperation.js'
export { objectOperationInputs as deleteObjectInputs } from './objectOperation.js'
/**
 * @serverBlockDoc
 * {"version":1,"functionName":"deleteObject","category":"integration","displayName":"删除受控对象","description":"仅删除宿主批准的对象或精确版本。不存在视为幂等成功；失败返回deleted=null及安全错误码，超时不宣称物理删除未发生。引用/保留锁/GC状态由事务DSL检查。禁止自动重试事务内执行。","inputs":[{"key":"providerRef","type":"string","required":true,"description":"宿主批准的引用，可包含请求授权证明；调试轨迹必须脱敏，不可记录或复用其他请求的值。"},{"key":"objectKey","type":"string","required":true},{"key":"versionKey","type":"string","required":false}],"outputs":[{"key":"deleted","type":"boolean|null"},{"key":"errorCode","type":"string|null"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"宿主未批准物理对象删除。"}],"config":[],"runtime":[{"key":"sideEffect","value":"external"},{"key":"requiresDatasource","value":false}],"examples":[]}
 */
export const executeDeleteObjectBlock: BlockExecutor = async ({ inputs, resolveObjectRemover, execution }) => {
  const p = objectOperationInputs.parse(inputs)
  if (!resolveObjectRemover) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主未批准物理对象删除。', 403)
  const target = await resolveObjectRemover(p.providerRef, p.objectKey, p.versionKey)
  const result = await runObjectOperation(target.timeoutMs, target.remove, execution)
  if (result.errorCode && result.errorCode !== 'OBJECT_NOT_FOUND') return { deleted: null, errorCode: result.errorCode }
  return { deleted: true, errorCode: null }
}
