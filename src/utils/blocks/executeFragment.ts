import { type BlockExecutor } from '../orchestration-schema.js'
import { mokelayError } from '../mokelay-error.js'
import { isRecord } from './shared.js'

/**
 * @serverBlockDoc
 * {
 *   "version": 1,
 *   "functionName": "executeFragment",
 *   "displayName": "执行 Fragment",
 *   "category": "orchestration",
 *   "description": "在隔离的 params/blocks 上下文中执行已发布的 Fragment，并返回固定 result 输出。",
 *   "inputs": [
 *     { "key": "fragmentUuid", "type": "string", "required": true, "description": "目标 Fragment 的字面量 UUID，不支持模板。" },
 *     { "key": "params", "type": "Record<string, unknown>", "required": true, "description": "目标 Fragment 声明的参数。" },
 *     { "key": "routing", "type": "object", "required": false, "description": "v2 预认证、工作人员或双向 TLS 服务：宿主批准的只读路由 Fragment 与 params。只设置子调用的 RLS 分区，不创建或替换身份；调用后恢复父事务分区。" },
 *     { "key": "readScope", "type": "object", "required": false, "description": "v2 认证成员专用：宿主固定解析器和只读目标，在共享 RLS 事务内临时读取 subject.tenantId/memberId，identity 始终为原调用者；无写入、锁、凭据访问或嵌套切换，退出恢复连接范围。" },
 *     { "key": "writeScope", "type": "object", "required": false, "description": "v2 认证成员的受控对象写入：宿主固定只读证明解析器、目标闭包及读写表/函数。默认解析精确成员；仅宿主 partition=tenant 授权可解析调用者自身租户，DSL/请求不能选择分区类型。保留真实 identity，同连接设置并恢复范围；不能与 routing/readScope 混用或嵌套，无网络副作用。" }
 *   ],
 *   "outputs": [
 *     { "key": "result", "type": "Record<string, unknown>", "description": "Fragment response/responses 解析后的结果对象。" }
 *   ],
 *   "errors": [
 *     { "code": "FRAGMENT_TARGET_INVALID", "description": "目标不是 Fragment。" },
 *     { "code": "TRANSACTION_PARENT_FORBIDDEN", "description": "目标声明 transaction.mode=root，但调用者已有 DSL 事务。" },
 *     { "code": "FRAGMENT_PARAMETER_MISSING", "description": "缺少必填 Fragment 参数。" },
 *     { "code": "FRAGMENT_PARAMETER_UNDECLARED", "description": "传入了 Fragment 未声明的参数。" }
 *   ],
 *   "config": [],
 *   "runtime": [
 *     { "key": "requiresDatasource", "type": "boolean", "value": false, "description": "Fragment 默认共享父事务；transaction.mode=root 要求无父事务并独立开启，否则预校验与运行时拒绝。该模式不暂停或提交父事务。执行或响应解析失败时回滚。" }
 *   ],
 *   "examples": [
 *     { "title": "执行用户初始化 Fragment", "block": { "uuid": "provision_user", "functionName": "executeFragment", "inputs": { "fragmentUuid": "provision_new_user", "params": { "email": { "template": "{{request.body.email}}" } } }, "outputs": ["result"], "nextBlock": null } }
 *   ]
 * }
 */
export const executeFragmentBlock: BlockExecutor = async ({ inputs, invokeFragment }) => {
  const fragmentUuid = typeof inputs.fragmentUuid === 'string' ? inputs.fragmentUuid : ''

  if (!fragmentUuid) {
    throw mokelayError('FRAGMENT_TARGET_INVALID', 'fragmentUuid 必须是非空字面量 UUID。', 400)
  }

  if (!isRecord(inputs.params)) {
    throw mokelayError('FRAGMENT_TARGET_INVALID', 'Fragment params 必须是对象。', 400)
  }

  return {
    result: await invokeFragment({
      fragmentUuid,
      params: inputs.params,
      routing: inputs.routing as { fragmentUuid: string, params: Record<string, unknown> } | undefined,
      readScope: inputs.readScope as { fragmentUuid: string, params: Record<string, unknown> } | undefined,
      writeScope: inputs.writeScope as { fragmentUuid: string, params: Record<string, unknown> } | undefined,
    }),
  }
}
