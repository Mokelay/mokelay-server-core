/** Bounded, non-overwriting JSON composition shared with the API IDE. */
export class ObjectCompositionError extends Error {
  constructor(public readonly kind: 'config' | 'value' | 'limit', message: string) { super(message) }
}
type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
const maxBytes = 2 * 1024 * 1024
const encoder = new TextEncoder()
function fail(kind: ObjectCompositionError['kind'], message: string): never { throw new ObjectCompositionError(kind, message) }
export function validateObjectMergeArguments(param: unknown): void {
  if (param !== undefined && (!Array.isArray(param) || param.length !== 0)) fail('config', 'object_merge 不接受参数。')
}
export function mergeJsonObjects(value: unknown): Record<string, Json> {
  if (!Array.isArray(value)) fail('value', '需要 JSON 对象集合。')
  if (value.length > 100) fail('limit', '对象集合最多 100 项。')
  const inputKeys = Object.getOwnPropertyNames(value).filter(key => key !== 'length')
  if (Object.getPrototypeOf(value) !== Array.prototype || Object.getOwnPropertySymbols(value).length
    || inputKeys.length !== value.length || inputKeys.some((key, index) => key !== String(index))) fail('value', '需要无附加属性的普通密集数组。')
  let bytes = 2, nodes = 0
  const active = new Set<object>()
  const reserve = (size: number) => { bytes += size; if (bytes > maxBytes) fail('limit', '对象组合输入超过 2 MiB。') }
  const scalar = (item: null | boolean | number | string) => {
    if (typeof item === 'string' && item.length > maxBytes) fail('limit', '对象组合文本超过预算。')
    reserve(encoder.encode(JSON.stringify(item)).length)
  }
  function clone(item: unknown, depth: number): Json {
    if (++nodes > 50_000 || depth > 32) fail('limit', '对象组合超过节点或深度预算。')
    if (item === null || typeof item === 'boolean' || typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item))) {
      scalar(item); return item
    }
    if (typeof item !== 'object') fail('value', '仅支持有限 JSON 值。')
    if (active.has(item)) fail('value', 'JSON 对象不能循环引用。')
    const array = Array.isArray(item), prototype = Object.getPrototypeOf(item)
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) fail('value', '仅支持普通 JSON 对象和数组。')
    if (Object.getOwnPropertySymbols(item).length) fail('value', '不支持 Symbol 属性。')
    const keys = Object.getOwnPropertyNames(item).filter(key => !(array && key === 'length'))
    if (keys.length > (array ? 50_000 : 1000)) fail('limit', 'JSON 容器字段数量超过预算。')
    if (array && (keys.length !== item.length || keys.some((key, index) => key !== String(index)))) fail('value', '数组不能包含空洞或附加属性。')
    reserve(2)
    active.add(item)
    try {
      const result: Json[] | Record<string, Json> = array ? [] : {}
      keys.forEach((key, index) => {
        if (forbidden.has(key)) fail('value', '禁止原型字段。')
        const descriptor = Object.getOwnPropertyDescriptor(item, key)!
        if (!descriptor.enumerable || !('value' in descriptor)) fail('value', '不支持访问器或隐藏属性。')
        if (index) reserve(1)
        if (!array) { scalar(key); reserve(1) }
        const copied = clone(descriptor.value, depth + 1)
        if (Array.isArray(result)) result.push(copied)
        else result[key] = copied
      })
      return result
    } finally { active.delete(item) }
  }
  const result: Record<string, Json> = {}
  let fields = 0
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) fail('value', '对象集合不能包含空洞、隐藏属性或访问器。')
    const item: unknown = descriptor.value
    if (item === null || typeof item !== 'object' || Array.isArray(item)) fail('value', '集合每项必须为 JSON 对象。')
    if (index) reserve(1)
    const copied = clone(item, 1) as Record<string, Json>
    for (const key of Object.keys(copied)) {
      if (Object.prototype.hasOwnProperty.call(result, key)) fail('value', '对象组合不允许重复顶层字段。')
      if (++fields > 1000) fail('limit', '组合结果最多 1000 个顶层字段。')
      result[key] = copied[key]!
    }
  }
  return result
}
