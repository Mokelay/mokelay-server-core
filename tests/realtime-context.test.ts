import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createExecutionContext, type Principal } from '../src/utils/execution-context'

const principal: Principal = {
  tenantId:'1', memberId:'2', accountId:'3', sessionId:'4', sessionGeneration:'1', authVersion:'1',
  sessionFamilyId:randomUUID(), sessionPublicId:randomUUID(), devicePublicId:randomUUID(), deviceId:'5',
  credentialKind:'realtime', realtimeProtocol:'test.v1', clientKind:'web', nativeClientId:null,
}

describe('trusted realtime identity', () => {
  it('pins immutable device and family after the authenticated upgrade', () => {
    const mutable = { ...principal }
    const context = createExecutionContext({ entrypoint:'websocket', principal:mutable })
    mutable.deviceId = '6'
    expect(context.principal?.deviceId).toBe('5')
    expect(Object.isFrozen(context.principal)).toBe(true)
    expect(createExecutionContext({ ...context, principal:{ ...principal,clientKind:'ios',nativeClientId:'client' } }).principal?.clientKind).toBe('ios')
  })
  it('rejects unbound and cross-credential contexts', () => {
    for (const candidate of [{deviceId:'0'}, {sessionFamilyId:undefined}, {sessionPublicId:'x'}, {realtimeProtocol:''},
      {nativeClientId:'native'}, {clientKind:'ios' as const}, {accessTokenId:'2'}, {credentialKind:'cookie' as const}]) {
      expect(() => createExecutionContext({ entrypoint:'websocket', principal:{...principal,...candidate} })).toThrow()
    }
  })
  it('rejects HTTP, pre-auth, browser or job authority without forbidding scoped business reads', () => {
    for (const entrypoint of ['http','internal','worker'] as const) expect(() => createExecutionContext({ principal,entrypoint })).toThrow()
    const ws = {principal,entrypoint:'websocket' as const}
    expect(() => createExecutionContext({...ws,databaseScope:{authFlow:'pre_auth'}})).toThrow()
    expect(() => createExecutionContext({...ws,browser:{id:'1',publicId:randomUUID()}})).toThrow()
    expect(() => createExecutionContext({...ws,databaseScope:{worker:true}})).toThrow()
    expect(createExecutionContext({...ws,databaseScope:{subject:{tenantId:'2',memberId:'3'}}}).principal).toEqual(principal)
  })
})
