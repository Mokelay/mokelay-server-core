import {expect,it} from 'vitest'
import {datetimeDifference} from '../src/utils/processors/datetime-diff.js'
it('returns conservative whole seconds across explicit offsets and a daylight-saving transition',()=>{
 expect(datetimeDifference('2026-03-08T03:00:01-04:00','2026-03-08T01:59:59-05:00')).toBe(2)
 expect(datetimeDifference('2026-01-01T00:05:00.900Z','2026-01-01T00:00:01Z')).toBe(299)
 expect(datetimeDifference('2026-01-01T00:00:00Z','2026-01-01T00:00:00.001Z')).toBe(-1)
 expect(datetimeDifference(new Date('2026-01-01T00:05:00Z'),'2026-01-01 00:00:00')).toBe(300)
})
it('rejects missing and ambiguous timestamps',()=>{
 for(const value of [null,undefined,100,'2026-01-01','not-a-date','2026-02-30T12:00:00Z','2026-01-01T24:00:00Z',new Date(NaN)])expect(()=>datetimeDifference(value,'2026-01-01T00:00:00Z')).toThrow()
})
it('fixed UTC days preserve nanosecond expiration boundaries and floor negative intervals',()=>{
 const from='2026-01-01T00:00:00.123456789Z'
 expect(datetimeDifference('2026-01-02T00:00:00.123456788Z',from,'days')).toBe(0)
 expect(datetimeDifference('2026-01-02T00:00:00.123456789Z',from,'days')).toBe(1)
 expect(datetimeDifference('2026-01-01T00:00:00.123456788Z',from,'days')).toBe(-1)
 expect(datetimeDifference('2026-03-08T12:00:00-04:00','2026-03-07T12:00:00-05:00','days')).toBe(0)
 expect(datetimeDifference('2026-03-08T12:00:00-04:00','2026-03-07T12:00:00-05:00')).toBe(82800)
 expect(datetimeDifference('2026-11-01T12:00:00-05:00','2026-10-31T12:00:00-04:00','days')).toBe(1)
})

it('floors positive and negative sub-millisecond offsets precisely',()=>{
 const from='2026-01-01T00:00:00.123456789Z'
 expect(datetimeDifference('2026-01-01T00:00:00.125456788Z',from,'milliseconds')).toBe(1)
 expect(datetimeDifference('2026-01-01T00:00:00.123456788Z',from,'milliseconds')).toBe(-1)
 expect(datetimeDifference('2026-01-01T00:00:01.123456789Z',from,'milliseconds')).toBe(1000)
})
