/** Static JSON Pointer keys for stable, type-sensitive collection identity. */
export function prepareCollectionKeys(value: unknown): string[][] {
  const invalid = (): never => { throw new Error('keyPointers 需要1至8个不同的静态JSON Pointer；禁止原型路径。') }
  if (!Array.isArray(value) || value.length < 1 || value.length > 8 || Object.getPrototypeOf(value) !== Array.prototype) return invalid()
  if (Object.getOwnPropertySymbols(value).length || Object.getOwnPropertyNames(value).length !== value.length + 1) return invalid()
  const seen = new Set<string>()
  const paths: string[][] = []
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    if (!descriptor?.enumerable || !('value' in descriptor)) return invalid()
    const pointer: unknown = descriptor.value
    if (typeof pointer !== 'string' || pointer.length > 512 || (pointer !== '' && !pointer.startsWith('/')) || /~(?![01])/u.test(pointer) || seen.has(pointer)) return invalid()
    seen.add(pointer)
    const parts = pointer === '' ? [] : pointer.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    if (parts.some(part => ['__proto__', 'prototype', 'constructor'].includes(part))) return invalid()
    paths.push(parts)
  }
  return paths
}
