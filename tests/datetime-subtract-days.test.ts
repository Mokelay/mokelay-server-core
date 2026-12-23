import {expect,it} from 'vitest'
import {normalizeTime,validateDatetimeOptions} from '../src/utils/processors/normalized-time.js'
import {datetimeNormalizeProcessor} from '../src/utils/processors/datetime_normalize.js'
import {executeFragmentCommand} from '../src/utils/orchestration.js'
import {createExecutionContext} from '../src/utils/execution-context.js'

it('subtracts elapsed UTC days without losing microseconds or nanoseconds across leap and DST boundaries',()=>{
 expect(normalizeTime('2024-03-01T00:00:00.123456Z',{subtractDays:1,precision:'microsecond'})).toBe('2024-02-29T00:00:00.123456Z')
 expect(normalizeTime('2026-03-08T07:30:00.123456789Z',{subtractDays:1,precision:'nanosecond'})).toBe('2026-03-07T07:30:00.123456789Z')
 expect(normalizeTime('2026-03-08T07:30:00.123456789Z',{subtractDays:1,format:'local_datetime',timeZone:'America/New_York'})).toBe('2026-03-07T02:30:00.123456789')
 expect(normalizeTime('2026-11-01T06:30:00.000001Z',{subtractDays:1,precision:'microsecond'})).toBe('2026-10-31T06:30:00.000001Z')
 expect(normalizeTime('1969-12-31T23:59:59.999999999Z',{subtractDays:1,precision:'microsecond'})).toBe('1969-12-30T23:59:59.999999Z')
})
it('retains the default millisecond behavior, zero subtraction and floor-before-shift order',()=>{
 const input='2026-12-04 01:02:03.123456'
 expect(normalizeTime(input,{subtractDays:0})).toBe(normalizeTime(input))
 expect(normalizeTime(input,{subtractDays:1})).toBe('2026-12-03T01:02:03.123Z')
 expect(normalizeTime(input,{subtractDays:1,floorSeconds:60,precision:'microsecond'})).toBe('2026-12-03T01:02:00.000000Z')
 expect(normalizeTime(input,{offsetSeconds:-86400,precision:'microsecond'})).toBe(normalizeTime(input,{subtractDays:1,precision:'microsecond'}))
})
it('rejects ambiguous shifts, negative/fractional/string days and unsafe multiplication before conversion',()=>{
 for(const subtractDays of [-1,0.5,'1',NaN,Infinity,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER+1])expect(()=>validateDatetimeOptions({subtractDays})).toThrow()
 for(const offsetSeconds of [0,1,-1,{template:'{{params.seconds}}'}])expect(()=>validateDatetimeOptions({subtractDays:1,offsetSeconds},true)).toThrow(/不能同时/)
 expect(()=>validateDatetimeOptions({subtractDays:{template:'{{params.days}}'},precision:'microsecond'},true)).not.toThrow()
 expect(()=>validateDatetimeOptions({subtractDays:{template:'{{params.days}}'}})).toThrow()
 expect(()=>validateDatetimeOptions({subtractDays:Math.floor(Number.MAX_SAFE_INTEGER/86400)})).not.toThrow()
 expect(()=>validateDatetimeOptions({subtractDays:Math.floor(Number.MAX_SAFE_INTEGER/86400)+1})).toThrow()
})
it('rejects out-of-range output in both Date and Temporal paths instead of rounding or wrapping',()=>{
 for(const precision of ['millisecond','microsecond','nanosecond']){
  expect(()=>normalizeTime(new Date(-8640000000000000),{subtractDays:1,precision})).toThrow()
  expect(()=>normalizeTime(new Date(0),{subtractDays:100000001,precision})).toThrow()
 }
 expect(normalizeTime(new Date(0),{subtractDays:100000000})).toBe('-271821-04-20T00:00:00.000Z')
 expect(()=>datetimeNormalizeProcessor({value:'2026-01-01T00:00:00Z',params:[{subtractDays:-1}],label:'days'})).toThrow()
})
it('resolves a validated DSL days template and keeps the trusted database clock fraction',async()=>{
 const api={uuid:'datetime_days',schemaVersion:2,module:'calc',fragment:true,params:['at','days'],blocks:[{uuid:'starter',nextBlock:null}],response:{cutoff:{template:'{{params.at}}',processors:[{processor:'datetime_normalize',param:{subtractDays:{template:'{{params.days}}'},precision:'microsecond'}}]}}}
 const options={context:createExecutionContext({entrypoint:'internal'}),loadApiJson:async()=>api,resolveCapabilities:()=>({blocks:[],modules:['calc'],datasources:{}})}
 expect((await executeFragmentCommand({fragmentUuid:api.uuid,params:{at:'2026-12-04T03:02:01.000001Z',days:30}},options)).data).toEqual({cutoff:'2026-11-04T03:02:01.000001Z'})
 await expect(executeFragmentCommand({fragmentUuid:api.uuid,params:{at:'2026-12-04T03:02:01.000001Z',days:'30'}},options)).rejects.toMatchObject({data:{code:'PROCESSOR_INVALID_CONFIG'}})
})

it('supports elapsed minutes across DST, with exclusive shift fields and no precision loss',()=>{
 const source='2026-03-08T07:02:03.123456Z'
 expect(normalizeTime(source,{subtractMinutes:7,precision:'microsecond'})).toBe('2026-03-08T06:55:03.123456Z')
 expect(normalizeTime(source,{subtractMinutes:7,format:'local_datetime',timeZone:'America/New_York'})).toBe('2026-03-08T01:55:03.123456000')
 expect(normalizeTime(source,{subtractMinutes:0})).toBe(normalizeTime(source))
 for(const subtractMinutes of [-1,1.1,'1',Infinity,Number.MAX_SAFE_INTEGER])expect(()=>validateDatetimeOptions({subtractMinutes})).toThrow()
 for(const shifts of [{offsetSeconds:0},{subtractDays:0}])expect(()=>validateDatetimeOptions({...shifts,subtractMinutes:1})).toThrow()
 expect(()=>validateDatetimeOptions({subtractMinutes:{template:'{{params.minutes}}'}},true)).not.toThrow()
})
