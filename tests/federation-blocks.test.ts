import {expect,it,vi} from 'vitest'
import {executeFederationCheckBlock,executeFederationAuthorizeBlock,executeFederationVerifyBlock,federationProfileSchema} from '../src/utils/blocks/federation.js'
import {createExecutionContext} from '../src/utils/execution-context.js'
import {blockDefinitions} from '../src/utils/blocks/index.js'
import {redactDebugValue} from '../src/utils/debug.js'
import type {BlockExecutorInput} from '../src/utils/orchestration-schema.js'
const profile={protocol:'oidc' as const,issuer:'https://idp.test',clientId:'client',credentialRef:'vault://provider',authorizationEndpoint:'https://idp.test/authorize',tokenEndpoint:'https://idp.test/token',jwksUri:'https://idp.test/jwks'}
const secrets={state:'s'.repeat(43),nonce:'n'.repeat(43),verifier:'v'.repeat(43)}
const request={id:'_0123456789abcdef',createdAt:new Date().toISOString()}
function input(extra:Partial<BlockExecutorInput>={}):BlockExecutorInput{return{block:{uuid:'federation',functionName:'federationAuthorize',inputs:{},nextBlock:null},inputs:{profile,secretReference:'vault://temporary',request},executeSql:vi.fn(),processValue:vi.fn(),invokeFragment:vi.fn(),resolveCredential:async()=>Buffer.from(JSON.stringify(secrets)),resolveFederationProfile:async p=>({...p,redirectUri:'https://app.test/callback',algorithms:['RS256'],clientSecret:'private-client-secret',fetch:vi.fn()}),...extra}}
it('requires host approval and rejects inline secrets or unregistered configuration fields',async()=>{
 await expect(executeFederationCheckBlock(input({inputs:{profile},resolveFederationProfile:undefined}))).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
 for(const field of ['clientSecret','redirectUri','loopbackTest','fetch','discoveryUrl'])expect(federationProfileSchema.safeParse({...profile,[field]:'untrusted'}).success).toBe(false)
 const changed=input();changed.resolveFederationProfile=async p=>({...p,issuer:'https://different.test',redirectUri:'https://app.test',algorithms:['RS256'],fetch:vi.fn()})
 await expect(executeFederationAuthorizeBlock(changed)).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
})
it('builds PKCE authorization from vault material without modifying the host buffer or performing exchange',async()=>{
 const bytes=Buffer.from(JSON.stringify(secrets)),resolver=vi.fn(async()=>bytes),ctx=input({resolveCredential:resolver})
 const result=await executeFederationAuthorizeBlock(ctx),url=new URL(result.redirectUrl as string)
 expect(url.searchParams.get('state')).toBe(secrets.state);expect(url.searchParams.get('nonce')).toBe(secrets.nonce);expect(url.searchParams.get('code_challenge_method')).toBe('S256');expect(bytes.toString()).toBe(JSON.stringify(secrets));expect(resolver).toHaveBeenCalledWith('vault://temporary','federation')
 expect(JSON.stringify(result)).not.toContain('private-client-secret');expect(JSON.stringify(result)).not.toContain(secrets.verifier)
})
it('rejects mismatched state without token exchange, and rejects expired temporary requests',async()=>{
 const fetch=vi.fn(),ctx=input({resolveFederationProfile:async p=>({...p,redirectUri:'https://app.test/callback',algorithms:['RS256'],clientSecret:'private-client-secret',fetch})});ctx.inputs={...ctx.inputs,state:'wrong'.repeat(10),response:'code'}
 expect(await executeFederationVerifyBlock(ctx)).toEqual({valid:false,proof:null});expect(fetch).not.toHaveBeenCalled()
 ctx.inputs={...ctx.inputs,request:{...request,createdAt:new Date(Date.now()-600000).toISOString()}}
 await expect(executeFederationVerifyBlock(ctx)).rejects.toThrow('到期')
})
it('checks cancellation and masks all callback credentials and proof output',async()=>{
 const controller=new AbortController(),ctx=input({execution:createExecutionContext({signal:controller.signal}),resolveCredential:async()=>{controller.abort();return Buffer.from(JSON.stringify(secrets))}})
 await expect(executeFederationAuthorizeBlock(ctx)).rejects.toThrow()
 const def=blockDefinitions.federationVerify!;expect(def.effect).toBe('external')
 const value=redactDebugValue({state:secrets.state,response:'sensitive-assertion',profile,secretReference:'vault://temporary'},def.sensitiveInputs)
 expect(JSON.stringify(value)).not.toContain('sensitive-assertion');expect(JSON.stringify(value)).not.toContain('idp.test')
 expect(redactDebugValue({valid:true,proof:{subject:'private-subject'}},def.sensitiveOutputs)).toEqual({valid:true,proof:'[redacted]'})
 const redirect=redactDebugValue({redirect_url:'https://idp.test/authorize?state=private-state&nonce=private-nonce&code_challenge=private-challenge&SAMLRequest=private-request',state:'private-state',nonce:'private-nonce',response:'private-code'})
 expect(JSON.stringify(redirect)).not.toContain('private-')
 expect(redactDebugValue({state:'pending'})).toEqual({state:'pending'})
})
