/** Exact UTC ordering for RFC 3339 and PostgreSQL timestamp text. Fractions are
 * retained to nanoseconds; Date inputs retain their original millisecond precision. */
export function timestampNanoseconds(value: unknown, assumeUtc = false): bigint {
  const invalid = (): never => { throw new Error('Invalid timestamp') }
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return invalid()
    return BigInt(value.getTime()) * 1000000n
  }
  if (typeof value !== 'string' || value.length > 64) return invalid()
  const match = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?(Z|([+-])(\d\d)(?::(\d\d))?)?$/.exec(value)
  if (!match || (!match[8] && !assumeUtc)) return invalid()
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  const hour = Number(match[4]), minute = Number(match[5]), second = Number(match[6])
  const offsetHour = Number(match[10] ?? 0), offsetMinute = Number(match[11] ?? 0)
  const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]! || hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) return invalid()
  // setUTCFullYear avoids Date.UTC's special interpretation of years 00–99.
  const at = new Date(0)
  at.setUTCFullYear(year, month - 1, day)
  at.setUTCHours(hour, minute, second, 0)
  const offset = (offsetHour * 60 + offsetMinute) * 60000 * (match[9] === '-' ? -1 : 1)
  return BigInt(at.getTime() - offset) * 1000000n + BigInt((match[7] ?? '').padEnd(9, '0'))
}
