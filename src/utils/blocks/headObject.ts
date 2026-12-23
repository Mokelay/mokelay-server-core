import type { BlockExecutor } from '../orchestration-schema.js'
import { mokelayError } from '../mokelay-error.js'
import { objectMetadataSchema, objectOperationInputs, runObjectOperation } from './objectOperation.js'
export { objectOperationInputs as headObjectInputs } from './objectOperation.js'
/**
 * @serverBlockDoc
 * {"version":1,"functionName":"headObject","category":"integration","displayName":"读取对象元数据","description":"宿主批准私有对象及版本后查询元数据。不存在返回found=false；超时或失败返回安全错误码，不读取字节、不证明内容摘要或业务权限。","inputs":[{"key":"providerRef","type":"string","required":true,"description":"宿主批准的引用，可包含请求授权证明；调试轨迹必须脱敏，不可记录或复用其他请求的值。"},{"key":"objectKey","type":"string","required":true},{"key":"versionKey","type":"string","required":false}],"outputs":[{"key":"found","type":"boolean|null"},{"key":"sizeBytes","type":"number|null"},{"key":"versionKey","type":"string|null"},{"key":"etag","type":"string|null"},{"key":"contentType","type":"string|null"},{"key":"errorCode","type":"string|null"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"宿主未批准对象元数据读取。"}],"config":[],"runtime":[{"key":"sideEffect","value":"external"},{"key":"requiresDatasource","value":false}],"examples":[]}
 */
export const executeHeadObjectBlock: BlockExecutor = async ({ inputs, resolveObjectMetadata, execution }) => {
  const p = objectOperationInputs.parse(inputs)
  if (!resolveObjectMetadata) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主未批准对象元数据读取。', 403)
  const target = await resolveObjectMetadata(p.providerRef, p.objectKey, p.versionKey)
  const result = await runObjectOperation(target.timeoutMs, target.head, execution)
  const empty = { found: null, sizeBytes: null, versionKey: null, etag: null, contentType: null }
  if (result.errorCode) return { ...empty, ...(result.errorCode === 'OBJECT_NOT_FOUND' ? { found: false, errorCode: null } : { errorCode: result.errorCode }) }
  const metadata = objectMetadataSchema.safeParse(result.value)
  if (!metadata.success) return { ...empty, errorCode: 'OBJECT_INVALID_RESPONSE' }
  if (p.versionKey !== undefined && metadata.data.versionKey !== p.versionKey) return { ...empty, errorCode: 'OBJECT_VERSION_MISMATCH' }
  return { found: true, ...metadata.data, errorCode: null }
}
