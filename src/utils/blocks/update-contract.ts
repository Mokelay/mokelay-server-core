/** Shared with the IDE. No platform dependencies or implicit numeric coercion. */
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const template = (value: unknown) => object(value) && typeof value.template === 'string'
const column = /^[A-Za-z_][A-Za-z_0-9]{0,62}$/
const reserved = new Set(['__proto__', 'constructor', 'prototype'])

export function exactIncrement(value: unknown): string | undefined {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  if (typeof text !== 'string' || text.length > 20 || !/^-?(0|[1-9][0-9]*)$/.test(text) || text === '-0') return undefined
  const integer = BigInt(text)
  return integer >= -9223372036854775808n && integer <= 9223372036854775807n ? text : undefined
}

/** Only the explicit new option adds constraints; legacy fields retain their semantics. */
export function updateMutationError(inputs: Record<string, unknown>, allowTemplates = false): string | undefined {
  if (inputs.increments === undefined) return undefined
  if (allowTemplates && template(inputs.increments)) return undefined
  if (!object(inputs.increments) || !Object.keys(inputs.increments).length || Object.keys(inputs.increments).length > 64) return '原子增量需要 1–64 个字段。'
  const fields = inputs.fields
  const unknownFields = allowTemplates && template(fields)
  if (fields !== undefined && !unknownFields && !object(fields)) return '固定写入字段必须是对象。'
  for (const [name, amount] of Object.entries(inputs.increments)) {
    if (!column.test(name) || reserved.has(name)) return '原子增量字段必须是合法的独立列名。'
    if (!unknownFields && object(fields) && Object.prototype.hasOwnProperty.call(fields, name)) return '同一字段不能同时固定赋值和原子递增。'
    if (!(allowTemplates && template(amount)) && exactIncrement(amount) === undefined) return '增量必须是精确的有符号 64 位整数；大整数使用十进制文本。'
  }
  return undefined
}
