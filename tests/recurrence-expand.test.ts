import { expect, it } from 'vitest'
import { expandRecurrence, validateRecurrenceOptions } from '../src/utils/processors/recurrence-engine.js'

const daily = { anchor: '2026-03-07T02:30:00', timeZone: 'America/New_York', frequency: 'daily', interval: 1 }
const skip = { invalidDay: 'skip' as const }
it('preserves local intent through a DST gap and chooses the earlier repeated hour', () => {
  const spring = expandRecurrence({ ...daily, count: 3 }, skip)
  expect(spring.items.map(i => [i.local, i.instant])).toEqual([
    ['2026-03-07T02:30:00', '2026-03-07T07:30:00Z'],
    ['2026-03-08T02:30:00', '2026-03-08T07:30:00Z'],
    ['2026-03-09T02:30:00', '2026-03-09T06:30:00Z'],
  ])
  expect(spring.exhausted).toBe(true)
  const fall = expandRecurrence({ ...daily, anchor: '2026-10-31T01:30:00', count: 3 }, skip)
  expect(fall.items.map(i => i.instant)).toEqual(['2026-10-31T05:30:00Z', '2026-11-01T05:30:00Z', '2026-11-02T06:30:00Z'])
})
it('uses original monthly anchors for both skipped dates and month-end clamping', () => {
  const rule = Object.freeze({ ...daily, anchor: '2026-01-31', frequency: 'monthly', count: 4 })
  expect(expandRecurrence(rule, skip).items.map(i => i.date)).toEqual(['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31'])
  expect(expandRecurrence(rule, { invalidDay: 'constrain' }).items.map(i => i.date)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'])
})
it('counts valid leap-day instances and honors inclusive end dates', () => {
  const rule = { ...daily, anchor: '2024-02-29', frequency: 'yearly', count: 3 }
  expect(expandRecurrence(rule, skip).items.map(i => [i.ordinal, i.date])).toEqual([[1, '2024-02-29'], [2, '2028-02-29'], [3, '2032-02-29']])
  expect(expandRecurrence({ ...rule, until: '2028-02-29' }, skip).items.map(i => i.date)).toEqual(['2024-02-29', '2028-02-29'])
  expect(expandRecurrence(rule, { invalidDay: 'constrain' }).items.map(i => i.date)).toEqual(['2024-02-29', '2025-02-28', '2026-02-28'])
})
it('expands ISO weekdays with Monday week origins and interval boundaries', () => {
  const rule = { ...daily, anchor: '2026-01-07', frequency: 'weekly', weekdays: [5, 1], interval: 2, count: 4 }
  expect(expandRecurrence(rule, skip).items.map(i => i.date)).toEqual(['2026-01-09', '2026-01-19', '2026-01-23', '2026-02-02'])
})
it('computes nth/last weekdays without changing the monthly phase', () => {
  const rule = { ...daily, anchor: '2026-01-01', frequency: 'monthly', count: 3 }
  expect(expandRecurrence({ ...rule, nthWeekday: { nth: -1, weekday: 5 } }, skip).items.map(i => i.date)).toEqual(['2026-01-30', '2026-02-27', '2026-03-27'])
  expect(expandRecurrence({ ...rule, nthWeekday: { nth: 2, weekday: 1 } }, skip).items.map(i => i.date)).toEqual(['2026-01-12', '2026-02-09', '2026-03-09'])
})
it('treats all-day windows as civil dates and timed windows as precise instants', () => {
  const dates = expandRecurrence({ ...daily, anchor: '2026-03-08', count: 3 }, { ...skip, from: '2026-03-09', to: '2026-03-10' })
  expect(dates.items).toEqual([{ ordinal: 2, date: '2026-03-09', local: '2026-03-09', instant: '2026-03-09T04:00:00Z' }])
  const points = expandRecurrence({ ...daily, count: 3 }, { ...skip, from: '2026-03-07T07:30:00.000000001Z', to: '2026-03-09T06:30:00Z' })
  expect(points.items.map(i => i.ordinal)).toEqual([2])
  for (const [rule, options] of [[daily, { ...skip, from: '2026-03-08' }], [{ ...daily, anchor: '2026-03-08' }, { ...skip, from: '2026-03-08T00:00:00Z' }]]) expect(() => expandRecurrence(rule, options)).toThrow()
})
it('returns resumable progress when a scan produces no visible items', () => {
  const rule = { ...daily, anchor: '2026-01-01', count: 10 }
  const opts = { ...skip, from: '2026-01-06', maxPeriods: 2, limit: 2 }
  const first = expandRecurrence(rule, opts)
  expect(first).toMatchObject({ items: [], exhausted: false, scannedPeriods: 2, nextCursor: { period: 2, ordinal: 2 } })
  let page = first
  const items = [...page.items]
  for (let n = 0; !page.exhausted && n < 10; n++) { page = expandRecurrence(rule, { ...opts, cursor: page.nextCursor }); items.push(...page.items) }
  expect(page.exhausted).toBe(true)
  expect(items.map(i => i.ordinal)).toEqual([6, 7, 8, 9, 10])
  expect(() => expandRecurrence({ ...rule, interval: 2 }, { ...opts, cursor: first.nextCursor })).toThrow(/游标/)
  expect(() => expandRecurrence(rule, { ...opts, from: '2026-01-05', cursor: first.nextCursor })).toThrow(/游标/)
})
it('resumes within a week without duplicates and permits a different output budget', () => {
  const rule = { ...daily, anchor: '2026-01-05', frequency: 'weekly', weekdays: [1, 3, 5], count: 7 }
  const a = expandRecurrence(rule, { ...skip, limit: 2 })
  const b = expandRecurrence(rule, { ...skip, limit: 5, cursor: a.nextCursor })
  expect([...a.items, ...b.items].map(i => i.date)).toEqual(['2026-01-05', '2026-01-07', '2026-01-09', '2026-01-12', '2026-01-14', '2026-01-16', '2026-01-19'])
  expect(b.exhausted).toBe(true)
})
it('ends at supported civil-year boundaries without rollover or numeric precision loss', () => {
  expect(expandRecurrence({ ...daily, anchor: '9999-12-31', timeZone: 'UTC' }, skip).items.map(i => i.date)).toEqual(['9999-12-31'])
  expect(expandRecurrence({ ...daily, anchor: '0001-01-01', timeZone: 'UTC', count: 1 }, skip).items[0].instant).toBe('0001-01-01T00:00:00Z')
})
it('rejects invalid dates, rules and windows without mutating candidates', () => {
  for (const rule of [null, {}, { ...daily, extra: 1 }, { ...daily, anchor: '2026-02-30' }, { ...daily, anchor: '2026-02-28T23:59:60' }, { ...daily, timeZone: '+08:00' }, { ...daily, timeZone: 'No/Zone' }, { ...daily, interval: 0 }, { ...daily, count: 2147483648 }, { ...daily, frequency: 'weekly', weekdays: [1, 1] }, { ...daily, frequency: 'monthly', monthDay: 3, nthWeekday: { nth: 2, weekday: 1 } }]) expect(() => expandRecurrence(rule, skip)).toThrow()
  expect(() => expandRecurrence(daily, { ...skip, from: '2026-01-01T00:00:00Z', to: '2025-01-01T00:00:00Z' })).toThrow()
})
it('keeps work/output budgets literal and distinguishes invalid configuration from unfinished work', () => {
  for (const option of [null, {}, { ...skip, limit: 1001 }, { ...skip, maxPeriods: 2001 }, { ...skip, maxPeriods: { template: '{{params.budget}}' } }, { ...skip, cursor: { period: -1 } }, { ...skip, from: '2026-02-30' }, { ...skip, extra: true }]) expect(() => validateRecurrenceOptions(option, true)).toThrow()
  expect(() => validateRecurrenceOptions({ ...skip, from: { template: '{{params.from}}' }, cursor: { template: '{{params.cursor}}' } }, true)).not.toThrow()
  const page = expandRecurrence({ ...daily, anchor: '2000-01-01', count: 2001 }, { ...skip, from: '2010-01-01', maxPeriods: 2000 })
  expect(page).toMatchObject({ items: [], exhausted: false, scannedPeriods: 2000, nextCursor: { period: 2000 } })
})

it('retains minute and fractional local anchor precision for durable original keys',()=>{
 expect(expandRecurrence({...daily,anchor:'2026-03-07T02:30',count:1},skip).items[0]).toMatchObject({local:'2026-03-07T02:30',instant:'2026-03-07T07:30:00Z'});
 expect(expandRecurrence({...daily,anchor:'2026-03-07T02:30:00.100',count:1},skip).items[0]).toMatchObject({local:'2026-03-07T02:30:00.100',instant:'2026-03-07T07:30:00.1Z'});
});

it('uses actual timed durations and civil-day spans across DST without admitting an exact end boundary',()=>{
 const timed=expandRecurrence({...daily,count:2,durationSeconds:3600},{...skip,from:'2026-03-07T08:30:00Z'});
 expect(timed.items.map(i=>[i.ordinal,i.instant,i.endInstant])).toEqual([[2,'2026-03-08T07:30:00Z','2026-03-08T08:30:00Z']]);
 const dates=expandRecurrence({...daily,anchor:'2026-03-08',count:2,spanDays:1},{...skip,from:'2026-03-09',to:'2026-03-10'});
 expect(dates.items.map(i=>[i.date,i.endDate,i.instant,i.endInstant])).toEqual([['2026-03-09','2026-03-10','2026-03-09T04:00:00Z','2026-03-10T04:00:00Z']]);
 const gap=expandRecurrence({...daily,anchor:'2026-03-08',count:1,spanDays:1},skip).items[0];expect(gap.instant).toBe('2026-03-08T05:00:00Z');expect(gap.endInstant).toBe('2026-03-09T04:00:00Z');
 for(const rule of [{...daily,spanDays:1},{...daily,anchor:'2026-03-08',durationSeconds:3600},{...daily,durationSeconds:0},{...daily,anchor:'9999-12-31',spanDays:1}])expect(()=>expandRecurrence(rule,skip)).toThrow();
});

it('seeks simple clamped rules across centuries with bounded work and original absolute ordinals', () => {
  const page = expandRecurrence({ ...daily, anchor: '0001-01-31', frequency: 'monthly' },
    { invalidDay: 'constrain', from: '2026-02-01', limit: 2, maxPeriods: 4 })
  expect(page.items.map(i => [i.date, i.ordinal])).toEqual([['2026-02-28', 24302], ['2026-03-31', 24303]])
  expect(page.scannedPeriods).toBeLessThanOrEqual(4)
  const next = expandRecurrence({ ...daily, anchor: '0001-01-31', frequency: 'monthly' },
    { invalidDay: 'constrain', from: '2026-02-01', cursor: page.nextCursor, limit: 1, maxPeriods: 1 })
  expect(next.items.map(i => [i.date, i.ordinal])).toEqual([['2026-04-30', 24304]])
  expect(expandRecurrence({ ...daily, anchor: '0001-01-31', frequency: 'monthly', count: 100 },
    { invalidDay: 'constrain', from: '2026-02-01', maxPeriods: 4 })).toMatchObject({ items: [], exhausted: true })
})

it('seeking matches sequential expansion at DST, leap days and interval boundaries', () => {
  for (const rule of [
    { ...daily, anchor: '2024-02-29T02:30:00', frequency: 'daily', interval: 7 },
    { ...daily, anchor: '2024-02-29T02:30:00', frequency: 'weekly', interval: 3 },
    { ...daily, anchor: '2024-01-31T02:30:00', frequency: 'monthly', interval: 2 },
    { ...daily, anchor: '2020-02-29T02:30:00', frequency: 'yearly', interval: 1 },
  ]) {
    const whole = expandRecurrence(rule, { invalidDay: 'constrain', limit: 500, maxPeriods: 500 }).items
    for (const from of ['2026-03-08T07:00:00Z', '2026-11-01T05:30:00Z']) {
      const expected = whole.filter(i => Date.parse(i.instant) >= Date.parse(from)).slice(0, 2)
      const seek = expandRecurrence(rule, { invalidDay: 'constrain', from, limit: 2, maxPeriods: 4 })
      expect(seek.items).toEqual(expected)
      expect(seek.scannedPeriods).toBeLessThanOrEqual(4)
    }
  }
})

it('does not fast-forward overlapping spans or multi-candidate/skip rules', () => {
  const span = expandRecurrence({ ...daily, anchor: '2020-01-01', spanDays: 4000 },
    { invalidDay: 'constrain', from: '2026-01-01', maxPeriods: 1 })
  expect(span.items[0]).toMatchObject({ ordinal: 1, date: '2020-01-01' })
  const multiple = expandRecurrence({ ...daily, anchor: '2020-01-01', frequency: 'weekly', weekdays: [1, 3] },
    { invalidDay: 'constrain', from: '2026-01-01', maxPeriods: 1 })
  expect(multiple).toMatchObject({ items: [], exhausted: false, nextCursor: { period: 1, ordinal: 1 } })
})
