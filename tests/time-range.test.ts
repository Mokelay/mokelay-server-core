import { expect, it } from 'vitest'
import { shiftTimeRange, validateTimeRangeOptions } from '../src/utils/processors/time-range.js'
import { normalizeTime } from '../src/utils/processors/normalized-time.js'

it('preserves civil-day spans through leap years and month boundaries', () => {
  expect(shiftTimeRange({ kind: 'date', start: '2024-02-28', end: '2024-03-01' },
    { operation: 'shift_end', end: '2026-03-01' })).toEqual({ kind: 'date', start: '2026-02-27', end: '2026-03-01' })
  expect(shiftTimeRange({ kind: 'date', start: null, end: '2024-02-29' },
    { operation: 'shift_end', end: '2026-02-28' })).toEqual({ kind: 'date', start: null, end: '2026-02-28' })
})

it('preserves exact elapsed nanoseconds across DST rather than silently rounding to seconds', () => {
  const range = Object.freeze({ kind: 'time', start: '2026-03-07T01:30:00.123456789-05:00', end: '2026-03-07T02:30:00.123456790-05:00' })
  expect(shiftTimeRange(range, { operation: 'shift_end', end: '2026-03-08T03:30:00.123456790-04:00' })).toEqual({
    kind: 'time', start: '2026-03-08T06:30:00.123456789Z', end: '2026-03-08T07:30:00.12345679Z',
  })
  expect(shiftTimeRange({ kind: 'time', start: null, end: range.end },
    { operation: 'shift_end', end: '2026-03-08T03:30:00-04:00' })).toEqual({ kind: 'time', start: null, end: '2026-03-08T07:30:00Z' })
})

it('rejects reversed, ambiguous and out-of-range candidates before returning a shifted range', () => {
  for (const [value, end] of [
    [{ kind: 'date', start: '2026-02-30', end: '2026-03-01' }, '2026-04-01'],
    [{ kind: 'date', start: '2026-03-02', end: '2026-03-01' }, '2026-04-01'],
    [{ kind: 'date', start: '2026-03-01', end: '2026-03-02' }, '0001-01-01'],
    [{ kind: 'time', start: null, end: '2026-03-01T12:00' }, '2026-04-01T12:00:00Z'],
    [{ kind: 'time', start: '2026-03-01T12:00:00Z', end: '2026-03-01T11:00:00Z' }, '2026-04-01T12:00:00Z'],
    [{ kind: 'date', end: '2026-03-01' }, '2026-04-01'],
  ]) expect(() => shiftTimeRange(value, { operation: 'shift_end', end })).toThrow()
})

it('preflights range options while permitting only the end-value template', () => {
  expect(() => validateTimeRangeOptions({ operation: 'shift_end', end: { template: '{{params.next}}' } }, true)).not.toThrow()
  for (const param of [{}, { operation: 'shift_end', end: '2026-02-30' }, { operation: 'shift_end', end: '2026-03-01', extra: true }, { operation: { template: '{{params.op}}' }, end: '2026-03-01' }]) {
    expect(() => validateTimeRangeOptions(param, true)).toThrow()
  }
})

it('projects exact local recurrence anchors through DST without dropping database microseconds', () => {
  expect(normalizeTime('2026-03-08T07:30:00.123456789Z', { format: 'local_datetime', timeZone: 'America/New_York' })).toBe('2026-03-08T03:30:00.123456789')
  expect(normalizeTime('2026-11-01T05:30:00.000001Z', { format: 'local_datetime', timeZone: 'America/New_York', offsetSeconds: 3600 })).toBe('2026-11-01T01:30:00.000001000')
  expect(() => normalizeTime('2026-03-08T07:30:00Z', { format: 'local_datetime', timeZone: 'America/New_York', floorSeconds: 60 })).toThrow()
})
