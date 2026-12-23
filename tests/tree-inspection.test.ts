import {createExecutionContext} from '../src/utils/execution-context.js'
import {readFileSync} from 'node:fs'
import {expect,it,vi} from 'vitest'
import {checkJsonContract} from '../src/utils/json-contract.js'
import {inspectTree,patchTree,prepareTreeInspection,prepareTreePatch} from '../src/utils/processors/tree-inspection.js'
import {executeFragmentCommand} from '../src/utils/orchestration.js'
const fixture=(name:string)=>JSON.parse(readFileSync(new URL('./fixtures/'+name,import.meta.url),'utf8'))
const schema=fixture('messenger-content.schema.json'),rules=fixture('messenger-content-inspection.json'),patchRules=fixture('messenger-content-patch.json')
const oldId='10000000-0000-4000-8000-000000000001',newId='10000000-0000-4000-8000-000000000002'
function sample(){return{schema_version:1,blocks:[
 {node_id:'p1',type:'paragraph',children:[{node_id:'t1',type:'text',text:'甲😀'},{node_id:'l1',type:'link',url:'https://example.test/path',label:'链接'},{node_id:'m1',type:'mention',tenant_id:oldId,member_id:'member-public'},{node_id:'e1',type:'emoji',value:'🙂'}]},
 {node_id:'c1',type:'columns',ratio:'equal',columns:[{node_id:'s1',type:'stack',spacing:'normal',children:[{node_id:'i1',type:'image',attachment_id:oldId,alt:'图',caption:'说明'}]},{node_id:'s2',type:'stack',spacing:'compact',children:[{node_id:'r1',type:'resource_card',provider:'mokelay.tasks',resource:{kind:'task',resource_id:oldId,version:1}}]}]},
]}}
function inspect(value:unknown){checkJsonContract(value,schema);return inspectTree(value,rules)}
it('uses the existing shape Schema and returns only bounded, deterministic cross-node facts',()=>{
 const value=sample(),before=structuredClone(value),result=inspect(value)
 expect(result).toMatchObject({nodeCount:10,nodeDepth:3,textCodepoints:7,hasVisibleContent:true,textParts:['甲😀','链接','图','说明'],collections:{media:[{node_id:'i1',kind:'image',attachment_id:oldId}],mentions:[{node_id:'m1',tenant_id:oldId,member_id:'member-public'}],resources:[{node_id:'r1',provider:'mokelay.tasks',resource:{kind:'task',resource_id:oldId,version:1}}]}})
 expect(result.jsonBytes).toBe(Buffer.byteLength(JSON.stringify(value)));expect(value).toEqual(before)
 const permuted={blocks:value.blocks,schema_version:1};expect(inspect(permuted)).toEqual(result)
 expect(()=>inspect({...value,schema_version:2})).toThrow();expect(()=>inspect({...value,unknown:true})).toThrow()
})
it('counts Unicode codepoints rather than UTF16 units, and leaves empty-content rejection to explicit DSL facts',()=>{
 const text=(value:string)=>({schema_version:1,blocks:[{node_id:'p',type:'paragraph',children:[{node_id:'t',type:'text',text:value}]}]})
 expect(inspect(text('😀'.repeat(10000))).textCodepoints).toBe(10000)
 expect(()=>inspect(text('😀'.repeat(10001)))).toThrow()
 expect(inspect(text(' \n\t '))).toMatchObject({hasVisibleContent:false})
 expect(inspect({schema_version:1,blocks:[{node_id:'img',type:'image',attachment_id:oldId,alt:''}]})).toMatchObject({hasVisibleContent:true})
})
it('rejects duplicate nodes, 1001 nodes, ninth node-depth, eleven media and excess UTF8 bytes',()=>{
 const duplicate=sample();(duplicate.blocks[0] as any).children[1].node_id='t1';expect(()=>inspect(duplicate)).toThrow()
 const images=(count:number)=>({schema_version:1,blocks:Array.from({length:count},(_,i)=>({node_id:'img'+i,type:'image',attachment_id:oldId,alt:''}))})
 expect(inspect(images(10)).collections.media).toHaveLength(10);expect(()=>inspect(images(11))).toThrow()
 const nested=(count:number)=>{let node:any={node_id:'img',type:'image',attachment_id:oldId,alt:''};for(let i=0;i<count;i++)node={node_id:'s'+i,type:'stack',spacing:'normal',children:[node]};return{schema_version:1,blocks:[node]}}
 expect(inspect(nested(7)).nodeDepth).toBe(8);expect(()=>inspect(nested(8))).toThrow()
 expect(()=>inspectTree({nodes:Array.from({length:1001},(_,i)=>({node_id:'p'+i,type:'divider'}))},rules)).toThrow()
 expect(()=>inspect({schema_version:1,blocks:Array.from({length:1000},(_,i)=>({node_id:('n'+i).padEnd(64,'x'),type:'code',text:'',language:'x'.repeat(40)}))})).toThrow()
})
it('rejects script, credential, backslash and control-character URLs without ever fetching',()=>{
 for(const url of ['javascript:alert(1)','data:text/html,hi','https://user:pass@example.test','https://example.test/\nnext','https://example.test\\@other.test']){
  const value=sample();(value.blocks[0] as any).children[1].url=url;expect(()=>inspect(value)).toThrow()
 }
 const value=sample();(value.blocks[0] as any).children[1].url='https://example.test/路径?q=值#片段';expect(inspect(value).hasVisibleContent).toBe(true)
})
it('guards cloned scalar mappings by node, type, field and exact old value while preserving every layout field',()=>{
 const tree=sample(),before=structuredClone(tree),patch={nodeId:'i1',field:'attachment_id',before:oldId,after:newId}
 const output=patchTree({tree,patches:[patch]},patchRules) as any
 checkJsonContract(output,schema)
 const expected=structuredClone(before);(expected.blocks[1] as any).columns[0].children[0].attachment_id=newId
 expect(output).toEqual(expected);expect(tree).toEqual(before);expect(output).not.toBe(tree)
 for(const bad of [{...patch,before:newId},{...patch,nodeId:'missing'},{...patch,field:'node_id'},{...patch,after:{nested:'not scalar'}}])expect(()=>patchTree({tree,patches:[bad]},patchRules)).toThrow()
 expect(()=>patchTree({tree,patches:[patch,patch]},patchRules)).toThrow()
 expect(()=>patchTree({tree,patches:[patch,{...patch,nodeId:'missing'}]},patchRules)).toThrow();expect(tree).toEqual(before)
})
it('rejects accessors/cycles/static-config injection and rechecks candidate text/URL budgets',()=>{
 const getter=vi.fn(()=> 'secret'),tree=Object.defineProperty({},'blocks',{get:getter,enumerable:true});expect(()=>inspectTree(tree,rules)).toThrow();expect(getter).not.toHaveBeenCalled()
 const cycle:any={};cycle.self=cycle;expect(()=>inspectTree(cycle,rules)).toThrow()
 for(const patch of [{maxNodes:{template:'{{params.cap}}'}},{idKey:'__proto__'},{types:{text:{textKeys:['constructor']}}}])expect(()=>prepareTreeInspection({...rules,...patch})).toThrow()
 expect(()=>prepareTreeInspection({...rules,maxNodes:5000},1000)).toThrow()
 expect(()=>prepareTreePatch({...patchRules,fields:{image:['node_id']}})).toThrow()
 const rulesForLink={inspection:rules,fields:{link:['url']},maxPatches:1}
 expect(()=>patchTree({tree:sample(),patches:[{nodeId:'l1',field:'url',before:'https://example.test/path',after:'javascript:alert(1)'}]},rulesForLink)).toThrow()
})
it('runtime combines schema_check and tree inspection without replacing DSL authorization or binding facts',async()=>{
 const api={uuid:'content_facts',schemaVersion:2,module:'calc',fragment:true,params:[{key:'content',processors:[{processor:'schema_check',param:schema},{processor:'tree_inspect',param:rules}]}],blocks:[{uuid:'starter',nextBlock:null}],response:{facts:{template:'{{params.content}}'}}}
 const options={context:createExecutionContext({entrypoint:'internal'}),loadApiJson:async()=>api,limits:{maxItems:5000},resolveCapabilities:()=>({blocks:[],modules:['calc'],datasources:{}})}
 expect((await executeFragmentCommand({fragmentUuid:api.uuid,params:{content:sample()}},options)).data).toEqual({facts:inspect(sample())})
})

it('tree_reindex keeps resource identifiers and produces distinct deterministic IDs in isolated copies',async()=>{
 const api={uuid:'copy_tree',schemaVersion:2,module:'calc',fragment:true,params:[{key:'copy',processors:[{processor:'tree_reindex',param:rules},{processor:'schema_check',param:schema}]}],blocks:[{uuid:'starter',nextBlock:null}],response:{content:{template:'{{params.copy}}'}}}
 const options={context:createExecutionContext({entrypoint:'internal'}),loadApiJson:async()=>api,limits:{maxItems:1000},resolveCapabilities:()=>({blocks:[],modules:['calc'],datasources:{}})}
 const run=async(index:unknown,tree:unknown)=>(await executeFragmentCommand({fragmentUuid:api.uuid,params:{copy:{tree,index}}},options)).data as any
 const tree=sample(),original=structuredClone(tree)
 const first=(await run(0,tree)).content,second=(await run(1,tree)).content
 expect(tree).toEqual(original)
 expect(first).toEqual((await run(0,{blocks:tree.blocks,schema_version:1})).content)
 expect(first.blocks[1].columns[0].children[0]).toMatchObject({node_id:'n_0_7',attachment_id:oldId})
 expect(second.blocks[0].node_id).toBe('n_1_0')
 expect(inspect({schema_version:1,blocks:[...first.blocks,...second.blocks]}).nodeCount).toBe(20)
 for(const invalid of [-1,'0',0.5,1000])await expect(run(invalid,tree)).rejects.toThrow()
 await expect(run(0,{...tree,blocks:[...tree.blocks,...tree.blocks]})).rejects.toThrow()
 const compact={schema_version:1,blocks:[{node_id:'i',type:'image',attachment_id:oldId,alt:'art'}]}
 const {reindexTree}=await import('../src/utils/processors/tree-inspection.js')
 expect(()=>reindexTree({tree:compact,index:1},{...rules,maxBytes:Buffer.byteLength(JSON.stringify(compact))})).toThrow()
 expect(compact.blocks[0]!.node_id).toBe('i')
})

