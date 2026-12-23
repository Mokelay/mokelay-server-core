import { Temporal } from '@js-temporal/polyfill'
import { checkDirectedGraph } from './graph-check.js'

type Schedule = {kind:'none'|'time'|'date',timezone:string,start_at?:string,due_at?:string,start_date?:string,due_date?:string}
type Change = {task_id:string,version:number,before:Schedule,after:Schedule}
type Outcome = {status:'ok'|'conflict'|'cycle',changes:Change[],critical:string[]}
type Slot = {start:Temporal.PlainDate,end:Temporal.PlainDate}
type Vertex = {id:string,version:number,schedule:Schedule,slot:Slot|null}
type Edge = {from:string,to:string,lag_days:number}
const invalid = ():never=>{throw new Error('日历排期输入无效或超出预算。')}
function record(value: unknown, allowed: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype,null].includes(Object.getPrototypeOf(value))) return invalid()
  const entries = Object.getOwnPropertyDescriptors(value)
  if (Reflect.ownKeys(entries).some(key => typeof key !== 'string' || !allowed.includes(key) || !('value' in entries[key]!))) return invalid()
  return Object.fromEntries(Object.entries(entries).map(([key,d])=>[key,d.value])) as Record<string,unknown>
}
function list(value: unknown,limit: number):unknown[] {
  if (!Array.isArray(value) || value.length > limit) return invalid()
  return Array.from({length:value.length},(_,i)=>{
    const d=Object.getOwnPropertyDescriptor(value,i)
    if (!d || !('value' in d)) return invalid()
    return d.value
  })
}
function text(v:unknown):string{
  if(typeof v!=='string'||!v.length||v.length>128)return invalid()
  return v
}
function integer(v:unknown,lo:number,hi=Number.MAX_SAFE_INTEGER):number{
  if(typeof v!=='number'||!Number.isSafeInteger(v)||v<lo||v>hi)return invalid()
  return v
}
function calendar(v:unknown){
  const date=text(v)
  if(!/^\d{4}-\d{2}-\d{2}$/u.test(date))return invalid()
  return Temporal.PlainDate.from(date)
}
function instant(v:unknown){
  const time=text(v)
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/iu.test(time))return invalid()
  return Temporal.Instant.from(time)
}
function decode(input:unknown):{schedule:Schedule,slot:Slot|null}{
  const s=record(input,['kind','timezone','start_date','due_date','start_at','due_at'])
  const timezone=text(s.timezone)
  if(!/^[A-Za-z][A-Za-z0-9_+\/-]{0,63}$/u.test(timezone))return invalid()
  Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(timezone)
  if(s.kind==='none'){
    if(Object.keys(s).length!==2)return invalid()
    return {schedule:{kind:'none',timezone},slot:null}
  }
  if(s.kind==='date'){
    if(s.start_at!==undefined||s.due_at!==undefined)return invalid()
    const end=calendar(s.due_date),start=s.start_date===undefined?end:calendar(s.start_date)
    if(Temporal.PlainDate.compare(start,end)>0)return invalid()
    return {schedule:{kind:'date',timezone,due_date:end.toString(),...(s.start_date!==undefined?{start_date:start.toString()}:{})},slot:{start,end}}
  }
  if(s.kind!=='time'||s.start_date!==undefined||s.due_date!==undefined)return invalid()
  const a=instant(s.due_at),b=s.start_at===undefined?a:instant(s.start_at)
  if(Temporal.Instant.compare(b,a)>0)return invalid()
  return {schedule:{kind:'time',timezone,due_at:text(s.due_at),...(s.start_at!==undefined?{start_at:text(s.start_at)}:{})},
    slot:{start:b.toZonedDateTimeISO(timezone).toPlainDate(),end:a.toZonedDateTimeISO(timezone).toPlainDate()}}
}
// Shift both civil endpoints using the successor's own IANA zone. This
// preserves its local wall time on 23-hour and 25-hour calendar days.
function shift(schedule:Schedule,days:number){
  const plus=(v:string)=>instant(v).toZonedDateTimeISO(schedule.timezone).add({days}).toInstant().toString()
  const date=(v:string)=>calendar(v).add({days}).toString()
  return decode(schedule.kind==='time'?{...schedule,due_at:plus(schedule.due_at!),...(schedule.start_at?{start_at:plus(schedule.start_at)}:{})}:
        {...schedule,due_date:date(schedule.due_date!),...(schedule.start_date?{start_date:date(schedule.start_date)}:{})})
}

export function calculateSchedule(value:unknown):Outcome{
  const input=record(value,['nodes','edges','target','schedule','mode'])
  const mode=input.mode
  if(mode!=='free'&&mode!=='fixed'&&mode!=='avoid_overlap')return invalid()
  const nodes=list(input.nodes,1000).map(v=>{
    const n=record(v,['id','version','schedule'])
    return {id:text(n.id),version:integer(n.version,1),...decode(n.schedule)}
  })
  const edges=list(input.edges,4000).map(v=>{
    const e=record(v,['from','to','lag_days'])
    return {from:text(e.from),to:text(e.to),lag_days:integer(e.lag_days??0,0,365)}
  })
  const target=text(input.target),proposed=decode(input.schedule)
  const original=new Map<string,Vertex>(nodes.map(n=>[n.id,n]))
  if(!original.has(target)||new TextEncoder().encode(JSON.stringify({nodes,edges})).length>1024*1024)return invalid()
  const graph=checkDirectedGraph({nodes:nodes.map(n=>n.id),edges:edges.map(({from,to})=>({from,to}))})
  if(!graph.acyclic)return {status:'cycle',changes:[],critical:[]}
  const incoming=new Map<string,Edge[]>()
  for(const e of edges){
    if(!incoming.has(e.to))incoming.set(e.to,[])
    incoming.get(e.to)!.push(e)
  }
  const changes:Change[]=[],modified=new Map<string,Slot|null>()
  const conflict:Outcome={status:'conflict',changes:[],critical:[]}
  const lengths=new Map<string,number>(),prev=new Map<string,string[]>()
  for(const id of graph.order){
    const n=original.get(id)!,parents=incoming.get(id)??[]
    let next=decode(n.schedule)
    if(id===target) next=proposed
    else if(mode!=='free'&&parents.some(e=>modified.has(e.from))){
      if(!n.slot)return conflict
      const offsets:number[]=[]
      for(const edge of parents){
        const old=original.get(edge.from)!.slot
        const current=modified.has(edge.from)?modified.get(edge.from):old
        if(!old||!current)return conflict
        if(mode==='fixed') offsets.push(old.end.until(current.end).days)
        else offsets.push(n.slot.start.until(current.end).days+Math.max(1,edge.lag_days))
      }
      if(mode==='fixed'&&new Set(offsets).size>1)return conflict
      const offset=mode==='fixed'?offsets[0]!:Math.max(0,...offsets)
      if(offset)next=shift(n.schedule,offset)
    }
    if(id===target||JSON.stringify(n.schedule)!==JSON.stringify(next.schedule)){
      if(changes.length>=100)return invalid()
      changes.push({task_id:id,version:n.version,before:n.schedule,after:next.schedule})
      modified.set(id,next.slot)
    }
    if(!next.slot)continue
    const paths=parents.filter(e=>lengths.has(e.from)).map(e=>({from:e.from,length:lengths.get(e.from)!+e.lag_days}))
    const longest=Math.max(0,...paths.map(x=>x.length))
    lengths.set(id,longest+next.slot.start.until(next.slot.end).days+1)
    prev.set(id,paths.filter(x=>x.length===longest).map(x=>x.from))
  }
  const total=Math.max(0,...lengths.values())
  const critical=new Set(graph.order.filter(id=>lengths.get(id)===total))
  for(const id of [...graph.order].reverse())if(critical.has(id))for(const ancestor of prev.get(id)??[])critical.add(ancestor)
  return {status:'ok',changes,critical:graph.order.filter(id=>critical.has(id))}
}
