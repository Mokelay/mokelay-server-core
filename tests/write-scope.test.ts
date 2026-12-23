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
 const scoped={...call('scope','child','probe'),inputs:{fragmentUuid:'child',params:{},writeScope:{fragmentUuid:'resolver',params:{}}}}
 const apis:Record<string,any>={root:fragment('root',[scoped,{uuid:'probe',functionName:'probe',inputs:{},outputs:['actor','subject','db'],nextBlock:null}],{transaction:{datasource:'Test'},response:{child:e('blocks.scope.outputs.result'),parent:e('blocks.probe.outputs')}}),resolver:fragment('resolver',[],{response:{tenantId:'2',memberId:'8'}}),child:fragment('child',[{uuid:'probe',functionName:'probe',inputs:{},outputs:['actor','subject','db'],nextBlock:null}],{response:{actor:e('identity.tenantId'),member:e('identity.memberId'),subject:e('subject'),observed:e('blocks.probe.outputs')}})}
 const scope={fragments:['child'],blocks:['executeFragment','probe','read','page','assert','update','create','callDbFunction'],datasources:{Test:{read:['people','private'],write:['people'],functions:['app.read'],writeFunctions:['app.transition']}}}
 const policy={blocks:['executeFragment','probe','read','page','assert','update','callDbFunction','secretCrypto'],modules:['people'],writeScopes:{resolver:scope},routingFragments:['resolver'],datasources:{Test:{read:['people','private'],write:['people','private'],functions:['app.read','app.private'],writeFunctions:['app.transition','app.other']}}}
 const mutations:{tenant:string;member:string;sql:string}[]=[],db:Record<string,string>={},dialect=new PgDialect(),query=vi.fn(async(q:any)=>{const c=dialect.sqlToQuery(q);if(c.sql.startsWith('UPDATE')||c.sql.startsWith('INSERT')||c.sql.startsWith('DELETE'))mutations.push({tenant:db['app.tenant_id'],member:db['app.member_id'],sql:c.sql});if(c.sql.includes('set_config'))db[String(c.params[0])]=String(c.params[1]);return{databaseType:'postgres' as const,rows:[],affectedRows:1}}),transaction=vi.fn(async(_ds:any,run:any)=>run(query))
 const options:OrchestrationHandlerOptions={context:createExecutionContext({entrypoint:'http',principal:{tenantId:'42',memberId:'7',memberPublicId:'actor-public'}}),loadApiJson:async id=>apis[id],resolveCapabilities:()=>policy,executeSql:query,executeTransaction:transaction,blockDefinitions:{probe:{allowedOutputs:['actor','subject','db'],effect:'read',executor:async({execution})=>({actor:execution?.principal,subject:execution?.databaseScope?.subject??null,db:{...db}})}}}
 return{apis,policy,scope,db,mutations,query,transaction,options,run:()=>executeFragmentCommand({fragmentUuid:'root',params:{}},options)}
}
afterEach(()=>vi.unstubAllEnvs())
it('writes to the approved subject on the same connection and restores the true actor before the next parent write',async()=>{
 const f=fixture();f.apis.child.blocks.splice(1,0,{...write,nextBlock:'probe'});f.apis.child.blocks[0].nextBlock='write';f.apis.root.blocks.push({...write,uuid:'parent_write',nextBlock:null});f.apis.root.blocks.find((n:any)=>n.uuid==='probe').nextBlock='parent_write';const r:any=(await f.run()).data;expect(f.transaction).toHaveBeenCalledOnce();expect(f.mutations.map(({tenant,member})=>({tenant,member}))).toEqual([{tenant:'2',member:'8'},{tenant:'42',member:'7'}]);expect(r.child).toMatchObject({actor:'42',member:'7',subject:{tenantId:'2',memberId:'8'}});expect(r.parent).toMatchObject({actor:{tenantId:'42',memberId:'7'},subject:null,db:{'app.member_public_id':'actor-public'}});expect(f.options.context?.databaseScope?.subject).toBeUndefined()
})
it.each(['resolver','target','module','transaction','rls','routing','readScope'])('preflights invalid writeScope %s before earlier SQL',async mode=>{
 const f=fixture();f.apis.root.blocks.splice(1,0,{...write,nextBlock:'scope'});f.apis.root.blocks[0].nextBlock='write'
 if(mode==='resolver')f.policy.writeScopes={}as any
 if(mode==='target')f.scope.fragments=[]
 if(mode==='module')f.apis.resolver.module='foreign'
 if(mode==='transaction')delete f.apis.root.transaction
 if(mode==='rls')f.apis.root.transaction.rls=false
 if(mode==='routing'||mode==='readScope')f.apis.root.blocks[2].inputs[mode]={fragmentUuid:'resolver',params:{}}
 await expect(f.run()).rejects.toBeDefined();expect(f.query).not.toHaveBeenCalled();expect(f.transaction).not.toHaveBeenCalled()
})
it.each(['table','join','write-function','unapproved-block','opaque-write','network','nested-read','nested-write','nested-routing','readonly-lock','resolver-write','resolver-lock'])('rejects an unsafe complete scope closure: %s',async mode=>{
 const f=fixture();let block:any={...write,inputs:{...write.inputs}}
 if(mode==='table')block.inputs.table='private'
 if(mode==='join')block={uuid:'write',functionName:'page',inputs:{datasource:'Test',table:'people',fields:['id'],page:1,pageSize:1,relations:[{name:'denied',table:'unapproved',localField:'id',foreignField:'id',fields:[{field:'id',as:'secret'}]}]},outputs:['datas','total'],nextBlock:null}
 if(mode==='write-function')block={uuid:'write',functionName:'callDbFunction',inputs:{datasource:'Test',functionName:'app.other',mode:'write',args:[],fields:['id']},outputs:['data'],nextBlock:null}
 if(mode==='unapproved-block')f.scope.blocks=f.scope.blocks.filter(n=>n!=='update')
 if(mode==='opaque-write'||mode==='network'){const name=mode==='network'?'network':'opaque';f.options.blockDefinitions![name]={allowedOutputs:[],effect:mode==='network'?'external':'write',executor:async()=>({})};f.policy.blocks.push(name);f.scope.blocks.push(name);block={uuid:'write',functionName:name,inputs:{},outputs:[],nextBlock:null}}
 if(mode==='nested-read'||mode==='nested-write'||mode==='nested-routing'){f.apis.grandchild=fragment('grandchild');block={...call('write','grandchild'),inputs:{fragmentUuid:'grandchild',params:{},[mode==='nested-read'?'readScope':mode==='nested-write'?'writeScope':'routing']:{fragmentUuid:'resolver',params:{}}}}}
 if(mode==='readonly-lock')block={...read,uuid:'write',inputs:{...read.inputs,table:'private',lock:'update'}}
 if(mode==='resolver-write'||mode==='resolver-lock')f.apis.resolver=fragment('resolver',[mode==='resolver-write'?write:{...read,inputs:{...read.inputs,lock:'update'}}],{response:{tenantId:'2',memberId:'8'}})
 f.apis.child=fragment('child',[block]);await expect(f.run()).rejects.toBeDefined();expect(f.query).not.toHaveBeenCalled();expect(f.transaction).not.toHaveBeenCalled()
})
it('allows approved row locks and readonly tables while enforcing the write-table boundary',async()=>{
 const f=fixture();f.apis.child=fragment('child',[{...read,inputs:{...read.inputs,lock:'update'},nextBlock:'write'},write]);await expect(f.run()).resolves.toBeDefined();expect(f.mutations).toHaveLength(1);expect(f.mutations[0]).toMatchObject({tenant:'2',member:'8'});expect(f.db['app.tenant_id']).toBe('42')
})
it('intersects the subject grant with each module normal permissions',async()=>{
 const f=fixture();f.policy.datasources.Test.write=[];f.apis.child=fragment('child',[write]);await expect(f.run()).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}});expect(f.transaction).not.toHaveBeenCalled()
})
it.each(['module', 'scope', 'both'])('intersects per-table write permissions at the module and owner scope (%s)', async allowed => {
 const f = fixture()
 Object.assign(f.policy.datasources.Test, { writeBlocksByTable: { people: allowed === 'scope' ? [] : ['update'] } })
 Object.assign(f.scope.datasources.Test, { writeBlocksByTable: { people: allowed === 'module' ? ['create'] : ['update'] } })
 f.apis.child = fragment('child', [write])
 if (allowed === 'both') {
   await f.run()
   expect(f.mutations).toEqual([{ tenant:'2', member:'8', sql:expect.stringContaining('UPDATE') }])
 } else {
   await expect(f.run()).rejects.toMatchObject({ data:{ code:'RUNTIME_CAPABILITY_DENIED' } })
   expect(f.transaction).not.toHaveBeenCalled()
 }
})
it('a scope can lock but never mutate a table with an empty mutation allowlist', async () => {
 const f = fixture()
 Object.assign(f.scope.datasources.Test, { writeBlocksByTable: { people: [] } })
 f.apis.child = fragment('child', [{...read, inputs:{...read.inputs, lock:'update'}}])
 await f.run()
 expect(f.query.mock.calls.some(([q]) => new PgDialect().sqlToQuery(q).sql.includes('FOR UPDATE'))).toBe(true)
 expect(f.mutations).toHaveLength(0)
 f.scope.datasources.Test.write = []
 await expect(f.run()).rejects.toMatchObject({ data:{ code:'RUNTIME_CAPABILITY_DENIED' } })
 expect(f.transaction).toHaveBeenCalledOnce()
})
it.each([{tenantId:'0',memberId:'8'},{tenantId:'2',memberId:8},{tenantId:'2',memberId:'8',actor:'forged'},{tenantId:'2'}])('rejects malformed subject facts %j',async response=>{
 const f=fixture();f.apis.resolver.response=response;await expect(f.run()).rejects.toMatchObject({data:{code:'RUNTIME_CONTEXT_INVALID'}});expect(f.mutations).toHaveLength(0);expect(f.options.context?.principal?.tenantId).toBe('42')
})
it('restores the parent connection before a savepoint error branch without authorizing further subject writes',async()=>{
 const f=fixture();f.apis.child=fragment('child',[{...write,nextBlock:'deny'},{uuid:'deny',functionName:'assert',inputs:{condition:false,code:'BLOCK_UNIQUE_CONFLICT',message:'denied',statusCode:409},outputs:[],nextBlock:null}],{transaction:{datasource:'Test',mode:'savepoint'}});f.apis.root.blocks[1].errorNextBlock='probe';f.apis.root.response={parent:e('blocks.probe.outputs')};const r:any=(await f.run()).data;expect(r.parent).toMatchObject({actor:{tenantId:'42',memberId:'7'},subject:null,db:{'app.tenant_id':'42','app.member_id':'7'}});expect(f.transaction).toHaveBeenCalledOnce();expect(f.mutations[0]).toMatchObject({tenant:'2',member:'8'})
})
it('strips pre_auth privileges in the subject and restores them only on the original authenticated context',async()=>{
 const f=fixture();f.options.context=createExecutionContext({entrypoint:'http',principal:{tenantId:'42',memberId:'7'},databaseScope:{authFlow:'pre_auth'}});const r:any=(await f.run()).data;expect(r.child.observed.db).toMatchObject({'app.auth_flow_scope':'','app.tenant_id':'2','app.member_id':'8'});expect(r.parent.db).toMatchObject({'app.auth_flow_scope':'pre_auth','app.tenant_id':'42'})
})
it.each(['worker','catalog','forged-subject','missing-member'])('rejects unsupported trusted context %s',async mode=>{
 const f=fixture();f.options.context=createExecutionContext(mode==='worker'?{entrypoint:'worker',principal:{tenantId:'42',memberId:'7'}}:mode==='catalog'?{principal:{tenantId:'42',memberId:'7'},databaseScope:{authFlow:'catalog_admin'}}:mode==='forged-subject'?{principal:{tenantId:'42',memberId:'7'},databaseScope:{subject:{tenantId:'2',memberId:'8'}}}:{principal:{tenantId:'42'}});await expect(f.run()).rejects.toBeDefined();expect(f.mutations).toHaveLength(0)
})
it('keeps readScope readonly even when a matching writeScope grant exists',async()=>{
 const f=fixture();f.apis.root.blocks[1].inputs.readScope=f.apis.root.blocks[1].inputs.writeScope;delete f.apis.root.blocks[1].inputs.writeScope;(f.policy as any).readScopes={resolver:{fragments:['child'],blocks:['read','update'],datasources:{Test:{read:['people']}}}};f.apis.child=fragment('child',[write]);await expect(f.run()).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}});expect(f.transaction).not.toHaveBeenCalled()
})

it('permits only a host-approved write function and retains the caller inside the subject closure', async () => {
 const f = fixture()
 f.apis.child = fragment('child', [{ uuid: 'transition', functionName: 'callDbFunction', inputs: { datasource: 'Test', functionName: 'app.transition', mode: 'write', args: [e('subject.tenantId'), e('identity.memberId')], fields: ['id'] }, outputs: ['data'], nextBlock: null }])
 await expect(f.run()).resolves.toBeDefined()
 const queries = f.query.mock.calls.map(([query]) => new PgDialect().sqlToQuery(query))
 expect(queries.some(query => query.sql.includes('"app"."transition"') && JSON.stringify(query.params) === JSON.stringify(['2', '7', 1]))).toBe(true)
})

it('preflights every iteration target in the scoped closure before any actor write', async () => {
 const f = fixture()
 f.apis.child = fragment('child', [{ uuid: 'loop', type: 'controller', functionName: 'for_each_controller', inputs: { items: [1], fragmentUuid: 'grandchild', params: {} }, nodes: [{ uuid: 'done', value: 'done', nextBlock: null }] }])
 f.apis.grandchild = fragment('grandchild', [{ ...write, inputs: { ...write.inputs, table: 'private' } }])
 await expect(f.run()).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
 expect(f.transaction).not.toHaveBeenCalled()
})

it('host-approved tenant scope preserves the actor and resets the partition before parent writes',async()=>{
 const f=fixture();(f.scope as any).partition='tenant';f.apis.resolver.response={tenantId:'42'};f.apis.child.blocks.splice(1,0,{...write,nextBlock:'probe'});f.apis.child.blocks[0].nextBlock='write';f.apis.root.blocks.push({...write,uuid:'parent_write',nextBlock:null});f.apis.root.blocks.find((n:any)=>n.uuid==='probe').nextBlock='parent_write';const result:any=(await f.run()).data
 expect(f.transaction).toHaveBeenCalledOnce();expect(result.child).toMatchObject({actor:'42',member:'7',subject:{tenantId:'42',partition:'tenant'},observed:{actor:{tenantId:'42',memberId:'7'},db:{'app.data_scope':'tenant','app.tenant_id':'42','app.member_id':'7','app.member_public_id':''}}});expect(result.parent).toMatchObject({actor:{tenantId:'42',memberId:'7'},subject:null,db:{'app.data_scope':'','app.member_public_id':'actor-public'}});expect(f.mutations.map(r=>[r.tenant,r.member])).toEqual([['42','7'],['42','7']]);expect(f.options.context?.databaseScope).toBeUndefined()
})
it.each([{tenantId:'2'},{tenantId:'42',memberId:'7'},{tenantId:'42',partition:'tenant'},{tenantId:'42',extra:true}])('tenant scope requires exact current-tenant proof %j',async response=>{
 const f=fixture();(f.scope as any).partition='tenant';f.apis.resolver.response=response;f.apis.child=fragment('child',[write]);await expect(f.run()).rejects.toMatchObject({data:{code:'RUNTIME_CONTEXT_INVALID'}});expect(f.mutations).toEqual([]);expect(f.db['app.data_scope']).toBeUndefined();expect(f.query).not.toHaveBeenCalled()
})
it('invalid host partition and a client-supplied partition both fail before any SQL',async()=>{
 const f=fixture();(f.scope as any).partition='all-tenants';await expect(f.run()).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}});expect(f.transaction).not.toHaveBeenCalled();delete(f.scope as any).partition;f.apis.root.blocks[1].inputs.writeScope.partition='tenant';await expect(f.run()).rejects.toBeDefined();expect(f.transaction).not.toHaveBeenCalled()
})
it('read scope cannot inherit a host write grant tenant partition',async()=>{
 const f=fixture();(f.scope as any).partition='tenant';f.apis.resolver.response={tenantId:'42'};f.apis.root.blocks[1].inputs.readScope=f.apis.root.blocks[1].inputs.writeScope;delete f.apis.root.blocks[1].inputs.writeScope;(f.policy as any).readScopes={resolver:{fragments:['child'],blocks:['probe'],partition:'tenant',datasources:{Test:{read:['people']}}}};await expect(f.run()).rejects.toMatchObject({data:{code:'RUNTIME_CONTEXT_INVALID'}});expect(f.db['app.data_scope']).toBeUndefined();expect(f.query).not.toHaveBeenCalled()
})
it('tenant scope retains the same complete table and effect allowlist',async()=>{
 const f=fixture();(f.scope as any).partition='tenant';f.apis.resolver.response={tenantId:'42'};f.apis.child=fragment('child',[{...write,inputs:{...write.inputs,table:'private'}}]);await expect(f.run()).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}});expect(f.transaction).not.toHaveBeenCalled()
})
it('tenant scope restores the empty marker on failure before a parent SAVEPOINT recovery',async()=>{
 const f=fixture();(f.scope as any).partition='tenant';f.apis.resolver.response={tenantId:'42'};f.apis.child=fragment('child',[{...write,nextBlock:'fail'},{uuid:'fail',functionName:'assert',inputs:{condition:false,code:'BLOCK_UNIQUE_CONFLICT',message:'controlled failure',statusCode:409},outputs:[],nextBlock:null}],{transaction:{datasource:'Test',mode:'savepoint'}});f.apis.root.blocks[1].errorNextBlock='probe';f.apis.root.response={parent:e('blocks.probe.outputs')};const result:any=(await f.run()).data;expect(result.parent).toMatchObject({actor:{tenantId:'42',memberId:'7'},subject:null,db:{'app.data_scope':'','app.member_id':'7'}});expect(f.mutations).toHaveLength(1)
})
it.each(['worker','forged','cross-tenant','mixed-subject'])('rejects unsupported tenant-scope context %s',async mode=>{
 const f=fixture();(f.scope as any).partition='tenant';f.apis.resolver.response={tenantId:'42'}
 if(mode==='cross-tenant'||mode==='mixed-subject'){expect(()=>createExecutionContext({principal:{tenantId:'42',memberId:'7'},databaseScope:{subject:mode==='cross-tenant'?{tenantId:'2',partition:'tenant'}:{tenantId:'42',memberId:'7',partition:'tenant'}}})).toThrow();return}
 f.options.context=createExecutionContext({entrypoint:mode==='worker'?'worker':'http',principal:{tenantId:'42',memberId:'7'},...(mode==='forged'?{databaseScope:{subject:{tenantId:'42',partition:'tenant' as const}}}:{})});await expect(f.run()).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}});expect(f.mutations).toHaveLength(0)
})
