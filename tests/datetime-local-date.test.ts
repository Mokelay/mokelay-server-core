import { expect, it } from 'vitest'
import { normalizeTime, validateDatetimeOptions } from '../src/utils/processors/normalized-time.js'
const local=(timeZone:string)=>({format:'local_date',timeZone})
it('uses civil dates at both sides of UTC midnight and across DST changes',()=>{
 expect(normalizeTime('2026-12-03T00:30:00Z',local('America/Los_Angeles'))).toBe('2026-12-02')
 expect(normalizeTime('2026-12-03T23:30:00Z',local('Pacific/Kiritimati'))).toBe('2026-12-04')
 for(const instant of ['2026-03-08T06:59:59Z','2026-03-08T07:00:00Z','2026-11-01T05:30:00Z','2026-11-01T06:30:00Z'])expect(normalizeTime(instant,local('America/New_York'))).toBe(instant.slice(0,10))
 expect(normalizeTime('2026-03-09T03:30:00Z',local('America/New_York'))).toBe('2026-03-08')
 expect(normalizeTime('2026-11-02T04:30:00Z',local('America/New_York'))).toBe('2026-11-01')
})
it('preserves UTC windows and rejects impossible dates, invalid zones and ambiguous configuration',()=>{
 expect(normalizeTime('2026-12-03 01:02:03.123456')).toBe('2026-12-03T01:02:03.123Z')
 expect(normalizeTime('1969-12-31T23:59:59.999999Z')).toBe('1969-12-31T23:59:59.999Z')
 expect(normalizeTime('2026-12-03T01:02:03Z',{floorSeconds:60,offsetSeconds:5})).toBe('2026-12-03T01:02:05.000Z')
 for(const value of ['2026-02-30T00:00:00Z','2026-01-01T25:00:00Z','not-a-date',new Date(NaN)])expect(()=>normalizeTime(value)).toThrow()
 for(const options of [local('+08:00'),local('Invalid/Zone'),{format:'local_date'}, {...local('Asia/Singapore'),floorSeconds:60},{timeZone:'UTC'}, {format:'local_date',timeZone:'UTC',extra:true}])expect(()=>validateDatetimeOptions(options)).toThrow()
 expect(()=>validateDatetimeOptions({format:'local_date',timeZone:{template:'{{params.timezone}}'}},true)).not.toThrow()
})

it('explicit UTC precision preserves fractional time through offsets, negative epochs and window floors',()=>{
 expect(normalizeTime('2026-03-08T13:00:00.123456Z',{offsetSeconds:-1800,precision:'microsecond'})).toBe('2026-03-08T12:30:00.123456Z')
 expect(normalizeTime('1969-12-31T23:59:59.999999999Z',{precision:'microsecond'})).toBe('1969-12-31T23:59:59.999999Z')
 expect(normalizeTime('1969-12-31T23:59:59.999999999Z',{offsetSeconds:1,precision:'nanosecond'})).toBe('1970-01-01T00:00:00.999999999Z')
 expect(normalizeTime('1969-12-31T23:59:59.999999999Z',{floorSeconds:60,offsetSeconds:1,precision:'microsecond'})).toBe('1969-12-31T23:59:01.000000Z')
 for(const options of [{precision:'invalid'},{format:'local_date',timeZone:'UTC',precision:'microsecond'},{format:'local_datetime',timeZone:'UTC',precision:'nanosecond'}])expect(()=>validateDatetimeOptions(options)).toThrow()
})
