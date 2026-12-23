import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { afterEach, expect, it } from 'vitest'
import { executePutObjectBlock } from '../src/utils/blocks/putObject.js'
import { executeHeadObjectBlock } from '../src/utils/blocks/headObject.js'
import { executeDeleteObjectBlock } from '../src/utils/blocks/deleteObject.js'
import { s3ObjectMetadata, s3ObjectRemover, s3ObjectWriter } from '../src/utils/s3-object-operations.js'
import type { BlockExecutorInput } from '../src/utils/orchestration-schema.js'
const closes: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of closes.splice(0)) await close() })
async function store() {
 const objects = new Map<string, { bytes: Buffer; version: string }>(), requests: { method: string; key: string; version: string | null; createOnly: boolean }[] = []
 const server = createServer(async (req,res) => {
  const url = new URL(req.url!, 'http://controlled.invalid'), key = decodeURIComponent(url.pathname), version = url.searchParams.get('versionId')
  requests.push({method:req.method!,key,version,createOnly:req.headers['if-none-match']==='*'})
  if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')) { res.writeHead(403);res.end();return }
  if (req.method==='PUT') {
   if (req.headers['if-none-match'] !== '*') { res.writeHead(400);res.end();return }
   if (objects.has(key)) { res.writeHead(412);res.end();return }
   const chunks:Buffer[]=[];try {for await(const chunk of req)chunks.push(chunk)}catch{return}
   const bytes=Buffer.concat(chunks);if(bytes.length!==Number(req.headers['content-length'])){res.writeHead(400);res.end();return}
   if(createHash('sha256').update(bytes).digest('base64')!==req.headers['x-amz-checksum-sha256']){res.writeHead(400,{'content-type':'application/xml'});res.end('<Error><Code>BadDigest</Code></Error>');return}
   objects.set(key,{bytes,version:'version-1'});res.writeHead(200,{'x-amz-version-id':'version-1',etag:'"opaque-etag"'});res.end();return
  }
  const object=objects.get(key)
  if(!object||(version!==null&&version!==object.version)){res.writeHead(404);res.end();return}
  if(req.method==='HEAD'){res.writeHead(200,{'content-length':String(object.bytes.length),'x-amz-version-id':object.version,'content-type':'application/octet-stream',etag:'"opaque-etag"'});res.end();return}
  if(req.method==='DELETE'){objects.delete(key);res.writeHead(204);res.end();return}
  res.writeHead(405);res.end()
 })
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));closes.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()))})
 return {objects,requests,configuration:{endpoint:'http://127.0.0.1:'+(server.address() as {port:number}).port,region:'test-region',bucket:'test-bucket',accessKeyId:'controlled-access',secretAccessKey:'controlled-test-secret'}}
}
it('real S3 HTTP adapter writes exact binary bytes once, heads an exact version and removes only that version',async()=>{
 const s=await store(),bytes=Buffer.from('\u0000MySQL附件\r\n😀'),sha256=createHash('sha256').update(bytes).digest('hex'),objectKey='tenant/candidate-1',inputs={providerRef:'private',objectKey,sourceRef:'request',expectedBytes:bytes.length,expectedSha256:sha256,maxBytes:1024}
 const upload=()=>executePutObjectBlock({inputs,resolveObjectWriter:async()=>s3ObjectWriter(s.configuration,objectKey,1024),resolveByteSource:async()=>({maxBytes:1024,read:async()=>new ReadableStream({start(c){c.enqueue(new Uint8Array(bytes));c.close()}})})} as BlockExecutorInput)
 expect(await upload()).toEqual({sizeBytes:bytes.length,sha256,versionKey:'version-1',etag:'"opaque-etag"',errorCode:null})
 expect(s.objects.get('/test-bucket/'+objectKey)!.bytes).toEqual(bytes)
 expect(await upload()).toMatchObject({sizeBytes:null,errorCode:'OBJECT_CONFLICT'});expect(s.objects.size).toBe(1)
 const head=(versionKey:string)=>executeHeadObjectBlock({inputs:{providerRef:'private',objectKey,versionKey},resolveObjectMetadata:async()=>s3ObjectMetadata(s.configuration,objectKey,versionKey)} as BlockExecutorInput)
 expect(await head('version-1')).toEqual({found:true,sizeBytes:bytes.length,versionKey:'version-1',etag:'"opaque-etag"',contentType:'application/octet-stream',errorCode:null})
 expect(await head('other-version')).toMatchObject({found:false,errorCode:null})
 const remove=(versionKey:string)=>executeDeleteObjectBlock({inputs:{providerRef:'private',objectKey,versionKey},resolveObjectRemover:async()=>s3ObjectRemover(s.configuration,objectKey,versionKey)} as BlockExecutorInput)
 expect(await remove('other-version')).toEqual({deleted:true,errorCode:null});expect(s.objects.size).toBe(1)
 expect(await remove('version-1')).toEqual({deleted:true,errorCode:null});expect(s.objects.size).toBe(0)
 expect(await remove('version-1')).toEqual({deleted:true,errorCode:null})
 expect(s.requests.filter(r=>r.method==='PUT')).toHaveLength(2);expect(s.requests.every(r=>r.method!=='PUT'||r.createOnly)).toBe(true)
})
it('S3 upload rejects a digest-mismatched stream without a successful object result',async()=>{
 const s=await store(),objectKey='tenant/invalid-candidate'
 const result=await executePutObjectBlock({inputs:{providerRef:'private',objectKey,sourceRef:'request',expectedBytes:3,expectedSha256:'a'.repeat(64),maxBytes:1024},resolveObjectWriter:async()=>s3ObjectWriter(s.configuration,objectKey,1024,1000),resolveByteSource:async()=>({maxBytes:1024,read:async()=>new ReadableStream({start(c){c.enqueue(Uint8Array.of(1,2,3));c.close()}})})} as BlockExecutorInput)
 expect(result).toEqual({sizeBytes:null,sha256:null,versionKey:null,etag:null,errorCode:'OBJECT_DIGEST_MISMATCH'})
 expect(s.objects.size).toBe(0)
})
it('writes an empty object only after the empty source and its SHA-256 are verified',async()=>{
 const s=await store(),objectKey='tenant/empty',sha256=createHash('sha256').digest('hex')
 const result=await executePutObjectBlock({inputs:{providerRef:'private',objectKey,sourceRef:'request',expectedBytes:0,expectedSha256:sha256,maxBytes:1024},resolveObjectWriter:async()=>s3ObjectWriter(s.configuration,objectKey,1024,1000),resolveByteSource:async()=>({maxBytes:1024,read:async()=>new ReadableStream({start(c){c.close()}})})} as BlockExecutorInput)
 expect(result).toEqual({sizeBytes:0,sha256,versionKey:'version-1',etag:'"opaque-etag"',errorCode:null})
 expect(s.objects.get('/test-bucket/'+objectKey)!.bytes).toEqual(Buffer.alloc(0))
})
it('source failure and a stalled source cannot leave an unhandled stream error or a successful write',async()=>{
 for(const mode of['failure','stall']){
  const s=await store(),objectKey='tenant/'+mode;let cancelled=false
  const result=await executePutObjectBlock({inputs:{providerRef:'private',objectKey,sourceRef:'request',expectedBytes:3,expectedSha256:'a'.repeat(64),maxBytes:1024},resolveObjectWriter:async()=>s3ObjectWriter(s.configuration,objectKey,1024,50),resolveByteSource:async()=>({maxBytes:1024,read:async()=>new ReadableStream({pull(c){if(mode==='failure')c.error(new Error('private-source-detail'));else return new Promise(()=>{})},cancel(){cancelled=true}})})} as BlockExecutorInput)
  expect(result).toEqual({sizeBytes:null,sha256:null,versionKey:null,etag:null,errorCode:mode==='failure'?'OBJECT_UNAVAILABLE':'OBJECT_TIMEOUT'})
  if(mode==='stall')expect(cancelled).toBe(true)
  expect(s.objects.size).toBe(0)
 }
})
