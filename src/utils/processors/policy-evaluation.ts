export type PolicyReducer = 'min' | 'max' | 'all' | 'any' | 'intersection' | 'union' | { kind: 'rank', order: string[], direction?: 'min' | 'max' }
/** Pure, bounded reduction over facts already selected by DSL. No data access or implicit authorization. */
export function evaluatePolicy(value: unknown, options: unknown) {
  const record = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v))
  const fail = (): never => { throw new Error('Invalid bounded policy facts or reducers') }
  if (!record(value) || !record(options) || !record(options.reducers) || Object.keys(options).some(k=>k!=='reducers')) return fail()
  if (!Array.isArray(value.candidates) || value.candidates.length > 512 || !record(value.fallback) || Object.keys(value).some(k=>!['candidates','fallback'].includes(k))) return fail()
  const serialized = JSON.stringify(value)
  if (new TextEncoder().encode(serialized).byteLength > 1024*1024) return fail()
  const keys = Object.keys(options.reducers).sort()
  if (!keys.length || keys.length > 64 || keys.some(k=>!/^[A-Za-z][A-Za-z0-9_]*$/.test(k) || ['constructor','prototype','__proto__'].includes(k))) return fail()
  const reducers = options.reducers as Record<string,PolicyReducer>
  for (const key of keys) {
    const r = reducers[key]
    if (typeof r === 'string') { if (!['min','max','all','any','intersection','union'].includes(r)) return fail() }
    else if (!record(r) || r.kind!=='rank' || !Array.isArray(r.order) || !r.order.length || r.order.length>128
      || r.order.some(v=>typeof v!=='string' || v.length>128) || new Set(r.order).size!==r.order.length
      || (r.direction!==undefined && !['min','max'].includes(r.direction)) || Object.keys(r).some(k=>!['kind','order','direction'].includes(k))) return fail()
  }
  function validateRules(rules: unknown): asserts rules is Record<string,unknown> {
    if (!record(rules) || Object.keys(rules).length!==keys.length || keys.some(k=>!Object.prototype.hasOwnProperty.call(rules,k))) return fail()
    for(const k of keys) {
      const v=rules[k],r=reducers[k]
      if (r==='min'||r==='max') { if(typeof v!=='number'||!Number.isFinite(v)) return fail() }
      else if(r==='all'||r==='any') { if(typeof v!=='boolean') return fail() }
      else if(r==='intersection'||r==='union') { if(!Array.isArray(v)||v.length>128||v.some(x=>typeof x!=='string'||x.length>128)||new Set(v).size!==v.length) return fail() }
      else if(typeof r==='object' && (typeof v!=='string'||!r.order.includes(v))) return fail()
    }
  }
  validateRules(value.fallback)
  const compare=(a:number[],b:number[])=>{for(let i=0;i<Math.min(a.length,b.length);i++){const d=a[i]!-b[i]!;if(d)return d}return a.length-b.length}
  let best: number[] | null=null
  const candidates: Array<{id:string,priority:number[],rules:Record<string,unknown>}>=[]
  for(const row of value.candidates) {
    if(!record(row)||Object.keys(row).some(k=>!['id','priority','rules'].includes(k))||typeof row.id!=='string'||!row.id.length||row.id.length>128
      ||!Array.isArray(row.priority)||!row.priority.length||row.priority.length>8||row.priority.some(v=>!Number.isSafeInteger(v)||Math.abs(v)>1e9)) return fail()
    validateRules(row.rules)
    const priority=row.priority as number[]
    if(best===null||compare(priority,best)<0)best=priority
    candidates.push({id:row.id,priority,rules:row.rules})
  }
  const matching=candidates.filter(r=>best!==null&&compare(r.priority,best)===0)
  const result:Record<string,unknown>={}
  for(const key of keys) {
    const values=matching.length?matching.map(r=>r.rules[key]):[value.fallback[key]],reducer=reducers[key]
    if(reducer==='min')result[key]=Math.min(...values as number[])
    else if(reducer==='max')result[key]=Math.max(...values as number[])
    else if(reducer==='all')result[key]=values.every(v=>v===true)
    else if(reducer==='any')result[key]=values.some(v=>v===true)
    else if(reducer==='intersection'||reducer==='union'){
      const arrays=values as string[][]
      result[key]=[...new Set(reducer==='union'?arrays.flat():arrays[0]!.filter(v=>arrays.every(a=>a.includes(v))))].sort()
    }else if(typeof reducer==='object'){
      const indexes=values.map(v=>reducer.order.indexOf(v as string))
      result[key]=reducer.order[(reducer.direction==='min'?Math.min:Math.max)(...indexes)]
    }
  }
  return {rules:result,matchedIds:[...new Set(matching.map(r=>r.id))].sort(),priority:best?Array.from(best):null}
}
