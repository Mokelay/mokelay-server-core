import{createHash}from'node:crypto'
import{expect,it}from'vitest'
import{canonicalJson}from'../src/utils/processors/canonical_json.js'
import{assertJobReceiptPaths,jobReceiptSchema,resolveJobReceipt}from'../src/utils/job-receipt.js'
import{jobDefinitionSchema}from'../src/utils/application-release.js'

const proof={job_id:'10000000-0000-4000-8000-000000000001',lease_token:'10000000-0000-4000-8000-000000000002',object_id:'10000000-0000-4000-8000-000000000003',sha256:'a'.repeat(64),scan_version:7,result:'clean'}
const schema={type:'object',additionalProperties:false,required:Object.keys(proof),properties:{job_id:{type:'string',format:'uuid'},lease_token:{type:'string',format:'uuid'},object_id:{type:'string',format:'uuid'},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},scan_version:{type:'integer',minimum:1},result:{enum:['clean','rejected']}}}
const definition={valuePath:'prepared.result',contract:'contracts/scan-result.json',resourceVersionPath:'payload.scan_version'}
const params={payload:{scan_version:'7',object_id:proof.object_id},prepared:{result:proof,diagnostic:'not part of the canonical result'}}
it('a typed selected Worker result has the same receipt digest as canonical HTTP/WS command JSON',()=>{
 const result=resolveJobReceipt(params,definition,()=>schema)
 expect(result).toEqual({resultHash:createHash('sha256').update(canonicalJson(proof)).digest('hex'),resourceVersion:'7'})
 const reordered={...params,prepared:{...params.prepared,result:Object.fromEntries(Object.entries(proof).reverse())}}
 expect(resolveJobReceipt(reordered,definition,()=>schema)).toEqual(result)
 expect(resolveJobReceipt({...params,prepared:{...params.prepared,diagnostic:'changed'}},definition,()=>schema)).toEqual(result)
 expect(resolveJobReceipt({...params,prepared:{result:{...proof,result:'rejected'}}},definition,()=>schema).resultHash).not.toBe(result.resultHash)
})
it('missing, undeclared and malformed result fields cannot produce a success receipt',()=>{
 for(const prepared of[{},null,{result:{...proof,clean:true}},{result:{...proof,scan_version:'7'}},{result:{...proof,sha256:'wrong'}}])expect(()=>resolveJobReceipt({...params,prepared},definition,()=>schema)).toThrow()
})
it('paths reject prototype traversal, undeclared roots, arrays and accessors without executing a getter',()=>{
 for(const valuePath of['context.principal','prepared.__proto__.value','prepared.constructor','prepared.prototype','prepared.result[0]','prepared..result'])expect(jobReceiptSchema.safeParse({...definition,valuePath}).success).toBe(false)
 let invoked=false
 const prepared=Object.defineProperty({},'result',{get(){invoked=true;return proof},enumerable:true})
 expect(()=>resolveJobReceipt({...params,prepared},definition,()=>schema)).toThrow();expect(invoked).toBe(false)
 expect(()=>resolveJobReceipt({...params,prepared:[]},definition,()=>schema)).toThrow()
})
it('resource versions remain exact signed int64 values; null means no resource version',()=>{
 const run=(scan_version:unknown)=>resolveJobReceipt({...params,payload:{scan_version}},definition,()=>schema)
 expect(run('9223372036854775807').resourceVersion).toBe('9223372036854775807');expect(run(7).resourceVersion).toBe('7');expect(run(null).resourceVersion).toBeUndefined()
 for(const value of[0,-1,7.5,9007199254740992,'01','9223372036854775808',undefined])expect(()=>run(value)).toThrow()
})
it('receipt canonicalization rejects cycles, huge candidates and non-JSON values',()=>{
 const cycle:any={};cycle.self=cycle
 for(const result of[cycle,'a'.repeat(2*1024*1024+1),new Date(),{v:NaN},{v:undefined}])expect(()=>resolveJobReceipt({...params,prepared:{result}},definition,()=>({}))).toThrow()
})
it('a receipt candidate cannot execute array accessors or an overridden iterator',()=>{
 let getterCalls=0,iteratorCalls=0
 const accessor:unknown[]=[]
 Object.defineProperty(accessor,'0',{get(){getterCalls++;return 'changed'},enumerable:true})
 expect(()=>resolveJobReceipt({...params,prepared:{result:{items:accessor}}},definition,()=>({}))).toThrow()
 expect(getterCalls).toBe(0)
 const ordinary=['unchanged']
 Object.defineProperty(ordinary,Symbol.iterator,{value:function*(){iteratorCalls++;yield 'forged'}})
 const resolved=resolveJobReceipt({...params,prepared:{result:{items:ordinary}}},definition,()=>({}))
 expect(resolved.resultHash).toBe(createHash('sha256').update('{"items":["unchanged"]}').digest('hex'))
 expect(iteratorCalls).toBe(0)
 expect(()=>resolveJobReceipt({...params,prepared:{result:{items:Array(2)}}},definition,()=>({}))).toThrow()
})
it('release paths must exist as required fields in their declared source schemas',()=>{
 const payload={type:'object',required:['scan_version'],properties:{scan_version:{type:'string'}}},prepared={type:'object',required:['result'],properties:{result:schema}}
 expect(()=>assertJobReceiptPaths(definition,payload,prepared)).not.toThrow()
 for(const changed of[undefined,{...prepared,required:[]},{type:'object',additionalProperties:true},{...prepared,properties:{}}])expect(()=>assertJobReceiptPaths(definition,payload,changed)).toThrow()
 expect(()=>assertJobReceiptPaths({...definition,valuePath:'prepared.result.missing'},payload,prepared)).toThrow()
})
it('a prepared receipt cannot be declared by a Job with no preparation stage',()=>{
 const base={schemaVersion:1,module:'sample',kind:'sample.test',fragmentUuid:'commit',inputContract:'contracts/payload.json',trigger:'command',retry:{maxAttempts:2},lease:{seconds:60,renewSeconds:20}}
 expect(jobDefinitionSchema.safeParse(base).success).toBe(true)
 expect(jobDefinitionSchema.safeParse({...base,receipt:definition}).success).toBe(false)
 expect(jobDefinitionSchema.safeParse({...base,prepareFragmentUuid:'prepare',receipt:definition}).success).toBe(true)
 expect(jobDefinitionSchema.safeParse({...base,receipt:{...definition,valuePath:'payload'}}).success).toBe(true)
})
