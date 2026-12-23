import { expect, it } from 'vitest'
import { createExecutionContext, type ExecutionContext } from '../src/utils/execution-context.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import { applicationReleaseSchema } from '../src/utils/application-release.js'
const service = { id: 'delivery', authentication: 'mtls' as const, binding: 'auth.delivery.receipt', providers: ['controlled-test'], provider: 'controlled-test' }
const value = (path: string) => ({ template: '{{' + path + '}}' })
const policies = () => ({ blocks: ['executeFragment'], modules: ['sample'], datasources: {} })
async function nested(context: ExecutionContext, root: 'service' | 'job', requiredToken = false) {
  const apis: Record<string, unknown> = {
    root: { schemaVersion: 2, uuid: 'root', module: 'sample', fragment: true, params: ['forged'], blocks: [
      { uuid: 'starter', nextBlock: 'call' }, { uuid: 'call', functionName: 'executeFragment', inputs: { fragmentUuid: 'child', params: { forged: value('params.forged') } }, outputs: ['result'], nextBlock: null }], response: { context: value('blocks.call.outputs.result.context') } },
    child: { schemaVersion: 2, uuid: 'child', module: 'sample', fragment: true, params: ['forged'], blocks: [{ uuid: 'starter', nextBlock: null }], response: { context: value(requiredToken ? root + '.token' : root) } },
  }
  return await executeFragmentCommand({ fragmentUuid: 'root', params: { forged: { service: { id: 'attacker' }, job: { token: 'forged' } } } }, {
    context, resolveCapabilities: policies, loadApiJson: async uuid => apis[uuid],
  })
}
it('service identity survives nested DSL calls without accepting a client replacement', async () => {
  const context = createExecutionContext({ service, databaseScope: { service: 'mtls' } })
  service.providers.push('late-mutation')
  try { expect((await nested(context, 'service')).data).toEqual({ context: { ...service, providers: ['controlled-test'] } }) }
  finally { service.providers.pop() }
  expect(Object.isFrozen(context.service?.providers)).toBe(true)
  expect(() => (context.service!.providers as string[]).push('forged')).toThrow()
})
it('service contexts reject mixed principals, browser scopes and invalid provider authority', () => {
  const valid = { service, databaseScope: { service: 'mtls' as const } }
  for (const extra of [{ principal: { tenantId: '1' } }, { browser: { id: '1', publicId: '00000000-0000-4000-8000-000000000001' } },
    { databaseScope: { service: 'mtls' as const, authFlow: 'pre_auth' as const } }, { databaseScope: {} },
    { service: { ...service, provider: 'unregistered' } }, { service: { ...service, providers: ['controlled-test', 'controlled-test'] } }]) {
    expect(() => createExecutionContext({ ...valid, ...extra })).toThrow()
  }
})
it('only the host lease enters nested Worker fragments', async () => {
  const job = { publicId: '00000000-0000-4000-8000-000000000001', kind: 'sample.send', owner: 'worker-1', token: '00000000-0000-4000-8000-000000000002', attempt: 2 }
  expect((await nested(createExecutionContext({ entrypoint: 'worker', job }), 'job')).data).toEqual({ context: job })
  await expect(nested(createExecutionContext(), 'job', true)).rejects.toMatchObject({ data: { code: 'TEMPLATE_VARIABLE_NOT_FOUND' } })
})
it('a service release must declare a policy and cannot attach it to account authentication', () => {
  const entry = { uuid: 'entry', module: 'sample', method: 'POST', path: '/api/sample/entry', auth: 'service', transport: 'json', origin: { method: 'POST', path: '/old', operationId: 'send' } }
  const manifest = { schemaVersion: 1, application: 'sample', releaseId: 'v1', status: 'published', assets: [], http: [entry] }
  expect(applicationReleaseSchema.safeParse(manifest).success).toBe(false)
  expect(applicationReleaseSchema.safeParse({ ...manifest, http: [{ ...entry, servicePolicy: 'sample.send' }] }).success).toBe(true)
  expect(applicationReleaseSchema.safeParse({ ...manifest, http: [{ ...entry, auth: 'session', servicePolicy: 'sample.send' }] }).success).toBe(false)
})

import {PgDialect} from 'drizzle-orm/pg-core'
import type {OrchestrationHandlerOptions} from '../src/utils/orchestration-schema.js'
const expr=(path:string)=>({template:'{{'+path+'}}'}),dialect=new PgDialect()
const routeContext=createExecutionContext({entrypoint:'http',service,databaseScope:{service:'mtls',routingTenantId:'3'}})
function serviceRouteScenario(mode:'ok'|'savepoint'|'denied'|'write-proof'){
 const queryLog:{sql:string;params:unknown[]}[]=[],apis:Record<string,any>={},probe={uuid:'probe',functionName:'probe',inputs:{},outputs:['tenant','principal','service'],nextBlock:null}
 const child={schemaVersion:2,module:'files',uuid:'child',fragment:true,params:[],blocks:[{uuid:'starter',nextBlock:'probe'},probe],response:{tenant:expr('blocks.probe.outputs.tenant'),principal:expr('blocks.probe.outputs.principal'),service:expr('blocks.probe.outputs.service')}}
 apis.child=child
 apis.route={schemaVersion:2,module:'files',uuid:'route',fragment:true,params:[],blocks:[{uuid:'starter',nextBlock:null}],response:{tenantId:'7'}}
 apis.root={schemaVersion:2,module:'files',uuid:'root',fragment:true,params:['forged'],transaction:{datasource:'Lark'},blocks:[{uuid:'starter',nextBlock:'routed'},
  {uuid:'routed',functionName:'executeFragment',inputs:{fragmentUuid:'child',params:{},routing:{fragmentUuid:'route',params:{}}},outputs:['result'],nextBlock:'probe'},probe],
  response:{child:expr('blocks.routed.outputs.result'),parentTenant:expr('blocks.probe.outputs.tenant'),parentService:expr('blocks.probe.outputs.service')}}
 if(mode==='savepoint'){
  apis.child={...child,transaction:{datasource:'Lark',mode:'savepoint'},blocks:[{uuid:'starter',nextBlock:'fail'},{uuid:'fail',functionName:'assert',inputs:{condition:false,code:'BLOCK_UNIQUE_CONFLICT',message:'controlled failure'},nextBlock:null}],response:{unreachable:true}}
  apis.root.blocks[1].errorNextBlock='probe';apis.root.response={parentTenant:expr('blocks.probe.outputs.tenant'),parentService:expr('blocks.probe.outputs.service')}
 }
 if(mode==='write-proof')apis.route.blocks=[{uuid:'starter',nextBlock:'write'},{uuid:'write',functionName:'update',inputs:{datasource:'Lark',table:'files',fields:{state:'forged'},conditions:[{group:false,fieldName:'id',fieldValue:'1',conditionType:'EQ'}]},outputs:['affected'],nextBlock:null}]
 const query:NonNullable<OrchestrationHandlerOptions['executeSql']>=async statement=>{queryLog.push(dialect.sqlToQuery(statement));return{databaseType:'postgres',rows:[],affectedRows:1}}
 let transactions=0
 const options:OrchestrationHandlerOptions={context:routeContext,resolveCapabilities:()=>({blocks:['executeFragment','probe','assert','update'],modules:['files'],routingFragments:mode==='denied'?[]:['route'],datasources:{Lark:{read:['files'],write:['files']}}}),
  loadApiJson:async uuid=>apis[uuid],executeSql:query,executeTransaction:async(_datasource,run)=>{transactions++;return run(query)},
  blockDefinitions:{probe:{allowedOutputs:['tenant','principal','service'],effect:'read',executor:async({execution})=>({tenant:execution?.databaseScope?.routingTenantId??null,principal:execution?.principal??null,service:execution?.service??null})}}}
 return{queryLog,transactions:()=>transactions,run:()=>executeFragmentCommand({fragmentUuid:'root',params:{forged:{tenantId:'999',service:{id:'attacker'}}}},{...options,context:routeContext})}
}

it('mTLS route contexts preserve service identity and reject a mixed or missing authority',()=>{
 expect(routeContext.principal).toBeUndefined();expect(routeContext.service).toEqual(service)
 for(const invalid of[{databaseScope:{service:'mtls',routingTenantId:'3'}},{service,databaseScope:{service:'mtls',routingTenantId:'0'}},{service,databaseScope:{routingTenantId:'3'}},{service,principal:{tenantId:'3'},databaseScope:{service:'mtls',routingTenantId:'3'}}])expect(()=>createExecutionContext(invalid as Partial<ExecutionContext>)).toThrow()
})
it('a pinned mTLS route changes only the child partition and restores it on the same connection',async()=>{
 const before=process.env.Lark_DATABASE_URL;process.env.Lark_DATABASE_URL='postgres://mock:mock@127.0.0.1/mock'
 try{
  const run=serviceRouteScenario('ok');expect((await run.run()).data).toEqual({child:{tenant:'7',principal:null,service},parentTenant:'3',parentService:service});expect(run.transactions()).toBe(1)
  expect(run.queryLog.filter(row=>row.params[0]==='app.tenant_id').map(row=>row.params[1])).toEqual(['7','3'])
  expect(run.queryLog.filter(row=>row.params[0]==='app.service_scope').map(row=>row.params[1])).toEqual(['mtls','mtls'])
  expect(run.queryLog.filter(row=>row.params[0]==='app.member_id').every(row=>row.params[1]==='')).toBe(true)
 }finally{if(before===undefined)delete process.env.Lark_DATABASE_URL;else process.env.Lark_DATABASE_URL=before}
})
it('a failed routed service SAVEPOINT restores its parent partition and service identity',async()=>{
 const before=process.env.Lark_DATABASE_URL;process.env.Lark_DATABASE_URL='postgres://mock:mock@127.0.0.1/mock'
 try{const run=serviceRouteScenario('savepoint');expect((await run.run()).data).toEqual({parentTenant:'3',parentService:service});expect(run.queryLog.some(row=>row.sql==='ROLLBACK TO SAVEPOINT mokelay_sp_1')).toBe(true);expect(run.queryLog.filter(row=>row.params[0]==='app.tenant_id').map(row=>row.params[1])).toEqual(['7','3'])}
 finally{if(before===undefined)delete process.env.Lark_DATABASE_URL;else process.env.Lark_DATABASE_URL=before}
})
it('unapproved service routing and a mutating proof fail before any SQL execution',async()=>{
 const before=process.env.Lark_DATABASE_URL;process.env.Lark_DATABASE_URL='postgres://mock:mock@127.0.0.1/mock'
 try{for(const mode of['denied','write-proof']as const){const run=serviceRouteScenario(mode);await expect(run.run()).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}});expect(run.transactions()).toBe(0);expect(run.queryLog).toHaveLength(0)}}
 finally{if(before===undefined)delete process.env.Lark_DATABASE_URL;else process.env.Lark_DATABASE_URL=before}
})
