import { Temporal } from '@js-temporal/polyfill'
import { timestampNanoseconds } from './datetime-precision.js'

type RecordValue = Record<string, unknown>
type Cursor = { period: number; offset: number; ordinal: number; binding: string }
type Options = { invalidDay: 'skip' | 'constrain'; from?: string; to?: string; cursor?: Cursor | null; limit?: number; maxPeriods?: number }
export type RecurrenceItem = { ordinal: number; date: string; local: string; instant: string; endDate?: string; endInstant?: string }
export type RecurrencePage = { items: RecurrenceItem[]; nextCursor: Cursor | null; exhausted: boolean; scannedPeriods: number }
const template = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as RecordValue).template === 'string'
function object(v: unknown, keys: string[]): RecordValue {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !keys.includes(k))) throw new Error('循环对象或字段无效。')
  return v as RecordValue
}
function integer(v: unknown, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) throw new Error('循环整数超出允许范围。')
  return v
}
function date(v: unknown): Temporal.PlainDate {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('需要YYYY-MM-DD日期。')
  const d = Temporal.PlainDate.from(v, { overflow: 'reject' })
  if (d.year < 1 || d.year > 9999) throw new Error('日期超出1至9999年。')
  return d
}
function instant(v: unknown) { return Temporal.Instant.fromEpochNanoseconds(timestampNanoseconds(v, true)) }
function boundary(v: unknown) {
  if (typeof v !== 'string' || v.length > 40) throw new Error('循环窗口需要日期或明确时间点。')
  if (v.length === 10) date(v); else instant(v)
}
export function validateRecurrenceOptions(value: unknown, allowTemplate = false): void {
  const p = object(value, ['invalidDay', 'from', 'to', 'cursor', 'limit', 'maxPeriods'])
  if (p.invalidDay !== 'skip' && p.invalidDay !== 'constrain') throw new Error('必须显式选择无效日期跳过或月末夹取。')
  // Resource budgets are always literal, including when dates and cursor are templated.
  integer(p.limit === undefined ? 100 : p.limit, 1, 1000)
  integer(p.maxPeriods === undefined ? 256 : p.maxPeriods, 1, 2000)
  for (const k of ['from', 'to']) if (p[k] !== undefined && !(allowTemplate && template(p[k]))) boundary(p[k])
  if (p.cursor != null && !(allowTemplate && template(p.cursor))) {
    const c = object(p.cursor, ['period', 'offset', 'ordinal', 'binding'])
    for (const [k, max] of [['period', 4000000], ['offset', 6], ['ordinal', 30000000]] as const) {
      if (!(allowTemplate && template(c[k]))) integer(c[k], 0, max)
    }
    if (!(allowTemplate && template(c.binding)) && (typeof c.binding !== 'string' || c.binding.length > 2048)) throw new Error('循环游标缺少规则绑定。')
  }
}

/** Pure, bounded expansion. A non-null cursor means unfinished work, never an empty/finished series. */
export function expandRecurrence(value: unknown, parameters: unknown): RecurrencePage {
  validateRecurrenceOptions(parameters)
  const options = parameters as Options
  const v = object(value, ['anchor', 'timeZone', 'frequency', 'interval', 'weekdays', 'monthDay', 'nthWeekday', 'yearMonth', 'until', 'count', 'durationSeconds', 'spanDays'])
  if (typeof v.anchor !== 'string' || v.anchor.length > 35) throw new Error('循环锚点无效。')
  const allDay = v.anchor.length === 10
  let anchor: Temporal.PlainDateTime
  if (allDay) anchor = date(v.anchor).toPlainDateTime()
  else {
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?$/.test(v.anchor)) throw new Error('锚点必须为无UTC偏移的当地日期时间。')
    date(v.anchor.slice(0, 10))
    if (Number(v.anchor.slice(17, 19)) > 59) throw new Error('不接受闰秒锚点。')
    anchor = Temporal.PlainDateTime.from(v.anchor.replace(' ', 'T'), { overflow: 'reject' })
  }
  if (typeof v.timeZone !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\/-]{0,63}$/.test(v.timeZone)) throw new Error('需要有效IANA时区。')
  const precision = allDay ? 0 : (v.anchor.includes('.') ? v.anchor.split('.')[1].length : 0)
  const localText = (d: Temporal.PlainDateTime) => v.anchor!.toString().length === 16 ? d.toString({ smallestUnit: 'minute' }) : d.toString({ fractionalSecondDigits: precision as 0|1|2|3|4|5|6|7|8|9 })
  const timeZone = v.timeZone
  anchor.toZonedDateTime(timeZone) // Validate even empty series/windows.
  const frequency = v.frequency
  if (!['daily', 'weekly', 'monthly', 'yearly'].includes(String(frequency))) throw new Error('循环频率无效。')
  const interval = integer(v.interval, 1, 99)
  const until = v.until == null ? null : date(v.until)
  const count = v.count == null ? null : integer(v.count, 1, 2147483647)
  const duration = v.durationSeconds == null ? null : integer(v.durationSeconds, 1, 2147483647)
  const span = v.spanDays == null ? null : integer(v.spanDays, 1, 3660000)
  if ((allDay && duration !== null) || (!allDay && span !== null)) throw new Error('日期跨度与实际秒数时长不能混用。')
  const monthDay = v.monthDay == null ? anchor.day : integer(v.monthDay, 1, 31)
  const yearMonth = v.yearMonth == null ? anchor.month : integer(v.yearMonth, 1, 12)
  let weekdays: number[] = [anchor.dayOfWeek]
  if (v.weekdays != null) {
    if (frequency !== 'weekly' || !Array.isArray(v.weekdays) || v.weekdays.length < 1 || v.weekdays.length > 7) throw new Error('周循环日期列表无效。')
    weekdays = v.weekdays.map(d => integer(d, 1, 7)).sort((a, b) => a - b)
    if (new Set(weekdays).size !== weekdays.length) throw new Error('周循环日期不能重复。')
  }
  let nth: { nth: number; weekday: number } | null = null
  if (v.nthWeekday != null) {
    const n = object(v.nthWeekday, ['nth', 'weekday'])
    if (frequency !== 'monthly' || v.monthDay != null || ![-1, 1, 2, 3, 4].includes(Number(n.nth)) || typeof n.nth !== 'number') throw new Error('月循环周次无效或与月日冲突。')
    nth = { nth: n.nth, weekday: integer(n.weekday, 1, 7) }
  }
  if ((v.monthDay != null && frequency !== 'monthly' && frequency !== 'yearly') || (v.yearMonth != null && frequency !== 'yearly')) throw new Error('循环频率与字段不匹配。')
  const from = options.from === undefined ? null : (allDay ? date(options.from) : instant(options.from))
  const to = options.to === undefined ? null : (allDay ? date(options.to) : instant(options.to))
  const compare = (a: typeof from, b: typeof from): number => allDay
    ? Temporal.PlainDate.compare(a as Temporal.PlainDate, b as Temporal.PlainDate)
    : Temporal.Instant.compare(a as Temporal.Instant, b as Temporal.Instant)
  if (from && to && compare(from, to) >= 0) throw new Error('循环窗口开始必须早于结束。')
  const binding = JSON.stringify([v.anchor.replace(' ', 'T'), allDay, timeZone, frequency, interval, weekdays, monthDay, nth, yearMonth, until?.toString() ?? null, count, duration, span, options.invalidDay, options.from ?? null, options.to ?? null])
  if (options.cursor && options.cursor.binding !== binding) throw new Error('循环游标不属于当前规则或窗口。')
  let { period, offset, ordinal } = options.cursor ?? { period: 0, offset: 0, ordinal: 0 }
  const baseDate = anchor.toPlainDate(), baseMonth = baseDate.with({ day: 1 })
  const baseWeek = baseDate.subtract({ days: baseDate.dayOfWeek - 1 })
  // Single-candidate clamped rules have exactly one valid occurrence per
  // period. Seek near the requested window without walking years of missed
  // cycles, while retaining the original anchor and absolute ordinal.
  // Overlapping durations and rules that can skip/add candidates must scan.
  if (!options.cursor && from && options.invalidDay === 'constrain' && duration === null && span === null
    && v.weekdays == null && v.monthDay == null && v.nthWeekday == null && v.yearMonth == null) {
    const target = allDay ? from as Temporal.PlainDate : (from as Temporal.Instant).toZonedDateTimeISO(timeZone).toPlainDate()
    const units = frequency === 'daily' || frequency === 'weekly'
      ? baseDate.until(target, { largestUnit: 'days' }).days / (frequency === 'weekly' ? 7 : 1)
      : frequency === 'monthly' ? (target.year - baseDate.year) * 12 + target.month - baseDate.month
        : target.year - baseDate.year
    period = Math.max(0, Math.floor(units / interval) - 1)
    ordinal = period
  }
  const items: RecurrenceItem[] = []
  let scannedPeriods = 0
  const result = (exhausted: boolean): RecurrencePage => ({ items, nextCursor: exhausted ? null : { period, offset, ordinal, binding }, exhausted, scannedPeriods })
  if (count !== null && ordinal >= count) return result(true)
  while (scannedPeriods < (options.maxPeriods ?? 256)) {
    scannedPeriods++
    const distance = period * interval
    let candidates: Temporal.PlainDate[] = []
    if (frequency === 'daily' || frequency === 'weekly') {
      // Avoid Temporal's much wider date range and numeric duration overflow.
      const days = frequency === 'daily' ? distance : distance * 7
      if (days > 3660000) return result(true)
      const base = (frequency === 'daily' ? baseDate : baseWeek).add({ days })
      if (base.year > 9999) return result(true)
      candidates = frequency === 'daily' ? [base] : weekdays.map(d => base.add({ days: d - 1 }))
    } else {
      const totalMonth = (baseMonth.year - 1) * 12 + baseMonth.month - 1 + (frequency === 'monthly' ? distance : distance * 12 + yearMonth - baseMonth.month)
      const year = Math.floor(totalMonth / 12) + 1, month = totalMonth % 12 + 1
      if (year > 9999) return result(true)
      const base = Temporal.PlainDate.from({ year, month, day: 1 })
      let day = monthDay
      if (nth) {
        if (nth.nth === -1) {
          const last = base.with({ day: base.daysInMonth })
          day = last.day - (last.dayOfWeek - nth.weekday + 7) % 7
        } else day = 1 + (nth.weekday - base.dayOfWeek + 7) % 7 + (nth.nth - 1) * 7
      }
      if (day <= base.daysInMonth || options.invalidDay === 'constrain') candidates = [base.with({ day: Math.min(day, base.daysInMonth) })]
    }
    if (offset > candidates.length || (candidates.length > 0 && offset === candidates.length)) throw new Error('循环游标偏移无效。')
    if (!candidates.length) { period++; offset = 0; continue }
    while (offset < candidates.length) {
      const d = candidates[offset]
      if (d.year > 9999 || (until && Temporal.PlainDate.compare(d, until) > 0)) return result(true)
      offset++
      if (Temporal.PlainDate.compare(d, baseDate) < 0) continue
      const local = d.toPlainDateTime(anchor.toPlainTime())
      const point = local.toZonedDateTime(timeZone, { disambiguation: 'compatible' }).toInstant()
      const key = allDay ? d : point
      if (to && compare(key, to) >= 0) return result(true)
      ordinal++
      const endDate = span === null ? null : d.add({ days: span })
      if (endDate && endDate.year > 9999) throw new Error('实例结束日期超出范围。')
      const endInstant = duration === null ? (endDate ? endDate.toPlainDateTime().toZonedDateTime(timeZone).toInstant() : null) : point.add({ seconds: duration })
      if (endInstant && endInstant.toZonedDateTimeISO(timeZone).year > 9999) throw new Error('实例结束时间超出范围。')
      const end = allDay ? endDate : endInstant
      if (!from || (end ? compare(end, from) > 0 : compare(key, from) >= 0)) items.push({ ordinal, date: d.toString(), local: allDay ? d.toString() : localText(local), instant: point.toString(), ...(endDate ? {endDate:endDate.toString()} : {}), ...(endInstant ? {endInstant:endInstant.toString()} : {}) })
      if (count !== null && ordinal >= count) return result(true)
      if (items.length >= (options.limit ?? 100)) {
        if (offset >= candidates.length) { period++; offset = 0 }
        return result(false)
      }
    }
    period++; offset = 0
  }
  return result(false)
}
