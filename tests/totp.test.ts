import { expect, it, vi } from 'vitest'
import { executeVerifyTotpBlock, verifyTotpInputs } from '../src/utils/blocks/verifyTotp.js'
import type { BlockExecutorInput } from '../src/utils/orchestration-schema.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { redactDebugValue } from '../src/utils/debug.js'
const seeds={sha1:'12345678901234567890',sha256:'12345678901234567890123456789012',sha512:'1234567890123456789012345678901234567890123456789012345678901234'}
function input(inputs:Record<string,unknown>,extra:Partial<BlockExecutorInput>={}):BlockExecutorInput{return{inputs:{credentialRef:'vault://fixture',...inputs},block:{uuid:'totp',functionName:'verifyTotp',inputs:{},nextBlock:null},executeSql:vi.fn(),processValue:vi.fn(),invokeFragment:vi.fn(),resolveCredential:async()=>Buffer.from(seeds.sha1),...extra}}
it('matches all 18 independent RFC 6238 Appendix B vectors, including dates after 2038',async()=>{
  // https://www.rfc-editor.org/rfc/rfc6238#appendix-B
  const rows:[number,string,string,string][]=[[59,'94287082','46119246','90693936'],[1111111109,'07081804','68084774','25091201'],[1111111111,'14050471','67062674','99943326'],[1234567890,'89005924','91819424','93441116'],[2000000000,'69279037','90698825','38618901'],[20000000000,'65353130','77737706','47863826']]
  for(const [seconds,...codes] of rows)for(const [index,algorithm] of (['sha1','sha256','sha512'] as const).entries())expect(await executeVerifyTotpBlock(input({at:new Date(seconds*1000).toISOString(),code:codes[index],digits:8,window:0,algorithm},{resolveCredential:async()=>Buffer.from(seeds[algorithm])}))).toEqual({valid:true,step:String(Math.floor(seconds/30))})
})
it('checks the complete allowed time window and never trims codes or consumes a time step',async()=>{
  const at='1970-01-01T00:00:59Z',options={at,code:'287082',window:0}
  expect(await executeVerifyTotpBlock(input(options))).toEqual({valid:true,step:'1'})
  expect(await executeVerifyTotpBlock(input({...options,at:'1970-01-01T00:01:00Z',window:1}))).toEqual({valid:true,step:'1'})
  expect(await executeVerifyTotpBlock(input({...options,at:'1970-01-01T00:01:30Z',window:1}))).toEqual({valid:false,step:null})
  expect(await executeVerifyTotpBlock(input({...options,at:'1970-01-01T00:00:29Z',window:1}))).toEqual({valid:true,step:'1'})
  expect(await executeVerifyTotpBlock(input({...options,code:'94287082'}))).toEqual({valid:false,step:null})
  await expect(executeVerifyTotpBlock(input({...options,code:' 287082'}))).rejects.toThrow()
  expect(await executeVerifyTotpBlock(input(options))).toEqual({valid:true,step:'1'})
})
it('uses only an authorized secret reference, keeps key material private and preserves host buffers',async()=>{
  const secret=Buffer.from(seeds.sha1),resolver=vi.fn(async()=>secret),options={at:'1970-01-01T00:00:59Z',code:'287082'}
  expect(await executeVerifyTotpBlock(input(options,{resolveCredential:resolver}))).toEqual({valid:true,step:'1'});expect(resolver).toHaveBeenCalledWith('vault://fixture','verifyTotp');expect(secret.toString()).toBe(seeds.sha1)
  await expect(executeVerifyTotpBlock(input(options,{resolveCredential:undefined}))).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
  for(const length of [0,15,65])await expect(executeVerifyTotpBlock(input(options,{resolveCredential:async()=>new Uint8Array(length)}))).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
})
it('prevalidates bounded parameters and checks host cancellation before and after secret resolution',async()=>{
  const base={credentialRef:'vault://fixture',code:'287082'}
  for(const bad of [{window:3},{window:-1},{periodSeconds:0},{digits:7},{algorithm:'md5'},{secret:'plaintext'},{at:'not-a-date'}])expect(verifyTotpInputs.safeParse({...base,...bad}).success).toBe(false)
  await expect(executeVerifyTotpBlock(input({...base,at:'1969-12-31T23:59:59Z'}))).rejects.toThrow()
  const controller=new AbortController(),context=createExecutionContext({signal:controller.signal})
  await expect(executeVerifyTotpBlock(input(base,{execution:context,resolveCredential:async()=>{controller.abort();return Buffer.from(seeds.sha1)}}))).rejects.toMatchObject({data:{code:'RUNTIME_CANCELLED'}})
  const resolver=vi.fn(async()=>Buffer.from(seeds.sha1));await expect(executeVerifyTotpBlock(input(base,{execution:context,resolveCredential:resolver}))).rejects.toThrow();expect(resolver).not.toHaveBeenCalled()
})
it('redacts protocol value fields and one-time recovery-code bundles without hiding error codes',()=>{
  for(const method of ['totp','recovery_code','channel_otp'])expect(redactDebugValue({request:{method,value:'sensitive-proof'}})).toEqual({request:{method,value:'[redacted]'}})
  expect(redactDebugValue({batch_id:'public-id',codes:['once-only'],requires_acknowledgement:true})).toEqual({batch_id:'public-id',codes:'[redacted]',requires_acknowledgement:true})
  expect(redactDebugValue({error:{code:'INVALID_VERIFICATION'}})).toEqual({error:{code:'INVALID_VERIFICATION'}})
})
