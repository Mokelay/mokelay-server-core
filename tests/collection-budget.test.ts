import {expect,it} from 'vitest'
import {collectionArguments,resolveCollectionItems} from '../src/utils/processors/collection-budget.js'
import {arrayUniqueProcessor} from '../src/utils/processors/array_unique.js'
import {arrayMapProcessor} from '../src/utils/processors/array_map.js'
import {arraySortProcessor} from '../src/utils/processors/array_sort.js'
import {arrayFilterProcessor} from '../src/utils/processors/array_filter.js'
import {executeFragmentCommand} from '../src/utils/orchestration.js'
import {createExecutionContext} from '../src/utils/execution-context.js'
const ids=Array.from({length:5000},(_,i)=>(9007199254740993n+BigInt(i)).toString())
it('5000 exact integer identities survive map, deduplication, numeric sorting and filter without truncation',async()=>{
 const rows=ids.map((id,i)=>({id,active:i%2===0})),host={maxItems:5000},label='collection'
 const projected=await arrayMapProcessor({value:rows,params:[{projection:'/id',maxItems:5000}],limits:host,label})
 expect(projected).toEqual(ids)
 const unique=await arrayUniqueProcessor({value:projected,params:[{maxItems:5000}],limits:host,label})
 expect(unique).toEqual(ids)
 const sorted=await arraySortProcessor({value:unique,params:[{keys:[{pointer:'',type:'integer',direction:'desc'}],maxItems:5000}],limits:host,label})
 expect(sorted).toEqual([...ids].reverse())
 const filtered=await arrayFilterProcessor({value:rows,params:[{type:'object',properties:{active:{const:true}}},{maxItems:5000}],limits:host,label})
 expect(filtered).toEqual(rows.filter(row=>row.active));expect(rows).toEqual(ids.map((id,i)=>({id,active:i%2===0})))
})
it('default 1000 cap remains even when the host permits more, and an explicit cap cannot exceed host or hard budget',()=>{
 expect(resolveCollectionItems(undefined,5000)).toBe(1000);expect(resolveCollectionItems(undefined,50)).toBe(50)
 for(const[maxItems,host]of [[5001,5000],[10001,20000],[0,5000],[-1,5000],[1.1,5000],[NaN,5000]])expect(()=>resolveCollectionItems(maxItems,host)).toThrow()
 expect(()=>collectionArguments('array_unique',[{maxItems:5000}])).toThrow()
 expect(()=>collectionArguments('array_unique',[{maxItems:{template:'{{params.max}}'}}],5000)).toThrow()
})
it.each([
 ['array_unique',arrayUniqueProcessor,[]],
 ['array_map',arrayMapProcessor,['']],
 ['array_sort',arraySortProcessor,[{keys:[{pointer:'',type:'integer'}]}]],
 ['array_filter',arrayFilterProcessor,[{type:'string'}]],
]as const)('%s old parameter form remains limited to 1000 input elements, without dropping tails',async(_name,processor,params)=>{
 expect(()=>processor({value:ids.slice(0,1001),params:[...params],limits:{maxItems:5000},label:'large'})).toThrow()
 expect(await processor({value:ids.slice(0,1000),params:[...params],label:'old'})).toHaveLength(1000)
})
it('filter Schema maxItems remains an element constraint, not a processor item budget',async()=>{
 const value=[[1],[1,2],[]],schema={type:'array',maxItems:1}
 expect(await arrayFilterProcessor({value,params:[schema,{maxItems:5000}],limits:{maxItems:5000},label:'nested'})).toEqual([[1],[]])
})
it('larger item budgets preserve the unique 1MiB and projection 2MiB byte budgets',()=>{
 expect(()=>arrayUniqueProcessor({value:Array.from({length:1500},()=> 'x'.repeat(1024)),params:[{maxItems:5000}],limits:{maxItems:5000},label:'bytes'})).toThrow()
 expect(()=>arrayMapProcessor({value:Array.from({length:5000},()=>({text:'x'.repeat(600)})),params:[{projection:'/text',maxItems:5000}],limits:{maxItems:5000},label:'bytes'})).toThrow()
})
async function run(processor:unknown,maxItems=5000,config:unknown={}){
 const api={uuid:'collection_budget',schemaVersion:2,module:'calc',fragment:true,params:['items','config'],blocks:[{uuid:'starter',nextBlock:null}],response:{result:{template:'{{params.items}}',processors:[processor]}}}
 return executeFragmentCommand({fragmentUuid:api.uuid,params:{items:ids,config}},{context:createExecutionContext({entrypoint:'internal'}),loadApiJson:async()=>api,limits:{maxItems},resolveCapabilities:()=>({blocks:[],modules:['calc'],datasources:{}})})
}
it('real orchestration supplies trusted host limits and rejects a template-created larger node budget',async()=>{
 const result=await run({processor:'array_map',param:{projection:'',maxItems:5000}})
 expect(result.data).toEqual({result:ids})
 await expect(run({processor:'array_map',param:{projection:'',maxItems:5000}},1000)).rejects.toMatchObject({data:{code:'PROCESSOR_INVALID_CONFIG'}})
 await expect(run({processor:'array_map',param:{template:'{{params.config}}'}},5000,{projection:'',maxItems:5000})).rejects.toMatchObject({data:{code:'PROCESSOR_INVALID_CONFIG'}})
})
it('a legacy whole-sort-options template stays supported at its original default node budget',async()=>{
 const api={uuid:'collection_sort_legacy',schemaVersion:2,module:'calc',fragment:true,params:['items','sorting'],blocks:[{uuid:'starter',nextBlock:null}],response:{result:{template:'{{params.items}}',processors:[{processor:'array_sort',param:{template:'{{params.sorting}}'}}]}}}
 const opts={context:createExecutionContext({entrypoint:'internal'}),loadApiJson:async()=>api,limits:{maxItems:5000},resolveCapabilities:()=>({blocks:[],modules:['calc'],datasources:{}})}
 const input={fragmentUuid:api.uuid,params:{items:['9007199254740994','9007199254740993'],sorting:{keys:[{pointer:'',type:'integer'}]}}}
 expect((await executeFragmentCommand(input,opts)).data).toEqual({result:['9007199254740993','9007199254740994']})
 await expect(executeFragmentCommand({...input,params:{...input.params,sorting:{...input.params.sorting,maxItems:5000}}},opts)).rejects.toMatchObject({data:{code:'PROCESSOR_INVALID_CONFIG'}})
})
