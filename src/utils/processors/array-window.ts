/** Pure bounded selection; indices never coerce strings or use negative offsets. */
export function validateArrayWindowArgs(args: unknown, allowTemplate = false): void {
  if (!Array.isArray(args) || args.length !== 2) throw new Error('需要起始索引和数量两个参数。')
  const [start, count] = args
  const template = allowTemplate && start && typeof start === 'object' && !Array.isArray(start)
    && typeof start.template === 'string' && /^\{\{.+\}\}$/.test(start.template)
    && Object.keys(start).every(key => ['template', 'processors'].includes(key))
  if ((!template && (!Number.isSafeInteger(start) || start < 0)) || !Number.isInteger(count) || count < 1 || count > 1000) {
    throw new Error('起始索引须为非负安全整数；数量须为1至1000的静态整数。')
  }
}

export function arrayWindow(value: unknown, args: unknown): unknown[] {
  validateArrayWindowArgs(args)
  if (!Array.isArray(value) || value.length > 10000) throw new Error('输入集合最多10000项。')
  let nodes = 0
  const encoded = JSON.stringify(value, (_key, item: unknown) => {
    if (++nodes > 200000 || item === undefined || typeof item === 'bigint' || typeof item === 'function'
      || typeof item === 'symbol' || (typeof item === 'number' && !Number.isFinite(item))) throw new Error('集合须为预算内的JSON值。')
    return item
  })
  if (new TextEncoder().encode(encoded).byteLength > 8 * 1024 * 1024) throw new Error('输入集合最多8 MiB。')
  const [start, count] = args as number[]
  return value.slice(start, start + count!)
}
