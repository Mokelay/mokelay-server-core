import { expect, it } from 'vitest'
import { createExecutionContext } from '../src/utils/execution-context.js'

it('keeps the host protocol binding immutable without inventing browser or account identity',()=>{
 const protocol={binding:'auth.sso.saml'}
 const context=createExecutionContext({entrypoint:'http',protocol,databaseScope:{authFlow:'pre_auth'}})
 protocol.binding='other'
 expect(context.protocol).toEqual({binding:'auth.sso.saml'})
 expect(Object.isFrozen(context.protocol)).toBe(true)
 expect(context.principal).toBeUndefined();expect(context.browser).toBeUndefined()
 const routed=createExecutionContext({...context,databaseScope:{authFlow:'pre_auth',routingTenantId:'17'}})
 expect(routed.protocol).toEqual(context.protocol);expect(routed.principal).toBeUndefined()
})
it('rejects malformed bindings and mixed Worker/service protocol contexts',()=>{
 for(const input of [
  {entrypoint:'worker',protocol:{binding:'auth.sso.oidc'}},
  {entrypoint:'http',protocol:{binding:'../../internal'}},
  {entrypoint:'http',protocol:{binding:'auth.sso.oidc'},databaseScope:{worker:true}},
  {entrypoint:'http',protocol:{binding:'auth.sso.oidc'},service:{id:'test',authentication:'mtls',binding:'test',providers:[]},databaseScope:{service:'mtls'}},
 ])expect(()=>createExecutionContext(input as any)).toThrow()
})
