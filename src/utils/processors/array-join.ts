/** Bounded string joining, without coercion or accessors. Shared with the IDE. */
export class ArrayJoinError extends Error {
  constructor(public readonly kind: 'config' | 'value' | 'limit', message: string) { super(message) }
}
const fail = (kind: ArrayJoinError['kind'], message: string): never => { throw new ArrayJoinError(kind, message) }
export function validateArrayJoinOptions(value: unknown): void {
  if (value === undefined) return
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('config', '需要静态文本拼接配置对象。')
  const descriptors = Object.getOwnPropertyDescriptors(value)
  if (Object.getOwnPropertySymbols(value).length || Object.keys(descriptors).some(key => !['separator', 'maxItemCodepoints'].includes(key) || !descriptors[key]!.enumerable || !('value' in descriptors[key]!))) fail('config', '配置字段无效。')
  const budget = descriptors.maxItemCodepoints?.value
  if (budget !== undefined && (typeof budget !== 'number' || !Number.isInteger(budget) || budget < 1 || budget > 10000)) fail('config', 'maxItemCodepoints 必须为1至10000的整数。')
  const separator = descriptors.separator?.value
  if (separator !== undefined && typeof separator !== 'string') fail('config', 'separator 必须为文本。')
  if (typeof separator === 'string' && (separator.length > 128 || Array.from(separator).length > 64)) fail('limit', 'separator 最多64个字符。')
}
export function joinStrings(value: unknown, options?: unknown): string {
  validateArrayJoinOptions(options)
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) fail('value', '需要普通文本数组。')
  const input = value as unknown[]
  if (input.length > 1000) fail('limit', '集合最多1000项。')
  const names = Object.getOwnPropertyNames(input).filter(key => key !== 'length')
  if (Object.getOwnPropertySymbols(input).length || names.length !== input.length || names.some((key, index) => key !== String(index))) fail('value', '集合必须密集且无附加属性。')
  const separator = (options as { separator?: string } | undefined)?.separator ?? ','
  const maxItemCodepoints = (options as { maxItemCodepoints?: number } | undefined)?.maxItemCodepoints ?? 4096
  const encoder = new TextEncoder(), strings: string[] = []
  let bytes = Math.max(0, input.length - 1) * encoder.encode(separator).length
  for (let index = 0; index < input.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index))!
    if (!descriptor.enumerable || !('value' in descriptor) || typeof descriptor.value !== 'string') fail('value', '每项须为文本，不能隐式转换或读取访问器。')
    const item: string = descriptor.value
    if (item.length > maxItemCodepoints * 2 || Array.from(item).length > maxItemCodepoints) fail('limit', `每项最多${maxItemCodepoints}个码点。`)
    bytes += encoder.encode(item).length
    if (bytes > 1024 * 1024) fail('limit', '拼接结果超过1 MiB。')
    strings.push(item)
  }
  return strings.join(separator)
}
