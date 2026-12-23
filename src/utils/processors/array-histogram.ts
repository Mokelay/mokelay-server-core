import { checkCollectionJson } from './collection-json.js'

/** Preserve first occurrence order. Object key order does not distinguish equal JSON values. */
export function arrayHistogram(input:unknown, maxItems=1000) {
  if (!Array.isArray(input) || !Number.isSafeInteger(maxItems) || maxItems<1 || input.length>Math.min(maxItems,1000)) throw new Error('输入必须为预算内的数组。')
  checkCollectionJson(input)
  const rows=new Map<string,{value:unknown;count:number;ratio:number}>()
  const encode=(x:unknown):string=>{
    if (!x || typeof x!=='object')return JSON.stringify(x)
    if (Array.isArray(x))return '['+x.map(encode).join(',')+']'
    return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+encode((x as Record<string,unknown>)[k])).join(',')+'}'
  }
  for (const value of input) {
    const key=encode(value), row=rows.get(key)
    if (row) row.count++
    else rows.set(key,{value,count:1,ratio:0})
  }
  for (const row of rows.values()) row.ratio=row.count/input.length
  return [...rows.values()]
}
