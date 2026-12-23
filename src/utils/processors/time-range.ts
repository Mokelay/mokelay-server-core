import { Temporal } from '@js-temporal/polyfill'
import { timestampNanoseconds } from './datetime-precision.js'

const template = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Record<string, unknown>).template === 'string'
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('时间区间必须是对象。')
  return value as Record<string, unknown>
}
function date(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('民用日期格式无效。')
  const result = Temporal.PlainDate.from(value, { overflow: 'reject' })
  if (result.year < 1 || result.year > 9999) throw new Error('日期超出1至9999年。')
  return result
}
function instant(value: unknown) { return Temporal.Instant.fromEpochNanoseconds(timestampNanoseconds(value, true)) }
function boundedInstant(value: Temporal.Instant) {
  const year = value.toZonedDateTimeISO('UTC').year
  if (year < 1 || year > 9999) throw new Error('时间超出1至9999年。')
  return value.toString()
}
export function validateTimeRangeOptions(value: unknown, allowTemplate = false): void {
  const options = object(value)
  if (options.operation !== 'shift_end' || Object.keys(options).some(k => !['operation', 'end'].includes(k))) throw new Error('需要shift_end操作和新的结束位置。')
  if (allowTemplate && template(options.end)) return
  if (typeof options.end !== 'string') throw new Error('新的结束位置必须是日期或时间。')
  if (options.end.length === 10) date(options.end); else instant(options.end)
}

/** Move a range to a new end, preserving civil-day span or exact elapsed time. */
export function shiftTimeRange(value: unknown, parameters: unknown) {
  validateTimeRangeOptions(parameters)
  const input = object(value), options = object(parameters)
  if (Object.keys(input).some(k => !['kind', 'start', 'end'].includes(k)) || !Object.hasOwn(input, 'start')) throw new Error('区间包含未知字段或缺少start。')
  if (input.kind === 'date') {
    const end = date(input.end), target = date(options.end), start = input.start === null ? null : date(input.start)
    if (start && Temporal.PlainDate.compare(start, end) > 0) throw new Error('开始日期晚于结束日期。')
    const moved = start ? target.subtract({ days: start.until(end, { largestUnit: 'days' }).days }) : null
    if (moved && (moved.year < 1 || moved.year > 9999)) throw new Error('移动后日期超出范围。')
    return { kind: 'date', start: moved?.toString() ?? null, end: target.toString() }
  }
  if (input.kind === 'time') {
    const end = instant(input.end), target = instant(options.end), start = input.start === null ? null : instant(input.start)
    if (start && Temporal.Instant.compare(start, end) > 0) throw new Error('开始时间晚于结束时间。')
    const moved = start ? Temporal.Instant.fromEpochNanoseconds(target.epochNanoseconds - (end.epochNanoseconds - start.epochNanoseconds)) : null
    return { kind: 'time', start: moved ? boundedInstant(moved) : null, end: boundedInstant(target) }
  }
  throw new Error('区间kind必须为date或time。')
}
