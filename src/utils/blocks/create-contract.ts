/** Bounded batch-insert contract shared with the IDE. Legacy fields mode is unchanged. */
const own = (v: object, k: string) => Object.prototype.hasOwnProperty.call(v, k)
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v))
const reserved = new Set(['__proto__', 'prototype', 'constructor'])
const encoder = new TextEncoder()
export function createBatchError(inputs: Record<string, unknown>, deferred: (v: unknown) => boolean = () => false): string | null {
  if (!own(inputs, 'rows')) return null
  if (['fields', 'idField', 'overrideSystemValue'].some(k => own(inputs, k))) return '批量 rows 与 fields、idField、overrideSystemValue 互斥。'
  const rows = inputs.rows
  if (deferred(rows)) return null
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 1000 || Reflect.ownKeys(rows).length !== rows.length + 1) return '批量 rows 需要 1–1000 条完整记录。'
  let keys: string[] | undefined
  let nodes = 0
  let bytes = 2
  const stack = new Set<object>()
  function value(v: unknown, depth: number): boolean {
    if (++nodes > 50000 || depth > 32 || bytes > 2 * 1024 * 1024) return false
    if (deferred(v)) return true
    if (v === null || typeof v === 'boolean') { bytes += 5; return true }
    if (typeof v === 'string') { bytes += encoder.encode(JSON.stringify(v)).length; return true }
    if (typeof v === 'number') { bytes += String(v).length; return Number.isFinite(v) }
    if (!(Array.isArray(v) || record(v)) || stack.has(v)) return false
    stack.add(v); bytes += 2
    const names = Reflect.ownKeys(v)
    if (Array.isArray(v) && (v.length > 50000 || names.length !== v.length + 1 || !Array.from({ length: v.length }, (_, i) => own(v, String(i))).every(Boolean))) return false
    for (const name of names) {
      if (Array.isArray(v) && name === 'length') continue
      const d = Object.getOwnPropertyDescriptor(v, name)!
      if (typeof name !== 'string' || reserved.has(name) || !d.enumerable || !own(d, 'value')) return false
      bytes += encoder.encode(JSON.stringify(name)).length + 2
      if (!value(d.value, depth + 1)) return false
    }
    stack.delete(v)
    return bytes <= 2 * 1024 * 1024
  }
  for (let i = 0; i < rows.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(rows, String(i))
    if (!descriptor || !descriptor.enumerable || !own(descriptor, 'value')) return '批量 rows 不允许稀疏项或访问器。'
    const row = descriptor.value
    if (!record(row)) return '批量每行必须是普通字段对象。'
    const names = Object.keys(row)
    if (!names.length || names.length > 64 || names.some(k => !/^[A-Za-z_][A-Za-z_0-9]{0,62}$/.test(k) || reserved.has(k))) return '批量每行需要 1–64 个合法独立列名。'
    if (keys && (names.length !== keys.length || keys.some(k => !own(row, k)))) return '批量每行必须包含相同的列；显式 null 不等于省略字段。'
    keys ??= names
    if (!value(row, 0)) return '批量值需要有界 JSON：最多 2 MiB、32 层、50000 个值，不允许缺失值、访问器或循环引用。'
  }
  return bytes <= 2 * 1024 * 1024 ? null : '批量输入超过 2 MiB。'
}
