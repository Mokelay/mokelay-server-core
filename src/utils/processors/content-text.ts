const MAX=260000
const malformed=/[\uD800-\uDFFF]/u
function field(row:unknown,key:string):unknown {
 if(row===null||typeof row!=='object'||Array.isArray(row)||![Object.prototype,null].includes(Object.getPrototypeOf(row)))throw new Error()
 const d=Object.getOwnPropertyDescriptor(row,key)
 if(!d)return
 if(!d.enumerable||!('value' in d))throw new Error()
 return d.value
}
function each(input:unknown,max:number,visit:(v:unknown)=>void) {
 if(!Array.isArray(input)||input.length>max)throw new Error()
 for(let i=0;i<input.length;i++){
   const d=Object.getOwnPropertyDescriptor(input,i)
   if(!d||!('value' in d))throw new Error()
   visit(d.value)
 }
}
/** Plain text is derived exclusively from public text and table cells. Never
 * serialize a rendered block, IDs, attributes, permissions or target links. */
function source(value:unknown):string {
 if(typeof value==='string'){
   if(value.length>MAX*2||malformed.test(value)||Array.from(value).length>MAX)throw new Error()
   return value.normalize('NFC')
 }
 if(field(value,'schema_version')!==1)throw new Error()
 let remaining=2*1024*1024,nodes=0
 const output:string[]=[]
 const take=(text:unknown)=>{
   if(typeof text!=='string'||++nodes>100000||(remaining-=text.length+1)<0||malformed.test(text))throw new Error()
   if(text)output.push(text)
 }
 each(field(value,'blocks'),10000,b=>{
   const text=field(b,'text'),cells=field(b,'cells')
   if(text!==undefined)take(text)
   if(cells!==undefined)each(cells,100,row=>each(row,50,take))
 })
 return output.join('\n').normalize('NFC')
}

export class ContentTextOptionsError extends Error {}
export function contentTextProjection(value:unknown,params:unknown[]) {
 let limit=MAX,query=''
 try{
   if(params.length>1)throw new Error()
   if(params.length){
     const options=params[0],max=field(options,'maxCodepoints'),q=field(options,'query')
     if(Reflect.ownKeys(options as object).some(k=>k!=='query'&&k!=='maxCodepoints'))throw new Error()
     if(max!==undefined){
       if(typeof max!=='number'||!Number.isSafeInteger(max)||max<1||max>MAX)throw new Error()
       limit=max
     }
     if(q!==undefined){
       if(typeof q!=='string'||q.length>400||malformed.test(q)||Array.from(q).length>200)throw new Error()
       query=q.normalize('NFC').toLowerCase()
     }
   }
 }catch{throw new ContentTextOptionsError('仅支持有界文本查询及码点上限。')}
 try{
   const text=source(value)
   let start=0
   if(query){
     const match=text.toLowerCase().indexOf(query)
     if(match>0){
       let offset=0,count=0
       for(const point of text){if(offset>=match)break;offset+=point.toLowerCase().length;count++}
       start=Math.max(0,count-Math.floor(Math.max(0,limit-Array.from(query).length)/2))
     }
   }
   let i=0
   const out:string[]=[]
   for(const point of text){if(i++<start)continue;out.push(point);if(out.length===limit)break}
   return out.join('')
 }catch{throw new Error('内容结构或资源预算无效。')}
}
