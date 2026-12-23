import { expect,it } from 'vitest'
import { calculateSchedule } from '../src/utils/processors/schedule-engine.js'
import { scheduleCalculateProcessor } from '../src/utils/processors/schedule_calculate.js'
const day=(n:number)=>({kind:'date',timezone:'Asia/Shanghai',due_date:'2027-03-'+String(n).padStart(2,'0')})
const graph={nodes:['a','b','c','d'].map((id,i)=>({id,version:1,schedule:day([1,2,2,3][i]!)})),
  edges:[{from:'a',to:'b'},{from:'a',to:'c'},{from:'b',to:'d'},{from:'c',to:'d'}],target:'a',schedule:day(8),mode:'fixed'}
it('preserves original gaps in a diamond and marks all equally long critical paths',()=>{
 const prior=JSON.stringify(graph)
 const result=calculateSchedule(graph)
 expect(result.status).toBe('ok')
 expect(result.changes.map(c=>c.after)).toEqual([day(8),day(9),day(9),day(10)])
 expect(result.critical).toEqual(['a','b','c','d'])
 expect(JSON.stringify(graph)).toBe(prior)
})
it('never returns partial changes for conflicting predecessors, reverse paths or self loops',()=>{
 expect(calculateSchedule({...graph,target:'b'})).toEqual({status:'conflict',critical:[],changes:[]})
 for(const from of ['d','a']) expect(calculateSchedule({...graph,edges:[...graph.edges,{from,to:'a'}]})).toEqual({status:'cycle',critical:[],changes:[]})
 expect(calculateSchedule({...graph,mode:'free'}).changes).toHaveLength(1)
})
it('moves overlapping successors in their local calendar and preserves DST wall times',()=>{
 const timed={kind:'time',timezone:'America/New_York',start_at:'2027-03-13T14:00:00Z',due_at:'2027-03-13T16:00:00Z'}
 const plan={...graph,nodes:[graph.nodes[0],{...graph.nodes[1],schedule:timed}],edges:[graph.edges[0]],schedule:day(13),mode:'avoid_overlap'}
 expect(calculateSchedule(plan).changes[1]?.after).toEqual({...timed,start_at:'2027-03-14T13:00:00Z',due_at:'2027-03-14T15:00:00Z'})
 expect(calculateSchedule({...plan,schedule:day(11)}).changes).toHaveLength(1)
})
it('rejects ambiguous input, invalid calendars and excessive quantities without invoking getters',()=>{
 let touched=false
 for(const value of [{...graph,mode:'x'},{...graph,edges:[{from:'a',to:'z'}]},{...graph,target:'z'},
  {...graph,nodes:Array(1001).fill(graph.nodes[0])},{...graph,schedule:day(32)},{...graph,schedule:{...day(1),timezone:'Asia/Nowhere'}},
  {...graph,get nodes(){touched=true;return []}}])expect(()=>calculateSchedule(value)).toThrow()
 expect(touched).toBe(false)
 expect(()=>scheduleCalculateProcessor({params:['x'],value:graph,label:'plan'})).toThrow()
})
