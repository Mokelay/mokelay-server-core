import { processorValidationError, type ProcessorExecutor } from './shared.js'

/** Bounded JSON canonicalization: UTF-16 key ordering and JSON number/string encoding. */
export function canonicalJson(value: unknown): string {
  let nodes = 0
  const ancestors = new Set<object>()
  function visit(item: unknown, depth: number): unknown {
    if (++nodes > 100_000 || depth > 64) throw new Error('JSON exceeds resource budget')
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return item
    if (typeof item === 'number' && Number.isFinite(item)) return item
    if (!item || typeof item !== 'object' || ancestors.has(item)) throw new Error('Expected JSON value')
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) throw new Error('Expected plain JSON object')
    ancestors.add(item)
    let result: unknown
    if (Array.isArray(item)) {
      const array: unknown[] = []
      for (let index = 0; index < item.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, String(index))
        if (!descriptor || !('value' in descriptor)) throw new Error('Sparse arrays and accessors are not JSON')
        array.push(visit(descriptor.value, depth + 1))
      }
      result = array
    } else {
      const record: Record<string, unknown> = Object.create(null)
      for (const key of Object.keys(item).sort()) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key)!
        if (!('value' in descriptor)) throw new Error('Accessors are not JSON')
        record[key] = visit(descriptor.value, depth + 1)
      }
      result = record
    }
    ancestors.delete(item)
    return result
  }
  const result = JSON.stringify(visit(value, 0))
  if (Buffer.byteLength(result, 'utf8') > 2 * 1024 * 1024) throw new Error('JSON exceeds byte budget')
  return result
}

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"canonical_json","displayName":"规范化 JSON","category":"transform","description":"稳定排序对象键后编码 JSON；拒绝循环、非有限数、缺失值及非 JSON 对象，限制 2 MiB/64 层/100000 节点。","inputs":[{"key":"value","type":"unknown","required":true}],"params":[{"key":"param","type":"never","required":false,"description":"无需参数。"}],"outputs":[{"key":"value","type":"string"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"不是有界 JSON。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const canonicalJsonProcessor: ProcessorExecutor = ({ value, label }) => {
  try { return canonicalJson(value) } catch { return processorValidationError('canonical_json', label, '需要预算内的 JSON 值。') }
}
