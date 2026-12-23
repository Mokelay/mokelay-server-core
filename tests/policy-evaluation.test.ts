import { describe, expect, it } from 'vitest'
import { evaluatePolicy, policyEvaluateProcessor } from '../src/utils/processors/policy_evaluate.js'
const reducers={methods:'intersection',mfa:{kind:'rank',order:['optional','channel','totp']},seconds:'min',sessions:'min',ssoOnly:'any'}
const defaults={methods:['password','otp','sso'],mfa:'optional',seconds:43200,sessions:5,ssoOnly:false}
const row=(id:string,priority:number[],rules={})=>({id,priority,rules:{...defaults,...rules}})
describe('bounded policy reduction over supplied facts',()=>{
 it('selects the most specific layer and combines equal-layer rules conservatively',()=>{
  const input={fallback:defaults,candidates:[row('tenant',[3,0]),row('parent',[2,-1]),row('child',[2,-3]),row('group',[1,0]),row('memberA',[0,0],{methods:['password','sso'],mfa:'channel',seconds:1200}),row('memberB',[0,0],{methods:['sso','otp'],mfa:'totp',seconds:600,sessions:2,ssoOnly:true})]}
  const copy=structuredClone(input);expect(evaluatePolicy(input,{reducers})).toEqual({rules:{methods:['sso'],mfa:'totp',seconds:600,sessions:2,ssoOnly:true},matchedIds:['memberA','memberB'],priority:[0,0]});expect(input).toEqual(copy)
 })
 it('uses actual department depth and retains empty intersections without falling back',()=>{
  const input={fallback:defaults,candidates:[row('parent',[2,-1]),row('deepA',[2,-5],{methods:['password']}),row('deepB',[2,-5],{methods:['sso']})]}
  expect(evaluatePolicy(input,{reducers})).toMatchObject({rules:{methods:[]},matchedIds:['deepA','deepB']})
  expect(evaluatePolicy({fallback:defaults,candidates:[]},{reducers})).toEqual({rules:{...defaults,methods:['otp','password','sso']},matchedIds:[],priority:null})
 })
 it('supports explicitly declared numeric, boolean, set and rank reductions',()=>{
  const reducers={max:'max',all:'all',union:'union',rank:{kind:'rank',order:['a','b'],direction:'min'}}
  expect(evaluatePolicy({fallback:{max:0,all:true,union:[],rank:'a'},candidates:[{id:'1',priority:[0],rules:{max:2,all:true,union:['b'],rank:'b'}},{id:'2',priority:[0],rules:{max:3,all:false,union:['a','b'],rank:'a'}}]},{reducers})).toMatchObject({rules:{max:3,all:false,union:['a','b'],rank:'a'}})
 })
 it('rejects malformed rules even in lower-priority candidates and fails closed on unknown ranks',()=>{
  for(const rules of [{...defaults,mfa:'unknown'},{...defaults,seconds:'600'},{...defaults,methods:['password','password']},{...defaults,extra:true}])expect(()=>evaluatePolicy({fallback:defaults,candidates:[row('ok',[0]),{id:'bad',priority:[4],rules}]},{reducers})).toThrow()
  expect(()=>evaluatePolicy({fallback:defaults,candidates:[row('bad',[Number.MAX_SAFE_INTEGER])]},{reducers})).toThrow()
 })
 it('bounds candidate count and byte size and never accepts prototype reducer fields',()=>{
  expect(()=>evaluatePolicy({fallback:defaults,candidates:Array.from({length:513},(_,i)=>row(String(i),[0]))},{reducers})).toThrow()
  expect(()=>evaluatePolicy({fallback:{methods:['中'.repeat(400000)]},candidates:[]},{reducers:{methods:'intersection'}})).toThrow()
  expect(()=>evaluatePolicy({fallback:{constructor:1},candidates:[]},{reducers:{constructor:'min'}})).toThrow()
  expect(()=>policyEvaluateProcessor({value:{},params:[],label:'policy'} as never)).toThrow()
 })
})
