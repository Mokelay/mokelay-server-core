import {expect,it,vi} from 'vitest'
import {uniqueByPointers,uniqueScalars} from '../src/utils/processors/array-unique.js'
import {flattenArray} from '../src/utils/processors/array-flatten.js'
import {arrayUniqueProcessor} from '../src/utils/processors/array_unique.js'
import {arrayFlattenProcessor} from '../src/utils/processors/array_flatten.js'
import {collectionArguments} from '../src/utils/processors/collection-budget.js'
import {prepareCollectionKeys} from '../src/utils/processors/collection-keys.js'
import {executeFragmentCommand} from '../src/utils/orchestration.js'
import {createExecutionContext} from '../src/utils/execution-context.js'

it('stable compound keys preserve the first complete object, types, escaped pointers and exact int64 text without collisions',()=>{
 const rows=Object.freeze([
  Object.freeze({tenant:'a:b',member:'c',label:'first'}),
  Object.freeze({tenant:'a',member:'b:c',label:'distinct tuple'}),
  Object.freeze({tenant:'a:b',member:'c',label:'duplicate'}),
  Object.freeze({tenant:1,member:'9007199254740993',label:'number'}),
  Object.freeze({tenant:'1',member:'9007199254740993',label:'string'}),
  Object.freeze({tenant:'1',member:'9007199254740994',label:'adjacent exact int64'}),
  Object.freeze({tenant:null,member:false,label:'null and false'}),
 ])
 const output=uniqueByPointers(rows,['/tenant','/member'])
 expect(output).toEqual([rows[0],rows[1],...rows.slice(3)]);expect(output[0]).toBe(rows[0]);expect(rows).toHaveLength(7)
 const escaped=[{'a/b':{'~key':1},payload:'kept'},{'a/b':{'~key':1},payload:'duplicate'}]
 expect(uniqueByPointers(escaped,['/a~1b/~0key'])).toEqual([escaped[0]])
 expect(uniqueScalars([1,'1',false,null,-0,0,1])).toEqual([1,'1',false,null,0])
 expect(()=>uniqueScalars([{id:'1'}])).toThrow()
})
it('missing, inherited, container-valued keys, accessors and prototype paths fail without executing user code',()=>{
 const getter=vi.fn(()=> 'unsafe'),toJSON=vi.fn(()=>({id:'x'}))
 const keyAccessor=Object.defineProperty({safe:'x'},'id',{get:getter,enumerable:true})
 const otherAccessor=Object.defineProperty({id:'x'},'unused',{get:getter,enumerable:true})
 const indexAccessor=Object.defineProperty([],0,{get:getter,enumerable:true});indexAccessor.length=1
 const values:unknown[]=[{}, {id:undefined},{id:[]},{id:{}},Object.create({id:'inherited'}),keyAccessor,otherAccessor,{id:'x',toJSON},JSON.parse('{"id":"x","__proto__":{"danger":true}}')]
 for(const item of values)expect(()=>uniqueByPointers([item],['/id'])).toThrow()
 expect(()=>uniqueByPointers(indexAccessor,[''])).toThrow()
 for(const key of ['/__proto__/id','/constructor','/prototype','/x/~2bad','id'])expect(()=>prepareCollectionKeys([key])).toThrow()
 for(const keys of [[],['/id','/id'],Array.from({length:9},(_,i)=>'/id'+i),[{template:'{{params.key}}'}]])expect(()=>collectionArguments('array_unique',[{keyPointers:keys,maxItems:5000}],5000)).toThrow()
 expect(getter).not.toHaveBeenCalled();expect(toJSON).not.toHaveBeenCalled()
})
it('keyed collections retain their 1MiB, 100000-node and 64-depth budgets',()=>{
 expect(()=>uniqueByPointers([{id:'1',body:'x'.repeat(1024*1024)}],['/id'])).toThrow()
 let deep:unknown={id:'end'};for(let i=0;i<65;i++)deep={next:deep}
 expect(()=>uniqueByPointers([{id:'1',deep}],['/id'])).toThrow()
 const cyclic:{id:string,self?:unknown}={id:'1'};cyclic.self=cyclic
 expect(()=>uniqueByPointers([cyclic],['/id'])).toThrow()
 const many=Array.from({length:10000},(_,i)=>({id:String(i),children:Array.from({length:10},()=>null)}))
 expect(()=>uniqueByPointers(many,['/id'],10000)).toThrow()
})
it('one-level flatten accepts 5000 source facts, preserves nested arrays, and rejects overflow before any deduplication',async()=>{
 const actor={tenant_id:'1',member_id:'9007199254740993'},members=Array.from({length:4999},(_,i)=>({tenant_id:'1',member_id:(9007199254740994n+BigInt(i)).toString()}))
 const flat=await arrayFlattenProcessor({value:[[actor],members],params:[{maxItems:5000}],limits:{maxItems:5000},label:'sources'})
 expect(flat).toEqual([actor,...members]);expect((flat as unknown[])[0]).toBe(actor)
 const unique=await arrayUniqueProcessor({value:flat,params:[{keyPointers:['/tenant_id','/member_id'],maxItems:5000}],limits:{maxItems:5000},label:'sources'})
 expect(unique).toHaveLength(5000)
 expect(flattenArray([[1,[2]],3])).toEqual([1,[2],3])
 expect(()=>flattenArray([[actor],...Array.from({length:5000},()=>[actor])],5000)).toThrow()
 expect(()=>flattenArray([[actor],Array.from({length:5000},()=>actor)],5000)).toThrow()
 expect(()=>flattenArray([Array.from({length:1001},()=>0)])).toThrow()
 expect(()=>arrayFlattenProcessor({value:[],params:[{maxItems:5000}],limits:{maxItems:1000},label:'sources'})).toThrow()
 const sparse=new Array(1);expect(()=>flattenArray([sparse])).toThrow()
 const access=vi.fn(()=>[1]);const arr=Object.defineProperty([],0,{enumerable:true,get:access});arr.length=1
 expect(()=>flattenArray(arr)).toThrow();expect(access).not.toHaveBeenCalled()
})
it('actual orchestration shares static key and flatten budgets rather than accepting client-selected keys',async()=>{
 const api={uuid:'keyed_collections',schemaVersion:2,module:'calc',fragment:true,params:['groups'],blocks:[{uuid:'starter',nextBlock:null}],response:{rows:{template:'{{params.groups}}',processors:[{processor:'array_flatten',param:{maxItems:5000}},{processor:'array_unique',param:{maxItems:5000,keyPointers:['/tenant_id','/member_id']}}]}}}
 const options={context:createExecutionContext({entrypoint:'internal'}),loadApiJson:async()=>api,limits:{maxItems:5000},resolveCapabilities:()=>({blocks:[],modules:['calc'],datasources:{}})}
 const result=await executeFragmentCommand({fragmentUuid:api.uuid,params:{groups:[[{tenant_id:'1',member_id:'2',name:'first'}],[{tenant_id:'1',member_id:'2',name:'second'},{tenant_id:'2',member_id:'2',name:'other tenant'}]]}},options)
 expect(result.data).toEqual({rows:[{tenant_id:'1',member_id:'2',name:'first'},{tenant_id:'2',member_id:'2',name:'other tenant'}]})
})
