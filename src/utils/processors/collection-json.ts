/** Check JSON without calling getters or toJSON. Count encoded bytes while
 * traversing; never allocate an unbounded serialized input. Shared with IDE. */
export function checkCollectionJson(value: unknown, maxBytes = 1024 * 1024): void {
  const encoder = new TextEncoder(), active = new Set<object>()
  let nodes = 0, bytes = 0
  const reserve = (size: number) => { bytes += size; if (bytes > maxBytes) throw new Error('集合超过字节预算。') }
  const scalar = (item: null | string | boolean | number) => {
    if (typeof item === 'string' && item.length > maxBytes) throw new Error('集合文本超过字节预算。')
    reserve(encoder.encode(JSON.stringify(item)).length)
  }
  function visit(item: unknown, depth: number): void {
    if (++nodes > 100000 || depth > 64) throw new Error('集合超过100000节点或64层预算。')
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) { scalar(item); return }
    if (!item || typeof item !== 'object' || active.has(item)) throw new Error('集合需要无循环的有限JSON值。')
    const array = Array.isArray(item), prototype = Object.getPrototypeOf(item)
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new Error('集合需要普通JSON对象和数组。')
    if (Object.getOwnPropertySymbols(item).length) throw new Error('集合不接受Symbol属性。')
    const keys = Object.getOwnPropertyNames(item).filter(key => !(array && key === 'length'))
    if (keys.length > 100000 || array && (keys.length !== item.length || keys.some((key, index) => key !== String(index)))) throw new Error('集合不接受空洞或附加数组属性。')
    reserve(2); active.add(item)
    try {
      keys.forEach((key, index) => {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('集合不接受原型属性。')
        const descriptor = Object.getOwnPropertyDescriptor(item, key)!
        if (!descriptor.enumerable || !('value' in descriptor)) throw new Error('集合不接受访问器或隐藏属性。')
        if (index) reserve(1)
        if (!array) { scalar(key); reserve(1) }
        visit(descriptor.value, depth + 1)
      })
    } finally { active.delete(item) }
  }
  visit(value, 0)
}
