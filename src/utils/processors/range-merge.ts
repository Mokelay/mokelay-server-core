/** Exact bounded union of positive signed-int64 closed intervals. */
export type ExactRange = { start: string; end: string }
export type RangeMergeResult = { ranges: ExactRange[]; coveredCount: string; continuousThrough: string | null }
const maximum = 9223372036854775807n
const defaultRanges = 1000
const hardRanges = 10000
function invalid(message: string): never { throw new Error(message) }
function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid('需要普通范围配置对象。')
  const result: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !keys.includes(key)) return invalid('范围配置含未声明字段。')
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!
    if (!descriptor.enumerable || !('value' in descriptor)) return invalid('范围配置不接受访问器或隐藏字段。')
    result[key] = descriptor.value
  }
  return result
}
function integer(value: unknown, zero = false): bigint {
  if (typeof value !== 'string' || value.length > 19 || !(zero ? /^(0|[1-9][0-9]*)$/ : /^[1-9][0-9]*$/).test(value)) return invalid('范围端点需要canonical正int64文本；连续水位可为0。')
  const result = BigInt(value)
  if (result > maximum) return invalid('范围端点超出signed int64。')
  return result
}
function template(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if (!Object.prototype.hasOwnProperty.call(value, 'template')) return false
  const item = record(value, ['template', 'processors'])
  return typeof item.template === 'string' && item.template.length > 0 && (item.processors === undefined || Array.isArray(item.processors))
}
/** Only prefix facts may be templated. The collection budget stays static. */
export function validateRangeMergeOptions(value: unknown = {}, allowTemplate = false, hostMaxItems = defaultRanges): { maxRanges: number; prefix: unknown } {
  const options = record(value, ['prefix', 'maxRanges'])
  if (!Number.isSafeInteger(hostMaxItems) || hostMaxItems < 1) return invalid('宿主范围预算必须为正安全整数。')
  const ceiling = Math.min(hardRanges, hostMaxItems)
  const requested = options.maxRanges === undefined ? Math.min(defaultRanges, ceiling) : options.maxRanges
  if (typeof requested !== 'number' || !Number.isSafeInteger(requested) || requested < 1 || requested > ceiling) return invalid('maxRanges须为宿主及10000硬限内的静态正整数。')
  if (options.prefix !== undefined && !(allowTemplate && template(options.prefix))) {
    const prefix = record(options.prefix, ['start', 'through'])
    const dynamicStart = allowTemplate && template(prefix.start), dynamicThrough = allowTemplate && template(prefix.through)
    const start = dynamicStart ? null : integer(prefix.start), through = dynamicThrough ? null : integer(prefix.through, true)
    if (start !== null && through !== null && through < start - 1n) return invalid('连续水位不能小于窗口起点减一。')
  }
  return { maxRanges: requested, prefix: options.prefix }
}
export function mergeRanges(value: unknown, options: unknown = {}, hostMaxItems = defaultRanges): RangeMergeResult {
  const config = validateRangeMergeOptions(options, false, hostMaxItems)
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > config.maxRanges
    || Object.getOwnPropertySymbols(value).length || Object.getOwnPropertyNames(value).length !== value.length + 1) return invalid('范围必须为预算内的密集数组。')
  const input: Array<{ start: bigint; end: bigint }> = []
  let bytes = 2
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    if (!descriptor?.enumerable || !('value' in descriptor)) return invalid('范围数组不接受空洞或访问器。')
    const range = record(descriptor.value, ['start', 'end']), start = integer(range.start), end = integer(range.end)
    if (start > end) return invalid('范围起点不能大于终点。')
    bytes += 21 + String(range.start).length + String(range.end).length + (index ? 1 : 0)
    if (bytes > 1024 * 1024) return invalid('范围输入超过1MiB预算。')
    input.push({ start, end })
  }
  input.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : 0)
  const merged: Array<{ start: bigint; end: bigint }> = []
  for (const range of input) {
    const last = merged.at(-1)
    if (last && range.start <= last.end + 1n) { if (range.end > last.end) last.end = range.end }
    else merged.push({ ...range })
  }
  let through: bigint | null = null
  if (config.prefix !== undefined) {
    const prefix = record(config.prefix, ['start', 'through'])
    through = integer(prefix.through, true)
    for (const range of merged) {
      if (range.end <= through) continue
      if (range.start > through + 1n) break
      through = range.end
    }
  }
  return {
    ranges: merged.map(range => ({ start: range.start.toString(), end: range.end.toString() })),
    coveredCount: merged.reduce((count, range) => count + range.end - range.start + 1n, 0n).toString(),
    continuousThrough: through === null ? null : through.toString(),
  }
}
