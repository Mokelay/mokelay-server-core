import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it } from 'vitest'
import { createExecutionContext, assertExecutionActive } from '../src/utils/execution-context.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import { applicationReleaseSchema, assetDigest, loadApplicationRelease } from '../src/utils/application-release.js'
import { initializeTransactionContext, type TransactionSqlExecutor } from '../src/utils/db.js'
const staff=()=>({issuer:'https://staff.example.test',subject:'reviewer',sessionId:'sid',tokenId:'jti',authTime:new Date(Date.now()-60000).toISOString(),mfaAt:new Date().toISOString(),expiresAt:new Date(Date.now()+120000).toISOString(),scopes:['support.auth.recovery.review']})
it('nested Fragments preserve immutable workforce identity despite forged client fields',async()=>{
 const proof=staff(),context=createExecutionContext({staff:proof,databaseScope:{staff:'workforce'}})
 const child={schemaVersion:2,module:'sample',uuid:'child',fragment:true,params:['staff'],blocks:[{uuid:'starter',nextBlock:null}],response:{subject:{template:'{{staff.subject}}'},supplied:{template:'{{params.staff.subject}}'}}}
 const root={schemaVersion:2,module:'sample',uuid:'root',fragment:true,params:['staff'],blocks:[{uuid:'starter',nextBlock:'call'},{uuid:'call',functionName:'executeFragment',inputs:{fragmentUuid:'child',params:{staff:{template:'{{params.staff}}'}}},outputs:['result'],nextBlock:null}],response:{value:{template:'{{blocks.call.outputs.result}}'}}}
 proof.scopes.push('forged')
 const result=await executeFragmentCommand({fragmentUuid:'root',params:{staff:{subject:'attacker'}}},{context,loadApiJson:async uuid=>uuid==='root'?root:child,resolveCapabilities:()=>({modules:['sample'],blocks:['executeFragment'],datasources:{}})})
 expect(result.data).toEqual({value:{subject:'reviewer',supplied:'attacker'}})
 expect(context.staff!.scopes).toEqual(['support.auth.recovery.review']);expect(Object.isFrozen(context.staff!.scopes)).toBe(true)
})
it('workforce authentication rejects mixed authority and unproved database scopes',()=>{
 const valid={staff:staff(),databaseScope:{staff:'workforce' as const}}
 for(const extra of [{principal:{tenantId:'1'}},{browser:{id:'1',publicId:'00000000-0000-4000-8000-000000000001'}},{databaseScope:{staff:'workforce' as const,authFlow:'pre_auth' as const}},{databaseScope:{staff:'workforce' as const,worker:true}},{databaseScope:{staff:'workforce' as const,service:'mtls' as const}},{databaseScope:{}},{staff:{...staff(),scopes:['duplicate','duplicate']}}])expect(()=>createExecutionContext({...valid,...extra})).toThrow()
 expect(()=>createExecutionContext({databaseScope:{staff:'workforce'}})).toThrow()
 expect(createExecutionContext({...valid,databaseScope:{staff:'workforce',routingTenantId:'7'}}).principal).toBeUndefined()
})
it('staff proof expiration and MFA freshness constrain the execution deadline',()=>{
 const proof=staff(),context=createExecutionContext({staff:proof,databaseScope:{staff:'workforce'},deadline:Date.now()+1000000})
 expect(context.deadline).toBe(Date.parse(proof.expiresAt))
 const old={...proof,authTime:new Date(Date.now()-600000).toISOString(),mfaAt:new Date(Date.now()-300001).toISOString()}
 expect(()=>assertExecutionActive(createExecutionContext({staff:old,databaseScope:{staff:'workforce'}}))).toThrow()
})
it('a reused connection clears workforce scope when the next transaction is ordinary',async()=>{
 const rows:unknown[][]=[]
 const query:TransactionSqlExecutor=async value=>{rows.push(new PgDialect().sqlToQuery(value).params);return{databaseType:'postgres',rows:[]}}
 await initializeTransactionContext(query,{rls:true,context:createExecutionContext({staff:staff(),databaseScope:{staff:'workforce',routingTenantId:'7'}})})
 expect(rows).toContainEqual(['app.staff_scope','workforce']);expect(rows).toContainEqual(['app.tenant_id','7'])
 rows.length=0
 await initializeTransactionContext(query,{rls:true,context:createExecutionContext({principal:{tenantId:'8'}})})
 expect(rows).toContainEqual(['app.staff_scope','']);expect(rows).toContainEqual(['app.tenant_id','8'])
})
it('staff release policies cannot be omitted or attached to another credential kind',()=>{
 const entry={uuid:'entry',module:'sample',method:'POST',path:'/api/sample/entry',auth:'staff',transport:'json',origin:{method:'POST',path:'/old',operationId:'review'}}
 const manifest={schemaVersion:1,application:'sample',releaseId:'v1',status:'published',assets:[],http:[entry]}
 expect(applicationReleaseSchema.safeParse(manifest).success).toBe(false)
 expect(applicationReleaseSchema.safeParse({...manifest,http:[{...entry,staffPolicy:'sample.review'}]}).success).toBe(true)
 expect(applicationReleaseSchema.safeParse({...manifest,http:[{...entry,auth:'session',staffPolicy:'sample.review'}]}).success).toBe(false)
})
it('release preflight applies workforce capabilities to the dependency closure',async()=>{
 const endpoint={schemaVersion:2,module:'sample',uuid:'entry',method:'POST',request:{header:[],query:[],body:[]},blocks:[{uuid:'starter',nextBlock:'call'},{uuid:'call',functionName:'executeFragment',inputs:{fragmentUuid:'child',params:{}},outputs:['result'],nextBlock:null}],response:{ok:true}}
 const child={schemaVersion:2,module:'sample',uuid:'child',fragment:true,params:[],blocks:[{uuid:'starter',nextBlock:null}],response:{ok:true}}
 const files={'apis/entry.json':JSON.stringify(endpoint),'apis/fragment/child.json':JSON.stringify(child)}
 const manifest={schemaVersion:1,application:'sample',releaseId:'v1',status:'published',assets:Object.entries(files).map(([path,value])=>({path,sha256:assetDigest(value),kind:path.includes('fragment')?'fragment':'endpoint',module:'sample',uuid:path.includes('fragment')?'child':'entry'})),http:[{uuid:'entry',module:'sample',method:'POST',path:'/api/sample/entry',auth:'staff',staffPolicy:'sample.review',transport:'json',origin:{method:'POST',path:'/old',operationId:'review'}}]}
 const seen:boolean[]=[]
 await expect(loadApplicationRelease(manifest,async path=>files[path as keyof typeof files]!,{resolveCapabilities:(_module,context)=>{
  seen.push(Boolean(context.staff));return{modules:['sample'],blocks:context.staff?[]:['executeFragment'],datasources:{}}
 }})).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
 expect(seen).toContain(true)
})
