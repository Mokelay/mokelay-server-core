import { it,expect } from 'vitest'
import { arrayHistogram } from '../src/utils/processors/array-histogram.js'
import { arrayHistogramProcessor } from '../src/utils/processors/array_histogram.js'
it('groups exact values without coercion or mutation',()=>{
 const value=Object.freeze({a:1,b:'a'})
 expect(arrayHistogram([value,'1',1,{b:'a',a:1}])).toEqual([
   {value,count:2,ratio:0.5},{value:'1',count:1,ratio:0.25},{value:1,count:1,ratio:0.25}])
 expect(arrayHistogram([])).toEqual([])
})
it('refuses holes, getters, oversized or non-JSON data before grouping',()=>{
 let calls=0
 for (const input of [[{get unsafe(){calls++;return 1}}],[NaN],[undefined],new Array(1),['a'.repeat(1048576)],Array(1001).fill(1)])
   expect(()=>arrayHistogram(input)).toThrow()
 expect(calls).toBe(0)
 expect(()=>arrayHistogramProcessor({value:[1,2],params:[],limits:{maxItems:1},label:'test'})).toThrow()
 expect(()=>arrayHistogramProcessor({value:[],params:[{}],label:'test'})).toThrow()
})
