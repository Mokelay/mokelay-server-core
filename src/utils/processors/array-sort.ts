import { timestampNanoseconds } from './datetime-precision.js'
export type ArraySortKey = { pointer: string, type: 'string'|'number'|'integer'|'datetime', direction?: 'asc'|'desc', nulls?: 'first'|'last' }
/** Stable bounded sorting. Integer strings remain exact; no locale or implicit coercion. */
export function sortArray(value: unknown, options: unknown, maxItems = 1000): unknown[] {
  const fail=():never=>{throw new Error('Invalid bounded array sort')}
  if(!Number.isSafeInteger(maxItems)||maxItems<1||maxItems>10000)return fail()
  if(!Array.isArray(value)||value.length>maxItems||!Array.isArray(options)||!options.length||options.length>8)return fail()
  if(new TextEncoder().encode(JSON.stringify(value)).length>1024*1024)return fail()
  const keys=options.map((o:unknown)=>{
    if(!o||typeof o!=='object'||Array.isArray(o))return fail()
    const k=o as ArraySortKey
    if(Object.keys(k).some(p=>!['pointer','type','direction','nulls'].includes(p))||typeof k.pointer!=='string'||k.pointer.length>512||(k.pointer!==''&&!k.pointer.startsWith('/'))||/~(?![01])/u.test(k.pointer)||!['string','number','integer','datetime'].includes(k.type)||(k.direction!==undefined&&!['asc','desc'].includes(k.direction))||(k.nulls!==undefined&&!['first','last'].includes(k.nulls)))return fail()
    const path=k.pointer===''?[]:k.pointer.slice(1).split('/').map(p=>p.replace(/~1/g,'/').replace(/~0/g,'~'))
    if(path.some(p=>['__proto__','constructor','prototype'].includes(p)))return fail()
    return {...k,path}
  })
  const rows=value.map((item,index)=>({item,index,values:keys.map(k=>{
    let v:unknown=item
    for(const p of k.path){if(!v||typeof v!=='object'||!Object.prototype.hasOwnProperty.call(v,p))return fail();v=(v as Record<string,unknown>)[p]}
    if(v===null)return null
    if(k.type==='string'){if(typeof v!=='string')return fail();return v}
    if(k.type==='number'){if(typeof v!=='number'||!Number.isFinite(v))return fail();return v}
    if(k.type==='integer'){if(typeof v!=='string'||v.length>128||! /^-?(0|[1-9][0-9]*)$/.test(v))return fail();return BigInt(v)}
    if(typeof v!=='string')return fail()
    try{return timestampNanoseconds(v)}catch{return fail()}
  })}))
  rows.sort((a,b)=>{for(let i=0;i<keys.length;i++){const x=a.values[i]!,y=b.values[i]!,k=keys[i]!;if(x===y)continue;if(x===null)return k.nulls==='first'?-1:1;if(y===null)return k.nulls==='first'?1:-1;const order=x<y?-1:1;return k.direction==='desc'?-order:order}return a.index-b.index})
  return rows.map(r=>r.item)
}
