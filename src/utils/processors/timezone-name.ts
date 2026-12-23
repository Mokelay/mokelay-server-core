/** Validate named IANA zones, preserving aliases; never accept fixed-offset input. */
export function checkTimezone(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\/-]{0,63}$/.test(value)) throw new Error('需要有效 IANA 时区标识。')
  try { new Intl.DateTimeFormat('en', { timeZone: value }).format(0) }
  catch { throw new Error('IANA 时区标识不存在。') }
  return value
}
