import { mokelayError } from '../mokelay-error.js'
import type { ControllerExecutor } from './shared.js'

/**
 * @serverControllerDoc
 * {
 *   "version": 1,
 *   "functionName": "for_each_controller",
 *   "displayName": "集合迭代",
 *   "category": "flow",
 *   "description": "DSL v2 顺序调用 Fragment。每轮隔离 item/index/blocks，继承身份与父事务；由运行时执行受控子图。",
 *   "inputs": [
 *     { "key": "items", "type": "unknown[]", "required": true, "description": "有界输入集合。" },
 *     { "key": "fragmentUuid", "type": "string", "required": true, "description": "静态 Fragment 引用，发布前校验依赖。" },
 *     { "key": "params", "type": "object", "required": true, "description": "每轮参数映射，可引用 iteration.item/index。" },
 *     { "key": "maxItems", "type": "number", "required": false, "description": "不超过宿主预算，默认 100。" }
 *   ],
 *   "nodes": [
 *     { "key": "done", "value": "done", "description": "全部完成，输出 results。" },
 *     { "key": "error", "value": "error", "description": "可选：非事务失败或 SAVEPOINT 恢复后的失败分支。" }
 *   ],
 *   "errors": [ { "code": "RUNTIME_LIMIT_EXCEEDED", "description": "集合或节点预算超限。" } ],
 *   "config": [],
 *   "runtime": [ { "key": "schemaVersion", "type": "number", "value": 2, "description": "需要 v2 运行时。" } ],
 *   "examples": [ { "title": "逐项处理", "controller": { "uuid": "each", "type": "controller", "functionName": "for_each_controller", "inputs": { "items": [], "fragmentUuid": "item_fragment", "params": {}, "maxItems": 100 }, "nodes": [ { "uuid": "done", "value": "done", "nextBlock": null } ] } } ]
 * }
 */
// The orchestration kernel owns asynchronous iteration. This registry executor
// selects the completion edge after the kernel has executed all items.
export const executeForEachController: ControllerExecutor = ({ controller }) => {
  const node = controller.nodes.find(node => node.value === 'done')
  if (!node) throw mokelayError('CONTROLLER_INVALID_NODES', '集合迭代缺少 done 分支。', 400)
  return node
}
