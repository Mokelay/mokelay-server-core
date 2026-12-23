import {randomUUID} from 'node:crypto'
import {expect,it} from 'vitest'
import {contentBlockProjectionProcessor as project} from '../src/utils/processors/content_block_projection.js'
function run(blocks:unknown[],...params:unknown[]){
 return project({value:{schema_version:1,blocks},params,label:'projection'})
}
it('projects only current display fields and image bindings, preserving block order and false',()=>{
 const target_id=randomUUID(),binding_id=randomUUID(),member=randomUUID(),file=randomUUID(),image=randomUUID(),todo=randomUUID()
 const actual=run([{id:todo,type:'todo',text:'done?',checked:false,target_id},{id:member,type:'mention',target_id},
  {id:file,type:'file',binding_id:randomUUID()},{id:image,type:'image',binding_id,private_comment:'x'}])
 expect(actual).toEqual({document:{schema_version:1,blocks:[{id:todo,type:'todo',text:'done?',checked:false},
   {id:member,type:'paragraph',text:'[受限内容]'},{id:file,type:'paragraph',text:'[受限内容]'},{id:image,type:'image',binding_id}]},image_ids:[binding_id]})
})
it('does not evaluate getters, unknown types, ill-formed text or sparse data',()=>{
 const id=randomUUID()
 for(const bad of [Array(2),[{id,type:'html'}],[{id,type:'paragraph',text:'\uD800'}],[{id,type:'image'}],
   [{id,type:'todo',text:'text',checked:0}],[{id,type:'paragraph',get text(){throw new Error()}}],[{id,type:'divider'},{id,type:'divider'}]]){
   expect(()=>run(bad)).toThrow(/正文结构/)
 }
 expect(()=>run([],{targets:true})).toThrow()
})
it('handles 10000 blocks but rejects excessive binding and byte budgets',()=>{
 const rows=Array.from({length:10000},()=>({id:randomUUID(),type:'divider'}))
 expect((run(rows) as any).document.blocks).toHaveLength(10000)
 expect(()=>run([...rows,rows[0]])).toThrow()
 expect(()=>run(rows.slice(0,1001).map(({id})=>({id,type:'image',binding_id:randomUUID()})))).toThrow()
 expect(()=>run(rows.slice(0,4).map(({id})=>({id,type:'paragraph',text:'文'.repeat(200000)})))).toThrow()
})
