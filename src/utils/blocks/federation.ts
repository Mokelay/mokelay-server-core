import { z } from 'zod'
import { timingSafeEqual } from 'node:crypto'
import type { BlockExecutor, BlockExecutorInput } from '../orchestration-schema.js'
import { assertExecutionActive } from '../execution-context.js'
import { mokelayError } from '../mokelay-error.js'
import { authorizeOidc, exchangeOidc } from '../federation/oidc.js'
import { authorizeSaml, verifySaml } from '../federation/saml.js'
import type { FederationSecrets } from '../federation/types.js'
const endpoint=z.string().url().max(2048)
const ref=z.string().min(1).max(512)
export const federationProfileSchema=z.discriminatedUnion('protocol',[
 z.object({protocol:z.literal('oidc'),issuer:endpoint,clientId:z.string().min(1).max(255),credentialRef:ref,authorizationEndpoint:endpoint,tokenEndpoint:endpoint,jwksUri:endpoint}).strict(),
 z.object({protocol:z.literal('saml'),issuer:z.string().min(1).max(1024),clientId:z.string().min(1).max(1024),ssoUrl:endpoint,certificate:z.string().min(100).max(16384)}).strict()
])
const request=z.object({id:z.string().regex(/^_[A-Za-z0-9_-]{16,128}$/),createdAt:z.string().datetime({offset:true})}).strict()
export const federationCheckInputs=z.object({profile:federationProfileSchema}).strict()
export const federationAuthorizeInputs=z.object({profile:federationProfileSchema,secretReference:ref,request}).strict()
export const federationVerifyInputs=federationAuthorizeInputs.extend({state:z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),response:z.string().min(1).max(131072)}).strict()
const secretsSchema=z.object({state:z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),nonce:z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),verifier:z.string().regex(/^[A-Za-z0-9_-]{43,128}$/)}).strict()
async function profileFor(input:BlockExecutorInput,profile:z.infer<typeof federationProfileSchema>){
 if(input.execution)assertExecutionActive(input.execution)
 if(!input.resolveFederationProfile)throw mokelayError('RUNTIME_CAPABILITY_DENIED','宿主未登记联邦认证能力。',403)
 const approved=await input.resolveFederationProfile(profile)
 if(input.execution)assertExecutionActive(input.execution)
 // Host approval cannot silently retarget the configured issuer/client/protocol.
 if(approved.protocol!==profile.protocol||approved.issuer!==profile.issuer||approved.clientId!==profile.clientId)throw mokelayError('RUNTIME_CAPABILITY_DENIED','身份源宿主批准结果不一致。',403)
 return approved
}
function requireFreshRequest(value: { createdAt: string }) { const at=Date.parse(value.createdAt),now=Date.now(); if(at>now+5000||at<now-300000)throw mokelayError('RUNTIME_CONTEXT_INVALID','协议事务已经到期。',400) }
async function readSecrets(input:BlockExecutorInput,reference:string):Promise<FederationSecrets>{
 if(!input.resolveCredential)throw mokelayError('RUNTIME_CAPABILITY_DENIED','宿主未登记协议保险库。',403)
 const bytes=Buffer.from(await input.resolveCredential(reference,'federation'))
 try{if(bytes.length>2048)throw Error('invalid');return secretsSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)))}
 catch{throw mokelayError('RUNTIME_CONTEXT_INVALID','协议临时材料不可用。',503)}finally{bytes.fill(0)}
}
/**
 * @serverBlockDoc
 * {"version":1,"functionName":"federationCheck","displayName":"校验身份源协议配置","category":"integration","description":"通过宿主按租户批准的端点和凭据边界校验配置，返回登记回调；不访问或修改身份源业务表。","inputs":[{"key":"profile","type":"object","required":true}],"outputs":[{"key":"valid","type":"boolean"},{"key":"redirectUri","type":"string"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"宿主未批准协议配置、端点或凭据。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":false},{"key":"sideEffect","value":"external"}],"examples":[]}
 */
export const executeFederationCheckBlock:BlockExecutor=async input=>{
 const p=federationCheckInputs.parse(input.inputs),profile=await profileFor(input,p.profile)
 return{valid:true,redirectUri:profile.redirectUri}
}
/**
 * @serverBlockDoc
 * {"version":1,"functionName":"federationAuthorize","displayName":"生成联邦认证跳转","category":"integration","description":"OIDC state/nonce/PKCE 或 SAML AuthnRequest；临时材料仅从宿主保险库读取。事务预留与版本绑定由 DSL 承担。","inputs":[{"key":"profile","type":"object","required":true},{"key":"secretReference","type":"string","required":true},{"key":"request","type":"object","required":true}],"outputs":[{"key":"redirectUrl","type":"string"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"宿主未批准协议配置、端点或凭据。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":false},{"key":"sideEffect","value":"external"}],"examples":[]}
 */
export const executeFederationAuthorizeBlock:BlockExecutor=async input=>{
 const p=federationAuthorizeInputs.parse(input.inputs),profile=await profileFor(input,p.profile),secrets=await readSecrets(input,p.secretReference)
 requireFreshRequest(p.request)
 const redirectUrl=profile.protocol==='oidc'?await authorizeOidc(profile,secrets,profile.fetch):await authorizeSaml(profile,p.request,secrets.state)
 if(input.execution)assertExecutionActive(input.execution)
 return{redirectUrl}
}
/**
 * @serverBlockDoc
 * {"version":1,"functionName":"federationVerify","displayName":"验证联邦认证响应","category":"integration","description":"严格验证 OIDC 签名/issuer/audience/nonce/PKCE 或 SAML 双重签名/接收方/关联/时效，返回最小候选证明；持久防重放和身份映射由 DSL 事务完成。","inputs":[{"key":"profile","type":"object","required":true},{"key":"secretReference","type":"string","required":true},{"key":"request","type":"object","required":true},{"key":"state","type":"string","required":true},{"key":"response","type":"string","required":true}],"outputs":[{"key":"valid","type":"boolean"},{"key":"proof","type":"object|null"}],"errors":[{"code":"RUNTIME_CAPABILITY_DENIED","description":"宿主未批准协议配置、端点或凭据。"}],"config":[],"runtime":[{"key":"requiresDatasource","value":false},{"key":"sideEffect","value":"external"}],"examples":[]}
 */
export const executeFederationVerifyBlock:BlockExecutor=async input=>{
 const p=federationVerifyInputs.parse(input.inputs),profile=await profileFor(input,p.profile),secrets=await readSecrets(input,p.secretReference)
 requireFreshRequest(p.request)
 const expected=Buffer.from(secrets.state),observed=Buffer.from(p.state)
 if(expected.length!==observed.length||!timingSafeEqual(expected,observed))return{valid:false,proof:null}
 try{
  const proof=profile.protocol==='oidc'?await exchangeOidc(profile,secrets,p.response,profile.fetch):await verifySaml(profile,p.request,p.response)
  if(input.execution)assertExecutionActive(input.execution)
  return{valid:true,proof}
 }catch{
  if(input.execution)assertExecutionActive(input.execution)
  // Do not leak provider descriptions, tokens, raw XML or credential-bearing URLs.
  return{valid:false,proof:null}
 }
}
