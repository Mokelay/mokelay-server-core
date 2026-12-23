import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { afterEach, expect, it } from 'vitest'
import { readS3ObjectStream } from '../src/utils/s3-object-stream.js'
const closes: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of closes.splice(0)) await close() })
async function store(bytes = Buffer.from('Binary\u0000附件\r\n😀')) {
 const state = { mode: 'valid', closed: false }, requests: {range: unknown;version: string|null;etag: unknown}[] = []
 const server = createServer((req,res) => {
  const url=new URL(req.url!,'http://controlled.invalid'),range=req.headers.range
  requests.push({range,version:url.searchParams.get('versionId'),etag:req.headers['if-match']})
  if(!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')){res.writeHead(403);res.end();return}
  if(state.mode==='not_found'){res.writeHead(404);res.end('<Error><Code>NoSuchKey</Code></Error>');return}
  if(state.mode==='private_error'){res.writeHead(503);res.end('<Error><Code>Unavailable</Code><Message>private-provider-secret</Message></Error>');return}
  const match=range&&/^bytes=(\d+)-(\d+)$/.exec(range),start=match?Number(match[1]):0,end=match?Number(match[2]):bytes.length-1
  const body=bytes.subarray(start,end+1),headers:Record<string,string>={'content-length':String(body.length),'x-amz-version-id':state.mode==='wrong_version'?'version-2':'version-1',etag:'"verified-etag"'}
  if(range&&state.mode!=='ignored_range')headers['content-range']=state.mode==='wrong_range'?'bytes 0-1/999':`bytes ${start}-${end}/${bytes.length}`
  if(state.mode==='wrong_size')headers['content-length']=String(body.length+1)
  res.writeHead(range&&state.mode!=='ignored_range'?206:200,headers)
  if(state.mode==='stalled'){res.flushHeaders();res.once('close',()=>{state.closed=true});return}
  res.end(body)
 })
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));closes.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()))})
 const configuration={endpoint:'http://127.0.0.1:'+(server.address() as {port:number}).port,region:'test-region',bucket:'test-bucket',accessKeyId:'controlled-access',secretAccessKey:'controlled-test-secret'}
 const selection={sizeBytes:bytes.length,versionKey:'version-1',etag:'"verified-etag"',sha256:createHash('sha256').update(bytes).digest('hex')}
 return {state,requests,configuration,selection,bytes}
}
async function content(body:ReadableStream<Uint8Array>) { const chunks:Uint8Array[]=[],r=body.getReader();try{while(true){const item=await r.read();if(item.done)break;chunks.push(item.value)}return Buffer.concat(chunks)}finally{r.releaseLock()} }
it('downloads exact immutable bytes and a canonical single range using the real S3 HTTP adapter',async()=>{
 const s=await store(),whole=await readS3ObjectStream(s.configuration,'tenant/key',s.selection,{timeoutMs:1000})
 expect(await content(whole.body)).toEqual(s.bytes);expect(whole).toMatchObject({sizeBytes:s.bytes.length,versionKey:'version-1',etag:'"verified-etag"'})
 const partial=await readS3ObjectStream(s.configuration,'tenant/key',{...s.selection,range:{start:2,end:6}},{timeoutMs:1000})
 expect(await content(partial.body)).toEqual(s.bytes.subarray(2,7));expect(partial.sizeBytes).toBe(5)
 expect(s.requests).toEqual([{range:undefined,version:'version-1',etag:'"verified-etag"'},{range:'bytes=2-6',version:'version-1',etag:'"verified-etag"'}])
})
it('verifies an empty object without inventing a range or consuming stale bytes',async()=>{
 const s=await store(Buffer.alloc(0)),r=await readS3ObjectStream(s.configuration,'tenant/key',s.selection,{timeoutMs:1000})
 expect(await content(r.body)).toEqual(Buffer.alloc(0));expect(r.sizeBytes).toBe(0)
})
it('rejects mismatched size/version, ignored ranges and a wrong range total before exposing any body',async()=>{
 const s=await store()
 for(const[mode,code]of[['wrong_size','OBJECT_SIZE_MISMATCH'],['wrong_version','OBJECT_VERSION_MISMATCH'],['ignored_range','OBJECT_INVALID_RESPONSE'],['wrong_range','OBJECT_INVALID_RESPONSE']]){
  s.state.mode=mode!
  await expect(readS3ObjectStream(s.configuration,'tenant/key',{...s.selection,range:{start:2,end:6}},{timeoutMs:1000})).rejects.toMatchObject({code})
 }
})
it('holds the last bytes until whole-object digest verification so a corrupt response cannot satisfy Content-Length',async()=>{
 const s=await store(),r=await readS3ObjectStream(s.configuration,'tenant/key',{...s.selection,sha256:'a'.repeat(64)},{timeoutMs:1000}),reader=r.body.getReader()
 let delivered=0
 await expect((async()=>{while(true){const item=await reader.read();if(item.done)break;delivered+=item.value.length}})()).rejects.toMatchObject({code:'OBJECT_DIGEST_MISMATCH'})
 expect(delivered).toBeLessThan(s.bytes.length);reader.releaseLock()
})
it('cancellation and the deadline close stalled provider streams and pending reads fail safely',async()=>{
 for(const cancel of[true,false]){
  const s=await store();s.state.mode='stalled';const controller=new AbortController()
  const r=await readS3ObjectStream(s.configuration,'tenant/key',s.selection,{signal:controller.signal,timeoutMs:cancel?1000:50}),reader=r.body.getReader(),pending=reader.read()
  if(cancel)controller.abort()
  await expect(pending).rejects.toMatchObject({code:'OBJECT_UNAVAILABLE'});reader.releaseLock()
  for(let i=0;i<20&&!s.state.closed;i++)await new Promise(done=>setTimeout(done,5))
  expect(s.state.closed).toBe(true)
 }
})
it('early consumer cancellation closes the provider connection and invalid selections never contact it',async()=>{
 const s=await store();s.state.mode='stalled'
 const r=await readS3ObjectStream(s.configuration,'tenant/key',s.selection,{timeoutMs:1000});await r.body.cancel()
 for(let i=0;i<20&&!s.state.closed;i++)await new Promise(done=>setTimeout(done,5))
 expect(s.state.closed).toBe(true)
 for(const range of[{start:-1,end:2},{start:2,end:1},{start:0,end:s.bytes.length},{start:0.5,end:2}])await expect(readS3ObjectStream(s.configuration,'tenant/key',{...s.selection,range},{timeoutMs:1000})).rejects.toMatchObject({code:'OBJECT_INVALID_RESPONSE'})
 expect(s.requests).toHaveLength(1)
})
it('sanitizes provider failures without retrying or disclosing private response details',async()=>{
 const s=await store()
 for(const[mode,code]of[['not_found','OBJECT_NOT_FOUND'],['private_error','OBJECT_UNAVAILABLE']]){s.state.mode=mode!;await expect(readS3ObjectStream(s.configuration,'tenant/key',s.selection,{timeoutMs:1000})).rejects.toMatchObject({code,message:code})}
 expect(s.requests).toHaveLength(2)
})
