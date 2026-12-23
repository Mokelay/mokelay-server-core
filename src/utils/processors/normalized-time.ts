import { timestampNanoseconds } from './datetime-precision.js'
import { Temporal } from '@js-temporal/polyfill'

type TimeOptions = { offsetSeconds?: unknown; subtractDays?: unknown; subtractMinutes?: unknown; floorSeconds?: unknown; format?: unknown; timeZone?: unknown; precision?: unknown }
const template = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value) && 'template' in value && typeof value.template === 'string'
export function validateDatetimeOptions(param: unknown = 0, allowTemplate = false): void {
  if (allowTemplate && template(param)) return
  const options: TimeOptions = typeof param === 'object' && param !== null ? param : { offsetSeconds: param ?? 0 }
  if (Array.isArray(options) || Object.keys(options).some(k => !['offsetSeconds','subtractDays','subtractMinutes','floorSeconds','format','timeZone','precision'].includes(k))) throw new Error('时间窗口配置无效。')
  if (!(allowTemplate && template(options.offsetSeconds)) && !Number.isSafeInteger(options.offsetSeconds === undefined ? 0 : options.offsetSeconds)) throw new Error('偏移必须是安全整数秒。')
  const shifts = ['offsetSeconds', 'subtractDays', 'subtractMinutes']
  if (shifts.filter(key => Object.hasOwn(options, key)).length > 1) throw new Error('offsetSeconds、subtractDays、subtractMinutes 不能同时提供。')
  for (const [key, factor] of [['subtractDays', 86400n], ['subtractMinutes', 60n]] as const) {
    const amount = options[key]
    if (amount === undefined || (allowTemplate && template(amount))) continue
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) throw new Error(key + ' 必须为非负安全整数。')
    if (BigInt(amount) * factor > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('转换后的秒数超出安全整数范围。')
  }
  const floor = options.floorSeconds
  if (floor !== undefined && !(allowTemplate && template(floor)) && (typeof floor !== 'number' || !Number.isInteger(floor) || floor < 1 || floor > 86400)) throw new Error('UTC窗口必须是1至86400秒。')
  const format = options.format === undefined ? 'utc' : options.format
  if (format !== 'utc' && format !== 'local_date' && format !== 'local_datetime') throw new Error('时间输出格式无效。')
  if (options.precision !== undefined && !['millisecond','microsecond','nanosecond'].includes(String(options.precision))) throw new Error('UTC精度必须为millisecond、microsecond或nanosecond。')
  if (format !== 'utc' && options.precision !== undefined) throw new Error('当地格式不接受UTC精度参数。')
  if (format === 'utc') { if (options.timeZone !== undefined) throw new Error('UTC格式不接受显示时区。'); return }
  if (floor !== undefined) throw new Error('当地日期不能同时按UTC秒数对齐。')
  if (allowTemplate && template(options.timeZone)) return
  if (typeof options.timeZone !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\/-]{0,63}$/.test(options.timeZone)) throw new Error('需要有效IANA时区。')
  try { new Intl.DateTimeFormat('en', { timeZone: options.timeZone }).format(0) } catch { throw new Error('IANA时区不存在。') }
}
export function normalizeTime(value: unknown, param: unknown = 0): string {
  validateDatetimeOptions(param)
  const options: TimeOptions = typeof param === 'object' && param !== null ? param : { offsetSeconds: param ?? 0 }
  const ns = timestampNanoseconds(value, true)
  // Fixed elapsed UTC days, never civil-calendar arithmetic. BigInt keeps
  // database fractions exact; Temporal/Date reject the resulting range.
  const offsetSeconds = BigInt(Number(options.offsetSeconds ?? 0))
    - BigInt(Number(options.subtractDays ?? 0)) * 86400n
    - BigInt(Number(options.subtractMinutes ?? 0)) * 60n
  const offsetNs = offsetSeconds * 1000000000n
  if (options.format === 'local_datetime') {
    const local = Temporal.Instant.fromEpochNanoseconds(ns + offsetNs)
      .toZonedDateTimeISO(options.timeZone as string).toPlainDateTime()
    if (local.year < 1 || local.year > 9999) throw new Error('当地日期超出支持范围。')
    return local.toString({ smallestUnit: 'nanoseconds' })
  }
  if (options.precision === 'microsecond' || options.precision === 'nanosecond') {
    const width = options.floorSeconds === undefined ? (options.precision === 'microsecond' ? 1000n : 1n) : BigInt(Number(options.floorSeconds)) * 1000000000n
    const truncated = (ns / width - (ns < 0n && ns % width ? 1n : 0n)) * width
    const shifted = Temporal.Instant.fromEpochNanoseconds(truncated + offsetNs)
    return shifted.toString({ fractionalSecondDigits: options.precision === 'microsecond' ? 6 : 9 })
  }
  // Floor negative fractions as well, matching timestamp truncation to milliseconds.
  const ms = Number(ns / 1000000n - (ns < 0n && ns % 1000000n ? 1n : 0n))
  const floor = options.floorSeconds as number | undefined
  const date = new Date((floor ? Math.floor(ms / (floor * 1000)) * floor * 1000 : ms) + Number(offsetSeconds) * 1000)
  if (!Number.isFinite(date.getTime())) throw new Error('日期超出范围。')
  if (options.format !== 'local_date') return date.toISOString()
  const parts = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
    timeZone: options.timeZone as string, year: 'numeric', month: '2-digit', day: '2-digit', era: 'short',
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value
  const year = part('year')!
  if (part('era') !== 'AD' || Number(year) > 9999) throw new Error('当地日期超出支持范围。')
  return `${year.padStart(4,'0')}-${part('month')}-${part('day')}`
}
