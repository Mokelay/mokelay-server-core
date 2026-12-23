import { expect, it } from 'vitest'
import { sortArray } from '../src/utils/processors/array-sort.js'
it('sorts exact IDs, dates and Unicode stably with explicit null order without mutation',()=>{
 const input=[{id:'9007199254740993',at:null},{id:'9007199254740992',at:'2026-01-01T00:00:00Z'},{id:'1',at:'2026-01-01T01:00:00+01:00'}];
 expect(sortArray(input,[{pointer:'/at',type:'datetime',direction:'desc'},{pointer:'/id',type:'integer'}])).toEqual([input[2],input[1],input[0]])
 expect(input[0]!.id).toBe('9007199254740993');expect(sortArray(['é','a','a'],[{pointer:'',type:'string'}])).toEqual(['a','a','é'])
 for(const keys of [[{pointer:'/missing',type:'string'}],[{pointer:'/id',type:'number'}],[{pointer:'/__proto__',type:'string'}],[{pointer:'/id',type:'bad'}]])expect(()=>sortArray(input,keys)).toThrow()
 expect(()=>sortArray(Array(1001).fill('x'),[{pointer:'',type:'string'}])).toThrow()
})

import { flattenArray } from '../src/utils/processors/array-flatten.js'
it('flattens exactly one level with a bounded result',()=>{expect(flattenArray([[0,null],[],false,[[1]]])).toEqual([0,null,false,[1]]);expect(()=>flattenArray([Array(1000).fill(1),[2]])).toThrow();expect(()=>flattenArray(null)).toThrow()})

import { compareProcessor } from '../src/utils/processors/compare.js'
import { datetimeDifference } from '../src/utils/processors/datetime-diff.js'
it('preserves sub-millisecond ordering, exact offset ties and strict calendar boundaries',()=>{
 const input=[{at:'2030-01-01T00:00:00.123456Z',id:'2'},{at:'2030-01-01 08:00:00.123455+08',id:'1'},{at:'2030-01-01T00:00:00.123456001Z',id:'3'},{at:'2029-12-31T19:00:00.123456-05:00',id:'4'}]
 expect(sortArray(input,[{pointer:'/at',type:'datetime',direction:'desc'}])).toEqual([input[2],input[0],input[3],input[1]])
 const compare=(a:unknown,b:unknown,operator='eq')=>compareProcessor({value:a,params:[{type:'datetime',operator,value:b}],label:'timestamp'})
 expect(compare(input[0]!.at,input[3]!.at)).toBe(true);expect(compare(input[2]!.at,input[0]!.at,'gt')).toBe(true)
 expect(compare(new Date('2000-02-29T00:00:00Z'),'2000-02-29 00:00:00+00')).toBe(true)
 expect(compare('0099-01-01T00:00:00Z','0100-01-01T00:00:00Z','lt')).toBe(true)
 for(const at of ['2030-02-29T00:00:00Z','2030-04-31T00:00:00Z','2030-01-01T24:00:00Z','2030-01-01T00:00:60Z','2030-01-01T00:00:00+24:00','2030-01-01T00:00:00+00:60','2030-01-01T00:00:00.1234567890Z','2030-01-01T00:00:00','x'.repeat(100000)]){
  expect(()=>sortArray([{at}],[{pointer:'/at',type:'datetime'}])).toThrow();expect(()=>compare(at,input[0]!.at)).toThrow()
 }
})
it('floors whole-second differences only after exact timestamp subtraction',()=>{
 expect(datetimeDifference('2030-01-01T00:00:01.000001Z','2030-01-01T00:00:00.000999Z')).toBe(0)
 expect(datetimeDifference('2030-01-01T00:00:00.000001Z','2030-01-01T00:00:00.000999Z')).toBe(-1)
 expect(datetimeDifference('2030-01-01 08:00:01+08','2030-01-01 00:00:00')).toBe(1)
})
