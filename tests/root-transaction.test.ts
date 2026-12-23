import {createServer} from 'node:http'
import type {AddressInfo} from 'node:net'
import {createApp,createRouter,toNodeListener} from 'h3'
import {afterEach,expect,it,vi} from 'vitest'
import {createExecutionContext} from '../src/utils/execution-context.js'
import {createMokelayOrchestrationHandler,executeFragmentCommand} from '../src/utils/orchestration.js'
import type {OrchestrationHandlerOptions} from '../src/utils/orchestration-schema.js'
const call=(uuid:string,fragmentUuid:string,nextBlock:string|null=null,extra={})=>({uuid,functionName:'executeFragment',inputs:{fragmentUuid,params:{},...extra},outputs:['result'],nextBlock})
const fragment=(uuid:string,blocks:unknown[]=[],extra:Record<string,unknown>={})=>({schemaVersion:2,module:'test',fragment:true,uuid,params:[],blocks:[{uuid:'starter',nextBlock:(blocks[0]as{uuid?:string})?.uuid??null},...blocks],response:{ok:true},...extra})
const rootTx={datasource:'Lark',mode:'root',isolationLevel:'repeatable read'}
const write={uuid:'write',functionName:'update',inputs:{datasource:'Lark',table:'items',fields:{value:1},conditions:[{group:false,fieldName:'id',conditionType:'EQ',fieldValue:'1'}]},nextBlock:null}
function setup(apis:Record<string,unknown>,extra:OrchestrationHandlerOptions={}){
 vi.stubEnv('Lark_DATABASE_URL','postgres://mock:mock@localhost/mock')
 const query=vi.fn(async()=>({databaseType:'postgres'as const,rows:[],affectedRows:1}))
 const transaction=vi.fn<(datasource:string,options:Parameters<NonNullable<OrchestrationHandlerOptions['executeTransaction']>>[2])=>void>()
 const runner:NonNullable<OrchestrationHandlerOptions['executeTransaction']>=async(name,run,options)=>{transaction(name,options);return run(query)}
 const options:OrchestrationHandlerOptions & {context:ReturnType<typeof createExecutionContext>}={loadApiJson:async uuid=>apis[uuid],executeSql:query,executeTransaction:runner,resolveCapabilities:()=>({blocks:['executeFragment','for_each_controller','update'],modules:['test'],datasources:{Lark:{read:['items'],write:['items']}}}),...extra,context:extra.context??createExecutionContext({entrypoint:'internal',principal:{tenantId:'1'}})}
 return{query,transaction,options,run:()=>executeFragmentCommand({fragmentUuid:'gateway',params:{}},options)}
}
afterEach(()=>vi.unstubAllEnvs())
it('root mode begins the requested transaction from a nontransactional wrapper and descendants still join',async()=>{
 const s=setup({gateway:fragment('gateway',[call('first','snapshot')]),snapshot:fragment('snapshot',[call('nested','leaf')],{transaction:rootTx}),leaf:fragment('leaf',[write])})
 expect((await s.run()).data).toEqual({ok:true});expect(s.transaction).toHaveBeenCalledOnce();expect(s.query).toHaveBeenCalledOnce()
 expect(s.transaction.mock.calls[0][1]).toMatchObject({isolationLevel:'repeatable read',rls:true})
})
it('rejects a parent transaction before any earlier write',async()=>{
 const s=setup({gateway:fragment('gateway',[{...write,nextBlock:'later'},call('later','snapshot')],{transaction:{datasource:'Lark'}}),snapshot:fragment('snapshot',[],{transaction:rootTx})})
 await expect(s.run()).rejects.toMatchObject({data:{code:'TRANSACTION_PARENT_FORBIDDEN'}})
 expect(s.transaction).not.toHaveBeenCalled();expect(s.query).not.toHaveBeenCalled()
})
it('a nontransactional intermediary cannot hide inherited transaction ancestry',async()=>{
 const s=setup({gateway:fragment('gateway',[call('middle','middle')],{transaction:{datasource:'Lark'}}),middle:fragment('middle',[call('target','snapshot')]),snapshot:fragment('snapshot',[],{transaction:rootTx})})
 await expect(s.run()).rejects.toMatchObject({data:{code:'TRANSACTION_PARENT_FORBIDDEN'}});expect(s.transaction).not.toHaveBeenCalled()
})
it('checks a shared fragment on both direct and transactional paths without a warm-map bypass',async()=>{
 for(const reverse of [false,true]){
  const s=setup({gateway:fragment('gateway',[call('first',reverse?'parent':'snapshot','second'),call('second',reverse?'snapshot':'parent')]),parent:fragment('parent',[call('nested','snapshot')],{transaction:{datasource:'Lark'}}),snapshot:fragment('snapshot',[],{transaction:rootTx})})
  await expect(s.run()).rejects.toMatchObject({data:{code:'TRANSACTION_PARENT_FORBIDDEN'}});expect(s.transaction).not.toHaveBeenCalled()
 }
})
it('bounded iteration also rejects root children under an existing transaction',async()=>{
 const each={uuid:'each',type:'controller',functionName:'for_each_controller',inputs:{fragmentUuid:'snapshot',items:[1],params:{},maxItems:1},nodes:[{uuid:'done',value:'done',nextBlock:null}]}
 const s=setup({gateway:fragment('gateway',[each],{transaction:{datasource:'Lark'}}),snapshot:fragment('snapshot',[],{transaction:rootTx})})
 await expect(s.run()).rejects.toMatchObject({data:{code:'TRANSACTION_PARENT_FORBIDDEN'}});expect(s.transaction).not.toHaveBeenCalled()
})
it('approved read-scope proof edges cannot hide a root transaction',async()=>{
 const s=setup({gateway:fragment('gateway',[call('scoped','leaf',null,{readScope:{fragmentUuid:'proof',params:{}}})],{transaction:{datasource:'Lark'}}),leaf:fragment('leaf'),proof:fragment('proof',[],{transaction:rootTx})},{resolveCapabilities:()=>({blocks:['executeFragment'],modules:['test'],datasources:{Lark:{read:[],write:[]}},readScopes:{proof:{fragments:['leaf'],blocks:[],datasources:{Lark:{read:[]}}}}})})
 await expect(s.run()).rejects.toMatchObject({data:{code:'TRANSACTION_PARENT_FORBIDDEN'}});expect(s.transaction).not.toHaveBeenCalled()
})
it('runtime rejects root nesting through a legacy HTTP entry before parameter processing or any child node',async()=>{
 const s=setup({
  legacy:{uuid:'legacy',method:'POST',blocks:[{uuid:'starter',nextBlock:'enter'},call('enter','gateway')],response:{ok:true}},
  gateway:fragment('gateway',[call('nested','snapshot')],{transaction:{datasource:'Lark'}}),
  snapshot:fragment('snapshot',[write],{transaction:rootTx,params:['missing']})
 })
 // Legacy endpoints intentionally do not use the v2 compiler. The runtime must
 // still enforce the boundary when they enter v2 Fragments.
 const app=createApp(),router=createRouter();router.use('/api/:apiJsonUuid',createMokelayOrchestrationHandler(s.options));app.use(router)
 const server=createServer(toNodeListener(app))
 try {
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  const response=await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/legacy`,{method:'POST'})
  expect(await response.json()).toMatchObject({ok:false,error:{code:'TRANSACTION_PARENT_FORBIDDEN'}})
  expect(s.transaction).toHaveBeenCalledOnce();expect(s.query).not.toHaveBeenCalled()
 } finally {if(server.listening) await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))}
})
it('unknown transaction modes do not turn into implicit requires-new execution',async()=>{
 const s=setup({gateway:fragment('gateway',[],{transaction:{datasource:'Lark',mode:'requires-new'}})})
 await expect(s.run()).rejects.toMatchObject({data:{code:'API_JSON_INVALID_SCHEMA'}});expect(s.transaction).not.toHaveBeenCalled()
})
