/** A presentation projection of a v1 rendered document. Authorization and
 * object availability remain the caller's responsibility. A referenced file,
 * person or other document can never be exposed as text or an image. */
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const encoder=new TextEncoder()
const maxBytes=2*1024*1024
function requireShape(ok:unknown):asserts ok {
 if(!ok)throw new Error('正文结构或资源预算无效。')
}
function field(source:unknown,name:string|number):unknown{
 requireShape(source&&typeof source==='object'&&(typeof name==='number'?Array.isArray(source)
   :[Object.prototype,null].includes(Object.getPrototypeOf(source))))
 const d=Object.getOwnPropertyDescriptor(source,name)
 requireShape(d?.enumerable&&'value' in d)
 return d.value
}
function list<T>(source:unknown,limit:number,visit:(item:unknown)=>T):T[]{
 requireShape(Array.isArray(source)&&source.length<=limit)
 const items:T[]=[]
 for(let i=0;i<source.length;i++)items.push(visit(field(source,i)))
 return items
}
function uid(value:unknown):string {
 requireShape(typeof value==='string'&&uuid.test(value))
 return value
}
export function contentBlockProjection(value:unknown,params:unknown[]){
 requireShape(!params.length&&field(value,'schema_version')===1)
 const ids=new Set<string>(),images=new Set<string>(),bindings=new Set<string>()
 let remaining=maxBytes
 function take(n:number){remaining-=n;requireShape(remaining>=0)}
 function text(raw:unknown,limit=200000){
  requireShape(typeof raw==='string'&&raw.length<=limit*2&&raw.length<=remaining)
  take(encoder.encode(raw).length)
  requireShape(Array.from(raw).length<=limit&&!/[\u0000\uD800-\uDFFF]/u.test(raw))
  return raw
 }
 const blocks=list(field(value,'blocks'),10000,raw=>{
   const id=uid(field(raw,'id')),type=field(raw,'type')
   requireShape(!ids.has(id))
   ids.add(id)
   take(36)
   switch(type){
     case 'list':case 'code':case 'quote':case 'paragraph':
       return {id,type,text:text(field(raw,'text'))}
     case 'heading':{
       const level=field(raw,'level')
       requireShape(level===1||level===2||level===3)
       return {id,type,text:text(field(raw,'text')),level}
     }
     case 'todo':{
       const checked=field(raw,'checked')
       requireShape(typeof checked==='boolean')
       return {id,type,text:text(field(raw,'text')),checked}
     }
     case 'divider':return {id,type}
     case 'table':return {id,type,cells:list(field(raw,'cells'),100,row=>{
       take(2)
       return list(row,50,cell=>{take(2);return text(cell,10000)})
     })}
     case 'image':case 'file':{
       const binding_id=uid(field(raw,'binding_id'))
       bindings.add(binding_id)
       requireShape(bindings.size<=1000)
       if(type==='image'){images.add(binding_id);return {id,type,binding_id}}
       break
     }
     case 'mention':case 'doclink':uid(field(raw,'target_id'));break
     default:throw new Error('不支持的正文类型。')
   }
   return {id,type:'paragraph',text:'[受限内容]'}
 })
 const document={schema_version:1,blocks}
 requireShape(encoder.encode(JSON.stringify(document)).length<=maxBytes)
 return {document,image_ids:[...images]}
}
