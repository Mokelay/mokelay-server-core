import { expect, it, vi } from 'vitest'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import type { OrchestrationHandlerOptions } from '../src/utils/orchestration-schema.js'
const proof={uuid:'proof',functionName:'secretCrypto',inputs:{operation:'hmac',credentialRef:'approved',data:'digest'},outputs:['value'],nextBlock:null}
const fragment=(uuid:string,blocks:unknown[],params:string[]=[])=>({schemaVersion:2,module:'files',uuid,fragment:true,params,blocks:[{uuid:'starter',nextBlock:(blocks[0] as {uuid:string})?.uuid??null},...blocks],response:{ok:true}})
const policy={blocks:['secretCrypto','executeFragment'],modules:['files'],datasources:{}}
const context=createExecutionContext({entrypoint:'worker',principal:{tenantId:'1'},databaseScope:{worker:true},job:{publicId:'10000000-0000-4000-8000-000000000001',token:'10000000-0000-4000-8000-000000000002',owner:'worker',kind:'example',phase:'prepare',attempt:1}})
it('supplies actual nested API and node IDs with original context; payload cannot impersonate the issuing location',async()=>{
 const source={apiUuid:'approved-grant',blockUuid:'proof'},resolver=vi.fn(async(_r,_o,_m,_c,source)=>{expect(Object.isFrozen(source)).toBe(true);return new Uint8Array(32)})
 const child=fragment('actual-child',[proof],['source']),root=fragment('root',[{uuid:'call',functionName:'executeFragment',inputs:{fragmentUuid:'actual-child',params:{source}},outputs:['result'],nextBlock:null}])
 await executeFragmentCommand({fragmentUuid:'root',params:{}},{context,loadApiJson:async id=>id==='root'?root:child,resolveCapabilities:()=>policy,resolveCredential:resolver})
 expect(resolver).toHaveBeenCalledWith('approved','hmac','files',expect.objectContaining({traceId:context.traceId,job:context.job}),{apiUuid:'actual-child',blockUuid:'proof'})
})
it('host can pin a single issuing node and deny the same credential at a sibling block or another API',async()=>{
 const resolver:NonNullable<OrchestrationHandlerOptions['resolveCredential']>=async(_r,_o,_m,_c,source)=>{if(source?.apiUuid!=='grant'||source.blockUuid!=='proof')throw Error('Location not approved');return new Uint8Array(32)}
 const run=(name:string,node=proof)=>executeFragmentCommand({fragmentUuid:name,params:{}},{context,loadApiJson:async()=>fragment(name,[node]),resolveCapabilities:()=>policy,resolveCredential:resolver})
 await expect(run('grant')).resolves.toMatchObject({data:{ok:true}})
 await expect(run('other')).rejects.toThrow('Location not approved')
 await expect(run('grant',{...proof,uuid:'another-node'})).rejects.toThrow('Location not approved')
})
it('keeps existing four-argument credential resolvers source compatible',async()=>{
 const resolver:NonNullable<OrchestrationHandlerOptions['resolveCredential']>=async(reference,operation,module,execution)=>{expect([reference,operation,module,execution.traceId]).toEqual(['approved','hmac','files',context.traceId]);return new Uint8Array(32)}
 await expect(executeFragmentCommand({fragmentUuid:'legacy',params:{}},{context,loadApiJson:async()=>fragment('legacy',[proof]),resolveCapabilities:()=>policy,resolveCredential:resolver})).resolves.toMatchObject({data:{ok:true}})
})
