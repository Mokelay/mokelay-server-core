export type NumberCheckMode = 'legacy' | 'json-safe'

export function numberCheckMode(params: unknown[]): NumberCheckMode {
  const option = params[0]
  // Older configurations ignored parameters. Only an explicit mode opts into
  // the new contract; inspecting its descriptor must not invoke accessors.
  if (!option || typeof option !== 'object' || !Object.prototype.hasOwnProperty.call(option, 'mode')) return 'legacy'
  const descriptor = Object.getOwnPropertyDescriptor(option, 'mode')!
  if (params.length !== 1 || Object.getPrototypeOf(option) !== Object.prototype
    || Reflect.ownKeys(option).length !== 1 || !('value' in descriptor)
    || !['legacy', 'json-safe'].includes(descriptor.value)) throw new Error('mode 必须是 legacy 或 json-safe。')
  return descriptor.value
}

export function checkFiniteNumber(value: unknown): number | string {
  if (typeof value !== 'number' && typeof value !== 'string'
    || typeof value === 'number' && !Number.isFinite(value)
    || typeof value === 'string' && (!value.trim() || !Number.isFinite(Number(value)))) throw new Error('不是合法数字。')
  return value
}

// Decimal comparison avoids converting the input to a rounded number before
// checking it. Equivalent decimal spellings (1.00, 1e0) share one identity.
function decimalIdentity(text: string): string {
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text)
  if (!match) throw new Error('需要 JSON 十进制数字格式。')
  const exponent = Number(match[4] ?? 0)
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 10000) throw new Error('数字指数超出预算。')
  const fraction = match[3] ?? ''
  const significant = (match[2] + fraction).replace(/^0+/, '')
  if (!significant) return '0'
  const digits = significant.replace(/0+$/, '')
  return `${match[1]}${digits}e${exponent - fraction.length + significant.length - digits.length}`
}

/** Preserve the original carrier while ensuring a JSON number round trip does
 * not change its decimal value. This is not arbitrary-precision arithmetic. */
export function checkJsonNumber(value: unknown): number | string {
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error('需要数字或数字字符串。')
  const text = String(value)
  if (text.length > 2000) throw new Error('数字文本超过 2000 字符。')
  const original = decimalIdentity(text)
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || Math.abs(numeric) > Number.MAX_SAFE_INTEGER
    || (Number.isInteger(numeric) && !Number.isSafeInteger(numeric))) throw new Error('数字超出安全范围。')
  if (original !== decimalIdentity(String(numeric))) throw new Error('转换为 JSON 数字会丢失十进制精度。')
  return value
}
