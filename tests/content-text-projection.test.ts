import {expect,it} from 'vitest'
import {contentTextProjectionProcessor as project} from '../src/utils/processors/content_text_projection.js'
const run=(value:unknown,...params:unknown[])=>project({value,params,label:'projection'})
it('projects visible text and table cells, omitting IDs, file links and other metadata',()=>{
 expect(run({schema_version:1,blocks:[{text:'e\u0301',target_id:'private'},{binding_id:'secret'},{cells:[['一','二']]}]})).toBe('é\n一\n二')
 expect(run('🎁'.repeat(700)+'ABCend',{maxCodepoints:5,query:'abc'})).toBe('🎁ABCe')
 expect(run('foo',{maxCodepoints:1})).toBe('f')
})
it('rejects invalid Unicode, getters, sparse blocks, oversized inputs and unsupported options',()=>{
 for(const value of ['\ud800','a'.repeat(260001),{schema_version:1,blocks:Array(2)},{schema_version:1,blocks:[{get text(){throw new Error('must not access')}}]}]){
   expect(()=>run(value)).toThrow(/内容结构/)
 }
 expect(()=>run('valid',{maxCodepoints:0})).toThrow()
 expect(()=>run('valid',{secret:true})).toThrow()
})
