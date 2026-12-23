import { Temporal } from '@js-temporal/polyfill'
import { timestampNanoseconds } from './datetime-precision.js'
import { checkTimezone } from './timezone-name.js'

type RecordValue = Record<string,unknown>
type Span = {start:bigint,end:bigint}
const minute=60_000_000_000n
const invalid=(message:string):never=>{ throw new Error(message) }
function record(value:unknown):RecordValue {
  if(!value || typeof value!=='object' || Array.isArray(value))return invalid('需要一个区间对象。')
  return value as RecordValue
}
function items(value:unknown,limit:number):unknown[]{
  if(!Array.isArray(value)||value.length>limit)return invalid('区间数量超限。')
  return value
}
function integer(value:unknown,min:number,max:number) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)return invalid('时间参数超出允许范围。')
  return value
}
function date(value:string) {
  if(!/^\d{4}-\d\d-\d\d$/.test(value)||value.startsWith('0000'))return invalid('日期格式不正确。')
  return Temporal.PlainDate.from(value,{overflow:'reject'})
}
function timestamp(value:unknown,tz:string) {
  if(typeof value==='string'&&value.length===10)return date(value).toZonedDateTime(tz).epochNanoseconds
  return timestampNanoseconds(value)
}
function span(row:RecordValue,tz:string):Span {
  const start=timestamp(row.start_at,tz),end=timestamp(row.end_at,tz)
  if(start>=end)return invalid('区间结束时间必须晚于开始时间。')
  return {start,end}
}
const instant=(ns:bigint)=>Temporal.Instant.fromEpochNanoseconds(ns)
const iso=(ns:bigint)=>instant(ns).toString()
const output=(r:Span)=>({start_at:iso(r.start),end_at:iso(r.end)})
const cmp=(a:bigint,b:bigint)=>a<b?-1:a>b?1:0
function merge(spans:Span[],window:Span):Span[] {
  const sorted=spans.filter(s=>s.start<window.end&&s.end>window.start).sort((a,b)=>cmp(a.start,b.start))
  const out:Span[]=[]
  for(const s of sorted){
    const start=s.start>window.start?s.start:window.start,end=s.end<window.end?s.end:window.end
    const last=out[out.length-1]
    if(!last||last.end<start)out.push({start,end})
    else if(last.end<end)last.end=end
  }
  return out
}
function complement(open:Span[],window:Span):Span[]{
  let cursor=window.start
  const gaps:Span[]=[]
  for(const s of open){
    if(cursor<s.start)gaps.push({start:cursor,end:s.start})
    cursor=s.end
  }
  if(cursor<window.end)gaps.push({start:cursor,end:window.end})
  return gaps
}
function clock(value:unknown,end=false) {
  if(end&&value==='24:00')return 1440
  if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))return invalid('开放时间须为 HH:mm。')
  return Number(value.slice(0,2))*60+Number(value.slice(3))
}
function weekly(value:unknown){
  const days=Array.from({length:7},()=>[] as {from:number,to:number}[])
  for(const input of items(value,42)){
    const r=record(input)
    const day=days[integer(r.weekday,1,7)-1]!,from=clock(r.start),to=clock(r.end,true)
    if(from>=to||day.some(i=>i.from<to&&from<i.to))return invalid('同一日的时段不可逆序或重叠。')
    day.push({from,to})
  }
  return days
}
function boundary(day:Temporal.PlainDate,minutes:number,tz:string,end:boolean) {
  const local=day.toPlainDateTime('00:00').add({minutes})
  // Folds cover both offset occurrences. For a nonexistent local time use
  // the transition instant, so a fully skipped interval contributes no span.
  const candidate=local.toZonedDateTime(tz,{disambiguation:end?'later':'compatible'})
  if(candidate.toPlainDateTime().equals(local))return candidate.epochNanoseconds
  const transition=candidate.getTimeZoneTransition('previous')
  return transition?.epochNanoseconds??candidate.epochNanoseconds
}
function expand(value:unknown,tz:string,window:Span) {
  if(value===undefined)return [window]
  const days=weekly(value),out:Span[]=[]
  const first=instant(window.start).toZonedDateTimeISO(tz).toPlainDate()
  const last=instant(window.end-1n).toZonedDateTimeISO(tz).toPlainDate()
  for(let day=first;Temporal.PlainDate.compare(day,last)<=0;day=day.add({days:1})){
    for(const item of days[day.dayOfWeek-1]!){
      const start=boundary(day,item.from,tz,false),end=boundary(day,item.to,tz,true)
      if(start<end)out.push({start,end})
    }
  }
  return merge(out,window)
}
function blocked(value:unknown,tz:string,window:Span,limit:number){
  return merge(items(value??[],limit).map(entry=>span(record(entry),tz)),window)
}
function cover(input:RecordValue,tz:string,window:Span,limit:number){
  const open=expand(input.weekly,tz,window)
  const unavailable=merge([...complement(open,window),...blocked(input.blocked,tz,window,limit)],window)
  const busy=blocked(input.busy,tz,window,limit)
  const working=complement(unavailable,window)
  const validDuration=input.duration_limit===undefined||
    window.end-window.start<=BigInt(integer(input.duration_limit,1,1440))*minute
  const anchor=input.anchor===undefined?undefined:instant(timestamp(input.anchor,tz)).toZonedDateTimeISO(tz)
  const end=anchor&&input.horizon_days!==undefined?anchor.add({days:integer(input.horizon_days,1,366)}):undefined
  return {...output(window),working_hours:working.map(output),blocks:busy.map(output),unavailable:unavailable.map(output),
    open:unavailable.length===0,free:busy.length===0,within_duration:validDuration,
    within_horizon:!end||window.start<end.epochNanoseconds,not_past:!anchor||window.start>=anchor.epochNanoseconds}
}
function suggest(input:RecordValue,tz:string,window:Span){
  const duration=BigInt(integer(input.duration_minutes,1,1440))*minute
  const stride=BigInt(integer(input.step_minutes??15,5,60))*minute
  const limit=integer(input.limit??20,1,200)
  const required=items(input.required,200),optional=items(input.optional??[],200)
  if(!required.length||required.length+optional.length>200)return invalid('候选参与方须在 1 至 200 之间。')
  function cursor(value:unknown){
    const r=record(value)
    const busy=blocked(r.blocks,tz,window,200)
    const working=r.working_hours===undefined?[window]:blocked(r.working_hours,tz,window,200)
    let b=0,w=0
    return (start:bigint,end:bigint)=>{
      if(r.unknown===true)return false
      while(b<busy.length&&busy[b]!.end<=start)b++
      while(w<working.length&&working[w]!.end<=start)w++
      return w<working.length&&working[w]!.start<=start&&working[w]!.end>=end&&(!busy[b]||busy[b]!.start>=end)
    }
  }
  const all=required.map(cursor),extra=optional.map(cursor)
  const midnight=instant(window.start).toZonedDateTimeISO(tz).startOfDay().epochNanoseconds
  const first=midnight+((window.start-midnight+stride-1n)/stride)*stride
  const result=[]
  for(let start=first;start+duration<=window.end&&result.length<limit;start+=stride) {
    const end=start+duration
    if(!all.every(test=>test(start,end)))continue
    result.push({...output({start,end}),conflicts:extra.flatMap((test,i)=>test(start,end)?[]:[i])})
  }
  return {slots:result}
}

/** Pure integer-nanosecond interval algebra, with explicit budgets. */
export function timeAvailability(value:unknown,maxItems=1000){
  const input=record(value)
  let nodes=0
  const encoded=JSON.stringify(input,(_k,v:unknown)=>{if(++nodes>260000)return invalid('区间节点超限。');return v})
  if(new TextEncoder().encode(encoded).length>8*1024*1024)return invalid('时间窗口数据过大。')
  const tz=checkTimezone(input.timezone)
  if(input.operation==='validate'){
    weekly(input.weekly)
    return {valid:true}
  }
  const window=span(input,checkTimezone(input.window_timezone??tz))
  const maxDays=integer(input.max_days??93,1,366)
  const ceiling=instant(window.start).toZonedDateTimeISO(input.window_timezone?checkTimezone(input.window_timezone):tz).add({days:maxDays})
  if(window.end>ceiling.epochNanoseconds)return invalid('时间窗口超限。')
  if(input.operation==='slots')return suggest(input,tz,window)
  if(input.operation==='window')return cover(input,tz,window,Math.min(1000,maxItems))
  return invalid('时间运算需要明确的操作。')
}
