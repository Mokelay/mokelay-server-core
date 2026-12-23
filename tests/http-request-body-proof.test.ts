import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { executeHttpRequestBlock, requestApprovedJson } from '../src/utils/blocks/httpRequest.js'
import { canonicalJson, canonicalJsonProcessor } from '../src/utils/processors/canonical_json.js'
import type { ApprovedHttpTarget } from '../src/utils/orchestration-schema.js'
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')
const target: ApprovedHttpTarget = { url:'https://provider.invalid/process',method:'POST',timeoutMs:1000,maxResponseBytes:1024 }
function transport() { const fetch = vi.fn(async () => new Response('{"accepted":true}',{status:202})); vi.stubGlobal('fetch',fetch); return fetch }
afterEach(()=>vi.unstubAllGlobals())
it('matches DSL canonical_json for nested key ordering, UTF-8, arrays and JSON numbers and sends those exact bytes',async()=>{
 const fetch=transport(),planned={z:[-0,1e21,0.000001,{b:'文件😀',a:false}],a:{z:null,y:1}},body={a:{y:1,z:null},z:[0,1e21,0.000001,{a:false,b:'文件😀'}]}
 expect(canonicalJsonProcessor({value:planned,params:[],label:'body'})).toBe(canonicalJson(body))
 expect(await requestApprovedJson({...target,bodySha256:digest(planned)},{body})).toEqual({status:202,data:{accepted:true},errorCode:null})
 expect(fetch).toHaveBeenCalledTimes(1)
 expect((fetch.mock.calls[0] as unknown as [string,RequestInit])[1].body).toBe(canonicalJson(planned))
})
it('rejects source, output key, nested value, array order and numeric changes before network I/O',async()=>{
 const fetch=transport(),body={source:{key:'immutable'},outputs:['mp4','poster'],size:12},approved={...target,bodySha256:digest(body)}
 for(const changed of [{...body,source:{key:'other'}},{...body,outputs:['other','poster']},{...body,source:{key:'immutable',nested:true}},{...body,outputs:['poster','mp4']},{...body,size:13}])await expect(requestApprovedJson(approved,{body:changed})).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
 expect(fetch).not.toHaveBeenCalled()
})
it('requires an explicit JSON body when pinned, distinguishes null and missing, and rejects malformed host digests',async()=>{
 const fetch=transport()
 await expect(requestApprovedJson({...target,bodySha256:digest(null)},{})).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
 for(const bodySha256 of ['', 'a'.repeat(63), 'A'.repeat(64), null, 123])await expect(requestApprovedJson({...target,bodySha256} as ApprovedHttpTarget,{body:null})).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
 expect(fetch).not.toHaveBeenCalled()
 await requestApprovedJson({...target,bodySha256:digest(null)},{body:null})
 expect(fetch).toHaveBeenCalledTimes(1)
})
it('keeps unpinned existing requests compatible and validates JSON before dispatch',async()=>{
 const fetch=transport()
 await requestApprovedJson(target,{})
 await requestApprovedJson(target,{body:{a:1}})
 expect(fetch).toHaveBeenCalledTimes(2)
 for(const body of [{a:undefined},{a:Infinity},[NaN],new Date()])await expect(requestApprovedJson({...target,bodySha256:digest(null)},{body})).rejects.toThrow()
 expect(fetch).toHaveBeenCalledTimes(2)
})
it('DSL input cannot override the host digest, and a forged digest field inside the body grants no authority',async()=>{
 const fetch=transport(),resolve=vi.fn(async()=>({...target,bodySha256:digest({source:'allowed'})}))
 await expect(executeHttpRequestBlock({inputs:{targetRef:'media',body:{source:'denied'},bodySha256:digest({source:'denied'})},resolveHttpTarget:resolve} as never)).rejects.toThrow()
 expect(resolve).not.toHaveBeenCalled()
 await expect(executeHttpRequestBlock({inputs:{targetRef:'media',body:{source:'denied',bodySha256:digest({source:'denied'})}},resolveHttpTarget:resolve} as never)).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
 expect(fetch).not.toHaveBeenCalled()
})

it('accepts only host-selected HTTPS transports with the same request proof, response bounds and redirect rules',async()=>{
 const fallback=transport(),body={id:1},dispatch=vi.fn(async(_url:URL,_init:RequestInit)=>new Response('{"ok":true}'))
 const approved={...target,transport:dispatch,bodySha256:digest(body)}
 await expect(executeHttpRequestBlock({inputs:{targetRef:'internal',transport:'arbitrary'},resolveHttpTarget:async()=>approved} as never)).rejects.toThrow()
 await expect(requestApprovedJson({...approved,url:'http://provider.invalid'},{body})).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
 await expect(requestApprovedJson(approved,{body:{id:2}})).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
 expect(dispatch).not.toHaveBeenCalled()
 expect(await requestApprovedJson(approved,{body})).toEqual({status:200,data:{ok:true},errorCode:null})
 expect(dispatch).toHaveBeenCalledWith(new URL(target.url),expect.objectContaining({method:'POST',body:canonicalJson(body),redirect:'error',signal:expect.any(AbortSignal)}))
 dispatch.mockResolvedValueOnce(new Response('{}',{status:307}))
 expect((await requestApprovedJson(approved,{body})).errorCode).toBe('HTTP_REDIRECT_DENIED')
 expect((await requestApprovedJson({...approved,maxResponseBytes:3},{body})).errorCode).toBe('HTTP_RESPONSE_TOO_LARGE')
 expect(fallback).not.toHaveBeenCalled()
})
