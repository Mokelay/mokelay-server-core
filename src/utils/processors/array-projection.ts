/** Shared bounded JSON projection; no database, network or expression evaluator. */
export class ArrayProjectionError extends Error {
  constructor(public readonly kind: 'config' | 'value' | 'limit', message: string) { super(message) }
}
type Scalar = string | number | boolean | null
type Selection = { path: string[] } | { constant: Scalar }
export type ArrayProjectionPlan = { pointer: string[] } | { fields: Array<[string, Selection]> }
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
const maxBytes = 2 * 1024 * 1024
const encoder = new TextEncoder()
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
function fail(kind: ArrayProjectionError['kind'], message: string): never { throw new ArrayProjectionError(kind, message) }
function pointer(value: unknown): string[] {
  if (typeof value !== 'string' || value.length > 512 || (value !== '' && !value.startsWith('/')) || /~(?![01])/u.test(value)) fail('config', '需要有效 JSON Pointer。')
  const path = value === '' ? [] : value.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'))
  if (path.some(part => forbidden.has(part))) fail('config', '不允许原型路径。')
  return path
}
/** The compiler may defer only syntactically valid templates, never field keys. */
export function prepareArrayProjection(options: unknown, deferred: (value: unknown) => boolean = () => false): ArrayProjectionPlan {
  if (deferred(options)) return { pointer: [] }
  if (typeof options === 'string') return { pointer: pointer(options) }
  if (!record(options) || Object.keys(options).length !== 1 || !Object.prototype.hasOwnProperty.call(options, 'fields') || !record(options.fields)) fail('config', '对象投影需要 {fields:{输出名:{pointer:路径或constant:标量}}}。')
  const entries = Object.entries(options.fields)
  if (!entries.length || entries.length > 64) fail('config', '对象投影需要 1–64 个输出字段。')
  return { fields: entries.map(([name, selection]) => {
    if (!name.length || name.length > 128 || name.includes('\0') || forbidden.has(name)) fail('config', '投影输出名无效。')
    if (!record(selection) || Object.keys(selection).length !== 1) fail('config', '字段必须且只能声明 pointer 或 constant。')
    if (Object.prototype.hasOwnProperty.call(selection, 'pointer')) return [name, { path: deferred(selection.pointer) ? [] : pointer(selection.pointer) }]
    if (!Object.prototype.hasOwnProperty.call(selection, 'constant')) fail('config', '字段必须声明 pointer 或 constant。')
    const constant = selection.constant
    if (deferred(constant)) return [name, { constant: null }]
    if (!(constant === null || typeof constant === 'boolean' || (typeof constant === 'number' && Number.isFinite(constant)) || (typeof constant === 'string' && encoder.encode(constant).length <= 8192))) fail('config', '投影常量必须是有界 JSON 标量。')
    return [name, { constant }]
  }) }
}
function jsonBytes(value: unknown): number {
  let text: string | undefined
  try { text = JSON.stringify(value) } catch { return fail('value', '投影需要有限 JSON 值。') }
  if (text === undefined) fail('value', '投影字段缺失或不是 JSON 值。')
  return encoder.encode(text).length
}
function select(item: unknown, path: string[]): unknown {
  let value = item
  for (const key of path) {
    if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, key)) fail('value', '投影字段缺失。')
    value = (value as Record<string, unknown>)[key]
  }
  if (value === undefined) fail('value', '投影字段缺失。')
  return value
}
export function projectArray(value: unknown, options: unknown, maxItems = 1000): unknown[] {
  const plan = prepareArrayProjection(options)
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 10000) fail('config', '集合预算必须为1至10000。')
  if (!Array.isArray(value) || value.length > maxItems) fail('value', '投影需要预算内的集合。')
  if (jsonBytes(value) > maxBytes) fail('limit', '投影输入超过 2 MiB 预算。')
  let bytes = 2
  const reserve = (size: number) => { bytes += size; if (bytes > maxBytes) fail('limit', '投影输出超过 2 MiB 预算。') }
  return value.map((item, index) => {
    if (index) reserve(1)
    if ('pointer' in plan) { const result = select(item, plan.pointer); reserve(jsonBytes(result)); return result }
    reserve(2)
    return Object.fromEntries(plan.fields.map(([name, selection], fieldIndex) => {
      const result = 'path' in selection ? select(item, selection.path) : selection.constant
      reserve((fieldIndex ? 1 : 0) + jsonBytes(name) + 1 + jsonBytes(result))
      return [name, result]
    }))
  })
}
