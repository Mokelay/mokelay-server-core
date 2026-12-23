/** Shared by the server and API IDE. int64 is always a canonical decimal string. */
const minInt64 = -(1n << 63n), maxInt64 = (1n << 63n) - 1n
function int64(value: unknown): bigint {
  if (typeof value !== 'string' || value.length > 20 || !/^(?:0|[1-9][0-9]*|-[1-9][0-9]*)$/.test(value)) throw new Error('需要规范的64位整数字符串。')
  const result = BigInt(value)
  if (result < minInt64 || result > maxInt64) throw new Error('整数超出64位范围。')
  return result
}
export function validateIntegerAddArgument(argument: unknown, allowTemplate = false): void {
  if (allowTemplate && argument && typeof argument === 'object' && !Array.isArray(argument) && 'template' in argument && typeof argument.template === 'string') return
  if (typeof argument === 'number' && Number.isSafeInteger(argument)) return
  if (!argument || typeof argument !== 'object' || Array.isArray(argument)) throw new Error('加数必须是安全整数，或显式int64配置。')
  const options = argument as Record<string, unknown>
  if (options.representation !== 'int64' || Object.keys(options).sort().join(',') !== 'addend,representation') throw new Error('int64配置需要representation与addend。')
  if (allowTemplate && options.addend && typeof options.addend === 'object' && !Array.isArray(options.addend) && 'template' in options.addend && typeof options.addend.template === 'string') return
  int64(options.addend)
}
export function addInteger(value: unknown, argument: unknown): number | string {
  validateIntegerAddArgument(argument)
  if (typeof argument === 'number') {
    const number = typeof value === 'string' && value.trim() ? Number(value) : value
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || !Number.isSafeInteger(number + argument)) throw new Error('输入和结果都必须是安全整数。')
    return number + argument
  }
  const sum = int64(value) + int64((argument as { addend: string }).addend)
  if (sum < minInt64 || sum > maxInt64) throw new Error('运算结果超出64位范围。')
  return sum.toString()
}
