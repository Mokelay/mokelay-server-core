import {describe,expect,it} from 'vitest'
import * as Y from 'yjs'
import {randomUUID} from 'node:crypto'
import {crdtMergeProcessor as merge} from '../src/utils/processors/crdt_merge.js'
import {crdtResetProcessor as reset} from '../src/utils/processors/crdt_reset.js'
import {crdtDiffProcessor as diff} from '../src/utils/processors/crdt_diff.js'
import {binaryCodecProcessor as codec} from '../src/utils/processors/binary_codec.js'
const label='request'
const arg=(value:unknown,...params:unknown[])=>({value,params,label})
const b64=(data:Uint8Array)=>Buffer.from(data).toString('base64')
const row={type:'paragraph',id:randomUUID(),text:'你好'}
const initial={schema_version:1,blocks:[row]}
const update=(fn:(doc:Y.Doc)=>void)=>{
  const d=new Y.Doc()
  fn(d)
  return b64(Y.encodeStateAsUpdate(d))
}
describe('Yjs updateV1 candidate processing',()=>{
 it('roundtrips a snapshot, merges concurrent authors, replays, and computes a difference',async()=>{
   const state:any=await reset(arg(initial))
   const payload=update(d=>d.getArray('blocks').push([{type:'todo',id:randomUUID(),text:'task',checked:false}]))
   const candidate:any=await merge(arg({state_data:state.state_data,payload}))
   const again:any=await merge(arg({state_data:candidate.state_data,payload}))
   expect(candidate.block_count).toBe(2);expect(again).toEqual(candidate)
   expect(candidate.body_bytes).toBe(Buffer.byteLength(JSON.stringify(candidate.render_json)))
   const difference:any=await diff(arg({state_data:again.state_data,state_vector:state.state_vector}))
   const client=new Y.Doc()
   Y.applyUpdate(client,Buffer.from(state.state_data,'base64'))
   Y.applyUpdate(client,Buffer.from(difference.state_update,'base64'))
   expect(client.getArray('blocks').toJSON()).toEqual(candidate.render_json.blocks)
   expect(b64(Y.encodeStateVector(client))).toBe(difference.state_vector)
 })
 it('remaps copied files and regenerates block identities',async()=>{
   const from=randomUUID(),to=randomUUID()
   const raw={schema_version:1,blocks:[{type:'image',id:randomUUID(),binding_id:from}]}
   const result:any=await reset(arg(raw,{regenerate:true,mapping:[{from,to}]}))
   expect(result.binding_ids).toEqual([to]);expect(result.block_ids).not.toContain(raw.blocks[0]!.id)
   await expect(reset(arg(raw,{regenerate:true}))).rejects.toThrow()
 })
 it('rejects unsupported roots, trailing bytes, malformed base64, raw HTML, pending deltas, and size violations',async()=>{
   const d=new Y.Doc()
   const list=d.getArray('blocks')
   list.push([row])
   const vector=Y.encodeStateVector(d)
   list.push([{...row,id:randomUUID()}])
   const pending=b64(Y.encodeStateAsUpdate(d,vector))
   for(const payload of [update(d=>d.getMap('owner').set('viewer',1)),pending,'AAAA','AAA','-11=',b64(new Uint8Array(262145))]){
     await expect(merge(arg({state_data:'AAA=',payload}))).rejects.toThrow()
   }
   for(const blocks of [[row,row],[{...row,acl:'owner'}],[{...row,text:'<script>1</script>'}],[{...row,text:'javascript:1'}],
     Array.from({length:11},()=>({...row,id:randomUUID(),text:'x'.repeat(200000)}))]){
     await expect(reset(arg({schema_version:1,blocks}))).rejects.toThrow()
   }
   expect((await reset(arg(initial)) as any).render_json).toEqual(initial)
 })
 it('accepts canonical padded Base64 and explicit budgets only',()=>{
   const value=Buffer.alloc(1024*1024+1,0x81)
   const opts={from:'base64',to:'bytes'}
   expect(()=>codec(arg(value.toString('base64'),opts))).toThrow()
   expect(Buffer.compare(codec(arg(value.toString('base64'),{...opts,maxBytes:value.length})) as Buffer,value)).toBe(0)
   for(const invalid of ['AA','AAA-','AA =','AA==='])expect(()=>codec(arg(invalid,opts))).toThrow()
 })
})
