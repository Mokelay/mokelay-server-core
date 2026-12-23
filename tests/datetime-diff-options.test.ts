import {expect,it} from 'vitest'
import {datetimeDifferenceOptions} from '../src/utils/processors/datetime-diff.js'
import {datetimeDiffProcessor} from '../src/utils/processors/datetime_diff.js'
it('retains the seconds default and accepts explicit fixed UTC units',async()=>{
 const from='2026-01-01T00:00:00Z',value='2026-01-03T00:00:00Z'
 expect(datetimeDifferenceOptions({from,unit:'milliseconds'})).toEqual({from,unit:'milliseconds'})
 expect(datetimeDifferenceOptions({from})).toEqual({from,unit:'seconds'})
 expect(await datetimeDiffProcessor({value,params:[{from}],label:'legacy'} as never)).toBe(172800)
 expect(await datetimeDiffProcessor({value,params:[{from,unit:'days'}],label:'retention'} as never)).toBe(2)
})
it('rejects invalid units and unknown options instead of silently selecting seconds',()=>{
 for(const options of [{from:'2026-01-01T00:00:00Z',unit:'weeks'},{from:0,unit:null},{unit:'days'},{from:0,timeZone:'UTC'},[]])expect(()=>datetimeDifferenceOptions(options)).toThrow()
})
