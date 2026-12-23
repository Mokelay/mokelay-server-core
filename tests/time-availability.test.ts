import {expect,it} from 'vitest'
import {timeAvailability} from '../src/utils/processors/time-availability.js'
const timezone='America/New_York'
const window={operation:'window',timezone,start_at:'2026-03-08',end_at:'2026-03-09'}
const span=(start_at:string,end_at:string)=>({start_at,end_at})
it('expands civil Sundays and handles both sides of daylight saving time',()=>{
 expect(timeAvailability({...window,weekly:[{weekday:7,start:'01:00',end:'04:00'}]})).toMatchObject({
   ...span('2026-03-08T05:00:00Z','2026-03-09T04:00:00Z'),open:false,
   working_hours:[span('2026-03-08T06:00:00Z','2026-03-08T08:00:00Z')]})
 expect(timeAvailability({...window,weekly:[{weekday:7,start:'02:05',end:'02:30'}]})).toMatchObject({working_hours:[]})
 expect(timeAvailability({...window,start_at:'2026-11-01',end_at:'2026-11-02',weekly:[{weekday:7,start:'01:15',end:'01:45'}]}))
    .toMatchObject({working_hours:[span('2026-11-01T05:15:00Z','2026-11-01T06:45:00Z')]})
})
it('merges adjacent spans after clipping and protects nanosecond gaps',()=>{
 const request={...window,busy:[span('2026-03-08T05:20:00Z','2026-03-08T06:00:00Z'),
   span('2026-03-08T04:59:59Z','2026-03-08T05:20:00Z'),span('2026-03-08T06:00:00.000000001Z','2026-03-08T06:00:01Z')]}
 expect(timeAvailability(request)).toMatchObject({free:false,blocks:[span('2026-03-08T05:00:00Z','2026-03-08T06:00:00Z'),request.busy[2]]})
})
it('finds ordered required slots and annotates optional conflicts without blocking them',()=>{
 const common={operation:'slots',timezone:'UTC',duration_minutes:30,...span('2026-12-18T09:01:00Z','2026-12-18T11:00:00Z')}
 const busy=span('2026-12-18T09:30:00Z','2026-12-18T10:00:00Z')
 const first=span('2026-12-18T10:00:00Z','2026-12-18T10:30:00Z')
 expect(timeAvailability({...common,required:[{blocks:[busy]},{}],optional:[{blocks:[first]},{}],limit:2})).toEqual({slots:[
  {...first,conflicts:[0]},{...span('2026-12-18T10:15:00Z','2026-12-18T10:45:00Z'),conflicts:[0]}]})
 expect(timeAvailability({...common,required:[{unknown:true}]})).toEqual({slots:[]})
})
it('rejects invalid or excessive intervals and overlapping opening windows',()=>{
 const period={weekday:2,start:'09:00',end:'17:00'}
 for(const patch of [{timezone:'+06:00'},{weekly:[period,period]},{end_at:'2027-01-01'},{busy:[{}]},{weekly:[{...period,start:'27:00'}]},
     {operation:'slots',required:Array(201).fill({})},{operation:'slots',duration_minutes:1,step_minutes:0,required:[{}]}])
   expect(()=>timeAvailability({...window,...patch})).toThrow()
})
