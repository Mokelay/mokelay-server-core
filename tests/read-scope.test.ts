import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, expect, it, vi } from 'vitest'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import type { OrchestrationHandlerOptions } from '../src/utils/orchestration-schema.js'
const e=(path:string)=>({template:'{{'+path+'}}'})
const call=(uuid:string,target:string,nextBlock:string|null=null)=>({uuid,functionName:'executeFragment',inputs:{fragmentUuid:target,params:{}},outputs:['result'],nextBlock})
const fragment=(uuid:string,blocks:any[]=[],extra:any={})=>({schemaVersion:2,uuid,module:'people',fragment:true,params:[],blocks:[{uuid:'starter',nextBlock:blocks[0]?.uuid??null},...blocks],response:{ok:true},...extra})
const read={uuid:'read',functionName:'read',inputs:{datasource:'Test',table:'people',fields:['id'],conditions:[{group:false,fieldName:'id',conditionType:'EQ',fieldValue:'1'}]},outputs:['data'],nextBlock:null}
const write={uuid:'write',functionName:'update',inputs:{datasource:'Test',table:'people',fields:{name:'changed'},conditions:[{group:false,fieldName:'id',conditionType:'EQ',fieldValue:'1'}]},outputs:['affected'],nextBlock:null}
function fixture(){
 vi.stubEnv('Test_DATABASE_URL','postgres://test:test@localhost/test')
 const scoped={...call('scope','child','probe'),inputs:{fragmentUuid:'child',params:{},readScope:{fragmentUuid:'resolver',params:{}}}}
 const apis:Record<string,any>={root:fragment('root',[scoped,{uuid:'probe',functionName:'probe',inputs:{},outputs:['actor','subject','db'],nextBlock:null}],{transaction:{datasource:'Test'},response:{child:e('blocks.scope.outputs.result'),parent:e('blocks.probe.outputs')}}),resolver:fragment('resolver',[],{response:{tenantId:'2',memberId:'8'}}),child:fragment('child',[{uuid:'probe',functionName:'probe',inputs:{},outputs:['actor','subject','db'],nextBlock:null}],{response:{actor:e('identity.tenantId'),member:e('identity.memberId'),subject:e('subject'),observed:e('blocks.probe.outputs')}})}
 const scope={fragments:['child'],blocks:['executeFragment','probe','read','page','assert'],datasources:{Test:{read:['people'],functions:['app.read']}}}
 const policy={blocks:['executeFragment','probe','read','page','assert','update','callDbFunction','secretCrypto'],modules:['people'],readScopes:{resolver:scope},routingFragments:['resolver'],datasources:{Test:{read:['people','private'],write:['people'],functions:['app.read','app.private']}}}
 const db:Record<string,string>={},dialect=new PgDialect(),query=vi.fn(async(q:any)=>{const c=dialect.sqlToQuery(q);if(c.sql.includes('set_config'))db[String(c.params[0])]=String(c.params[1]);return{databaseType:'postgres' as const,rows:[],affectedRows:1}}),transaction=vi.fn(async(_ds:any,run:any)=>run(query))
 const options:OrchestrationHandlerOptions={context:createExecutionContext({entrypoint:'http',principal:{tenantId:'42',memberId:'7',memberPublicId:'actor-public'}}),loadApiJson:async id=>apis[id],resolveCapabilities:()=>policy,executeSql:query,executeTransaction:transaction,blockDefinitions:{probe:{allowedOutputs:['actor','subject','db'],effect:'read',executor:async({execution})=>({actor:execution?.principal,subject:execution?.databaseScope?.subject??null,db:{...db}})}}}
 return{apis,policy,scope,db,query,transaction,options,run:()=>executeFragmentCommand({fragmentUuid:'root',params:{}},options)}
}
afterEach(()=>vi.unstubAllEnvs())
it('preserves the immutable authenticated actor, scopes only the shared connection, and restores it before the next parent node',async()=>{
 const f=fixture(),r:any=(await f.run()).data;expect(f.transaction).toHaveBeenCalledOnce();expect(r.child).toMatchObject({actor:'42',member:'7',subject:{tenantId:'2',memberId:'8'},observed:{actor:{tenantId:'42',memberId:'7',memberPublicId:'actor-public'},subject:{tenantId:'2',memberId:'8'},db:{'app.tenant_id':'2','app.member_id':'8','app.member_public_id':''}}});expect(r.parent).toMatchObject({actor:{tenantId:'42',memberId:'7'},subject:null,db:{'app.tenant_id':'42','app.member_id':'7','app.member_public_id':'actor-public'}});expect(f.options.context?.databaseScope?.subject).toBeUndefined()
})
it.each(['unapproved-resolver','unapproved-target','other-module','missing-transaction','without-rls','combined-routing'])('rejects %s before any SQL or earlier write',async mode=>{
 const f=fixture();f.apis.root.blocks.splice(1,0,{...write,nextBlock:'scope'});f.apis.root.blocks[0].nextBlock='write'
 if(mode==='unapproved-resolver')f.policy.readScopes={} as any
 if(mode==='unapproved-target')f.scope.fragments=[]
 if(mode==='other-module')f.apis.resolver.module='other'
 if(mode==='missing-transaction')delete f.apis.root.transaction
 if(mode==='without-rls')f.apis.root.transaction.rls=false
 if(mode==='combined-routing')f.apis.root.blocks[2].inputs.routing={fragmentUuid:'resolver',params:{}}
 await expect(f.run()).rejects.toBeDefined();expect(f.query).not.toHaveBeenCalled();expect(f.transaction).not.toHaveBeenCalled()
})
it.each(['write','resolver-write','unapproved-table','unapproved-join','unapproved-function','lock','secret','nested-scope','nested-routing'])('preflights the complete restricted closure: %s',async mode=>{
 const f=fixture();let block:any={...read,inputs:{...read.inputs}}
 if(mode==='write')block=write
 if(mode==='resolver-write')f.apis.resolver=fragment('resolver',[write],{response:{tenantId:'2',memberId:'8'}})
 if(mode==='unapproved-table')block.inputs.table='private'
 if(mode==='unapproved-join')block={uuid:'read',functionName:'page',inputs:{datasource:'Test',table:'people',fields:['id'],conditions:[],page:1,pageSize:1,relations:[{name:'secret',table:'private',localField:'id',foreignField:'id',fields:[{field:'id',as:'secret_id'}]}]},outputs:['datas','total'],nextBlock:null}
 if(mode==='unapproved-function')block={uuid:'read',functionName:'callDbFunction',inputs:{datasource:'Test',functionName:'app.private',args:[],fields:['id']},outputs:['datas'],nextBlock:null}
 if(mode==='lock')block.inputs.lock='update'
 if(mode==='secret')block={uuid:'read',functionName:'secretCrypto',inputs:{operation:'hmac',credentialRef:'private',data:'x'},outputs:['value'],nextBlock:null}
 if(mode==='nested-scope'||mode==='nested-routing'){f.apis.grandchild=fragment('grandchild');block={...call('read','grandchild'),inputs:{fragmentUuid:'grandchild',params:{},[mode==='nested-scope'?'readScope':'routing']:{fragmentUuid:'resolver',params:{}}}}}
 f.apis.child=fragment('child',[block]);await expect(f.run()).rejects.toBeDefined();expect(f.query).not.toHaveBeenCalled();expect(f.transaction).not.toHaveBeenCalled()
})
it.each([{tenantId:'0',memberId:'8'},{tenantId:'2',memberId:8},{tenantId:'2',memberId:'8',principal:{}},{tenantId:'2'},{tenantId:null,memberId:'8'}])('rejects malformed resolver facts without changing the connection: %j',async facts=>{
 const f=fixture();f.apis.resolver.response=facts;await expect(f.run()).rejects.toMatchObject({data:{code:'RUNTIME_CONTEXT_INVALID'}});expect(f.query).not.toHaveBeenCalled()
})
it.each(['missing-member','no-principal','worker','forged-subject'])('rejects invalid trusted context: %s',async mode=>{
 const f=fixture();f.options.context=createExecutionContext(mode==='no-principal'?{entrypoint:'http'}:mode==='missing-member'?{principal:{tenantId:'42'}}:mode==='worker'?{entrypoint:'worker',principal:{tenantId:'42',memberId:'7'},databaseScope:{worker:true}}:{principal:{tenantId:'42',memberId:'7'},databaseScope:{subject:{tenantId:'2',memberId:'8'}}});await expect(f.run()).rejects.toBeDefined();expect(f.query).not.toHaveBeenCalled()
})
it('restores the actor after a child savepoint failure before the authorized parent error branch',async()=>{
 const f=fixture();f.apis.child=fragment('child',[{uuid:'deny',functionName:'assert',inputs:{condition:false,code:'BLOCK_UNIQUE_CONFLICT',message:'denied',statusCode:403},nextBlock:null}],{transaction:{datasource:'Test',mode:'savepoint'}});f.apis.root.blocks[1].errorNextBlock='probe';f.apis.root.response={parent:e('blocks.probe.outputs')};const r:any=(await f.run()).data;expect(r.parent).toMatchObject({actor:{tenantId:'42',memberId:'7'},subject:null,db:{'app.tenant_id':'42','app.member_id':'7'}});expect(f.transaction).toHaveBeenCalledOnce()
})
it('validates and deeply freezes host-created subject facts',()=>{
 const input={tenantId:'2',memberId:'8'},c=createExecutionContext({principal:{tenantId:'42',memberId:'7'},databaseScope:{subject:input}});input.memberId='9';expect(c.databaseScope?.subject).toEqual({tenantId:'2',memberId:'8'});expect(Object.isFrozen(c.databaseScope?.subject)).toBe(true);expect(()=>createExecutionContext({principal:{tenantId:'42'},databaseScope:{subject:input}})).toThrow()
})

it('drops the host bootstrap marker inside an authenticated read scope and restores the exact parent afterward',async()=>{
 const f=fixture();f.options.context=createExecutionContext({entrypoint:'http',principal:{tenantId:'42',memberId:'7'},databaseScope:{authFlow:'pre_auth'}});const result:any=(await f.run()).data;expect(result.child.observed.db).toMatchObject({'app.auth_flow_scope':'','app.tenant_id':'2','app.member_id':'8'});expect(result.parent.db).toMatchObject({'app.auth_flow_scope':'pre_auth','app.tenant_id':'42','app.member_id':'7'});expect(f.options.context.databaseScope?.authFlow).toBe('pre_auth');
 const denied=fixture();denied.options.context=createExecutionContext({principal:{tenantId:'42',memberId:'7'},databaseScope:{authFlow:'catalog_admin'}});await expect(denied.run()).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}});expect(denied.query).not.toHaveBeenCalled();
 expect(()=>createExecutionContext({principal:{tenantId:'42',memberId:'7'},databaseScope:{authFlow:'pre_auth',subject:{tenantId:'2',memberId:'8'}}})).toThrow();
})

it('rejects locked scope proofs before opening a transaction', async () => {
 const f = fixture()
 f.apis.resolver = fragment('resolver', [{ ...read, inputs: { ...read.inputs, lock: 'update' } }], { response: { tenantId: '2', memberId: '8' } })
 await expect(f.run()).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
 expect(f.transaction).not.toHaveBeenCalled()
})

it('rejects a worker entrypoint even without a privileged worker database flag', async () => {
 const f = fixture()
 f.options.context = createExecutionContext({ entrypoint: 'worker', principal: { tenantId: '42', memberId: '7' } })
 await expect(f.run()).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
})
