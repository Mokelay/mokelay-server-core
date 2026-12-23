import { createExecutionContext } from '../src/utils/execution-context.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createSocket } from 'node:dgram'
import { lookupApprovedTxt, dnsLookupInputs, executeDnsLookupBlock } from '../src/utils/blocks/dnsLookup.js'
import { normalizeDomain } from '../src/utils/processors/domain-name.js'
import { checkTimezone } from '../src/utils/processors/timezone-name.js'
import { uniqueScalars } from '../src/utils/processors/array-unique.js'

it('normalizes IDNA labels without accepting URLs, IP literals or malformed authorities',()=>{
 expect(normalizeDomain('BÜCHER.Example.')).toBe('xn--bcher-kva.example');expect(normalizeDomain('例子.测试')).toBe('xn--fsqu00a.xn--0zwm56d')
 for(const value of ['https://example.com','example.com:443','a b.example','127.0.0.1','0x7f000001','[::1]','a..example','-a.example','a_.example','a.example/path','a@example.com','%61.example','a'.repeat(64)+'.example',null,42])expect(()=>normalizeDomain(value)).toThrow()
 expect(normalizeDomain('a'.repeat(63)+'.example')).toBe('a'.repeat(63)+'.example')
})
it('validates named zones without accepting arbitrary numeric offsets',()=>{
 for(const value of ['UTC','Asia/Singapore','America/New_York','US/Eastern','Etc/GMT+2'])expect(checkTimezone(value)).toBe(value)
 for(const value of ['+08:00','Asia/NotAZone','UTC+08','',null,123])expect(()=>checkTimezone(value)).toThrow()
})
it('deduplicates scalars stably and preserves strict type and bounded JSON semantics',()=>{
 expect(uniqueScalars([0,false,'0',null,0,true,false,'x','x'])).toEqual([0,false,'0',null,true,'x'])
 for(const value of [[undefined],new Array(1),[NaN],[Infinity],[{}],[[]],Array(1001).fill(1),['a'.repeat(1024*1024)],null])expect(()=>uniqueScalars(value)).toThrow()
})

const server=createSocket('udp4');let address:string
beforeAll(async()=>{
 server.on('message',(message,remote)=>{
  let offset=12;const labels:string[]=[]
  while(message[offset]){const length=message[offset++]!;labels.push(message.subarray(offset,offset+length).toString());offset+=length}offset+=5
  const query=labels.join('.');if(query.startsWith('_silent.'))return
  const noData=query.startsWith('_absent.'),chunks=query.startsWith('_chunks.')?['part-','one']:['value'],count=query.startsWith('_many.')?3:1
  const header=Buffer.from(message.subarray(0,12));header.writeUInt16BE(noData?0x8183:0x8180,2);header.writeUInt16BE(noData?0:count,6);header.writeUInt16BE(0,8);header.writeUInt16BE(0,10)
  const records:Buffer[]=[]
  for(let i=0;i<(noData?0:count);i++){const body=Buffer.concat(chunks.map(value=>Buffer.concat([Buffer.from([value.length]),Buffer.from(value)]))),fixed=Buffer.alloc(12);fixed.writeUInt16BE(0xc00c,0);fixed.writeUInt16BE(16,2);fixed.writeUInt16BE(1,4);fixed.writeUInt32BE(30,6);fixed.writeUInt16BE(body.length,10);records.push(fixed,body)}
  server.send(Buffer.concat([header,message.subarray(12,offset),...records]),remote.port,remote.address)
 });await new Promise<void>(done=>server.bind(0,'127.0.0.1',done));address='127.0.0.1:'+server.address().port
})
afterAll(async()=>{await new Promise<void>(done=>server.close(()=>done()))})
const target=()=>({servers:[address],timeoutMs:1000,maxRecords:10,maxResponseBytes:1024})
it('uses a real approved resolver, joins TXT chunks and treats NXDOMAIN as absence',async()=>{
 expect(await lookupApprovedTxt(target(),'_chunks.example.test')).toEqual({records:['part-one'],errorCode:null})
 expect(await lookupApprovedTxt(target(),'_absent.example.test')).toEqual({records:[],errorCode:null})
 expect(dnsLookupInputs.parse({resolverRef:'approved.txt',name:'_verify.example.test'}).recordType).toBe('TXT')
 for(const name of ['127.0.0.1:53','http://example.test','a..example','x'.repeat(64)+'.example'])expect(dnsLookupInputs.safeParse({resolverRef:'approved.txt',name}).success).toBe(false)
 await expect(executeDnsLookupBlock({inputs:{resolverRef:'approved.txt',name:'_verify.example.test'}} as any)).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
})
it('enforces response count/byte budgets, deadline and cancellation without partial data',async()=>{
 expect(await lookupApprovedTxt({...target(),maxRecords:2},'_many.example.test')).toEqual({records:[],errorCode:'DNS_RESPONSE_TOO_LARGE'})
 expect(await lookupApprovedTxt({...target(),maxResponseBytes:3},'_chunks.example.test')).toEqual({records:[],errorCode:'DNS_RESPONSE_TOO_LARGE'})
 const started=Date.now();expect(await lookupApprovedTxt({...target(),timeoutMs:30},'_silent.example.test')).toEqual({records:[],errorCode:'DNS_TIMEOUT'});expect(Date.now()-started).toBeLessThan(1500)
 const controller=new AbortController(),promise=lookupApprovedTxt(target(),'_silent.example.test',{signal:controller.signal} as any);controller.abort();expect(await promise).toEqual({records:[],errorCode:'DNS_TIMEOUT'})
 expect(await lookupApprovedTxt(target(),'_chunks.example.test',{deadline:Date.now()-1} as any)).toEqual({records:[],errorCode:'DNS_TIMEOUT'})
 await expect(lookupApprovedTxt({...target(),maxResponseBytes:0},'_chunks.example.test')).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
})

it('binds DNS authority to the host module/context and rejects retryable transaction I/O before resolution',async()=>{
 const fragment:any={schemaVersion:2,module:'organization',uuid:'dns_test',fragment:true,params:[],blocks:[{uuid:'starter',nextBlock:'dns'},{uuid:'dns',functionName:'dnsLookup',inputs:{resolverRef:'approved.txt',name:'_chunks.example.test'},outputs:['records','errorCode'],nextBlock:null}],response:{records:{template:'{{blocks.dns.outputs.records}}'}}}
 const context=createExecutionContext({entrypoint:'internal',principal:{tenantId:'42',memberId:'7'}}),resolveDnsTarget=vi.fn(async()=>target()),executeTransaction=vi.fn()
 const options={context,loadApiJson:async()=>fragment,resolveDnsTarget,executeTransaction,resolveCapabilities:()=>({blocks:['dnsLookup'],modules:['organization'],datasources:{Lark:{read:[],write:[]}}})}
 expect((await executeFragmentCommand({fragmentUuid:'dns_test',params:{}},options)).data).toEqual({records:['part-one']});expect(resolveDnsTarget).toHaveBeenCalledWith('approved.txt','_chunks.example.test','organization',expect.objectContaining({principal:{tenantId:'42',memberId:'7'}}))
 resolveDnsTarget.mockClear();fragment.transaction={datasource:'Lark',retries:1}
 await expect(executeFragmentCommand({fragmentUuid:'dns_test',params:{}},options)).rejects.toMatchObject({data:{code:'TRANSACTION_SIDE_EFFECT_FORBIDDEN'}})
 expect(resolveDnsTarget).not.toHaveBeenCalled();expect(executeTransaction).not.toHaveBeenCalled()
})
