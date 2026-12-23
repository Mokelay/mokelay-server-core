import { prepareCollectionKeys } from './collection-keys.js'
import { checkCollectionJson } from './collection-json.js'
/** Stable de-duplication of bounded JSON scalar collections; no coercion. */
export function uniqueScalars(value: unknown, maxItems = 1000): Array<string | number | boolean | null> {
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 10000) throw new Error('集合预算必须为1至10000。')
  if (!Array.isArray(value) || value.length > maxItems) throw new Error('输入不是预算内的标量数组。')
  const unique = new Set<string | number | boolean | null>()
  let bytes = 2
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    if (!descriptor || !('value' in descriptor)) throw new Error('不接受缺失值或访问器。')
    const item: unknown = descriptor.value
    if (item !== null && typeof item !== 'string' && typeof item !== 'boolean' && !(typeof item === 'number' && Number.isFinite(item))) throw new Error('仅接受JSON标量，不接受对象、缺失值或非有限数。')
    if (typeof item === 'string' && item.length > 1024 * 1024) throw new Error('数组超过1MiB预算。')
    bytes += new TextEncoder().encode(JSON.stringify(item)).length + (index ? 1 : 0)
    if (bytes > 1024 * 1024) throw new Error('数组超过1MiB预算。')
    unique.add(item as string | number | boolean | null)
  }
  return [...unique]
}

/** Retain the original first value for each tuple of JSON scalar key values.
 * JSON array encoding is unambiguous and type-sensitive, unlike separators. */
export function uniqueByPointers(value: unknown, keyPointers: unknown, maxItems = 1000): unknown[] {
  const paths = prepareCollectionKeys(keyPointers)
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 10000 || !Array.isArray(value) || value.length > maxItems) throw new Error('集合不在数量预算内。')
  checkCollectionJson(value)
  const seen = new Set<string>(), result: unknown[] = []
  for (const item of value) {
    const tuple = paths.map(path => {
      let selected: unknown = item
      for (const key of path) {
        if (!selected || typeof selected !== 'object') throw new Error('去重键路径缺失。')
        const descriptor = Object.getOwnPropertyDescriptor(selected, key)
        if (!descriptor?.enumerable || !('value' in descriptor)) throw new Error('去重键路径缺失或为访问器。')
        selected = descriptor.value
      }
      if (!(selected === null || typeof selected === 'string' || typeof selected === 'boolean' || typeof selected === 'number' && Number.isFinite(selected))) throw new Error('去重键必须为JSON标量。')
      return selected
    })
    const key = JSON.stringify(tuple)
    if (!seen.has(key)) { seen.add(key); result.push(item) }
  }
  return result
}
