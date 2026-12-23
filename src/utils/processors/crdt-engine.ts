import {createRequire} from 'node:module'
import {Worker} from 'node:worker_threads'
import {processorConfigError, processorValidationError, type ProcessorExecutor} from './shared.js'

type Action = 'crdt_merge' | 'crdt_diff' | 'crdt_reset'
type Options = {regenerate?:boolean; mapping?:{from:string;to:string}[]}
type Work = {action:Action; value:unknown; options:Options}
type Lib = typeof import('yjs')
type Decoder = typeof import('lib0/decoding')

// A standalone routine run only inside a memory- and time-limited worker.
// The function receives modules and one value via structured clone. No
// user-provided bytes are ever interpolated into the worker source.
function compute({action,value,options}:Work,Y:Lib,D:Decoder) {
  function test(v:unknown):asserts v {if(!v)throw new Error()}
  const MiB=1024*1024
  function b64(value:unknown,max:number) {
    test(typeof value==='string'&&value.length>0&&value.length<=4*Math.ceil(max/3))
    const bytes=Buffer.from(value,'base64')
    test(bytes.length<=max&&bytes.toString('base64')===value)
    return bytes
  }
  function object(v:unknown):Record<string,unknown>{
    test(v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v)))
    return v as Record<string,unknown>
  }
  function keys(v:Record<string,unknown>,expected:string[]){
    test(Object.keys(v).length===expected.length&&expected.every(k=>Object.hasOwn(v,k)))
  }
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
  function uid(v:unknown):asserts v is string {test(typeof v==='string'&&uuid.test(v))}
  function text(v:unknown,max:number):asserts v is string {
    test(typeof v==='string'&&v.length<=2*max&&Array.from(v).length<=max&&!/[\uD800-\uDFFF\u0000]/u.test(v))
    test(!/(?:<\s*\/?\s*[a-z][^<>]*>|(?:javascript|vbscript|data)\s*:)/iu.test(v))
  }
  const ids=new Set<string>(),bindings=new Set<string>(),mentions=new Set<string>()
  const mapping=new Map<string,string>()
  for(const pair of options.mapping??[]) {
    uid(pair.from);uid(pair.to);test(!mapping.has(pair.from));mapping.set(pair.from,pair.to)
  }
  const validate=(raw:unknown)=>{
    if(raw instanceof Y.Map){
      for(const [key,v] of raw.entries()){
        if(v instanceof Y.Text) {
          test(key==='text'&&v.toDelta().every((d:{insert:unknown;attributes?:unknown})=>typeof d.insert==='string'&&d.attributes===undefined))
        }else test(!(v instanceof Y.AbstractType))
      }
      raw=raw.toJSON()
    }
    const row=object(raw)
    uid(row.id)
    const id=options.regenerate?crypto.randomUUID():row.id
    test(!ids.has(id));ids.add(id)
    const only=(...additional:string[])=>keys(row,['id','type',...additional])
    switch(row.type){
      case 'paragraph':case 'list':case 'quote':case 'code':only('text');text(row.text,200000);break
      case 'heading':only('level','text');test([1,2,3].includes(row.level as number));text(row.text,200000);break
      case 'todo':only('checked','text');test(typeof row.checked==='boolean');text(row.text,200000);break
      case 'divider':only();break
      case 'table':
        only('cells');test(Array.isArray(row.cells)&&row.cells.length<=100)
        for(const cells of row.cells){test(Array.isArray(cells)&&cells.length<=50);for(const cell of cells)text(cell,10000)}
        break
      case 'file':case 'image':{
        only('binding_id');uid(row.binding_id)
        const binding=options.regenerate?mapping.get(row.binding_id):row.binding_id
        uid(binding);bindings.add(binding);return {...row,id,binding_id:binding}
      }
      case 'doclink':case 'mention':only('target_id');uid(row.target_id);if(row.type==='mention')mentions.add(row.target_id);break
      default:throw new Error()
    }
    return {...row,id}
  }
  const doc=new Y.Doc()
  const list=doc.getArray('blocks')
  function apply(binary:Uint8Array){
    const d=D.createDecoder(binary)
    Y.readUpdateV2(d,doc,null,new Y.UpdateDecoderV1(d))
    test(d.pos===binary.length&&!doc.store.pendingDs&&!doc.store.pendingStructs&&!doc.getSubdocs().size)
    test(doc.share.size===1&&list._map.size===0&&list.length<=10000)
  }
  try{
    const input=object(value)
    let blocks
    if(action==='crdt_reset'){
      keys(input,['schema_version','blocks'])
      test(input.schema_version===1&&Array.isArray(input.blocks)&&input.blocks.length<=10000)
      blocks=input.blocks.map(validate)
      if(blocks.length) list.push(blocks)
    }else{
      keys(input,action==='crdt_merge'?['state_data','payload']:['state_data','state_vector'])
      apply(b64(input.state_data,16*MiB))
      if(action==='crdt_diff'){
        const vector=b64(input.state_vector,MiB)
        const decoded=Y.decodeStateVector(vector)
        const encoded=Y.encodeStateVector(decoded)
        test(Buffer.from(encoded).equals(vector))
        return {state_update:Buffer.from(Y.encodeStateAsUpdate(doc,vector)).toString('base64'),
          state_vector:Buffer.from(Y.encodeStateVector(doc)).toString('base64')}
      }
      apply(b64(input.payload,256*1024))
      blocks=list.toArray().map(validate)
    }
    const render_json={schema_version:1,blocks}
    const body_bytes=Buffer.byteLength(JSON.stringify(render_json))
    test(body_bytes<=2*MiB&&bindings.size<=1000&&mentions.size<=1000)
    const state=Y.encodeStateAsUpdate(doc), vector=Y.encodeStateVector(doc)
    test(state.byteLength<=16*MiB&&vector.byteLength<=MiB)
    return {state_data:Buffer.from(state).toString('base64'),state_vector:Buffer.from(vector).toString('base64'),
      render_json,body_bytes,block_count:blocks.length,block_ids:[...ids],binding_ids:[...bindings],mention_ids:[...mentions]}
  }finally{doc.destroy()}
}

const idle:Worker[]=[]
let live=0
function worker(){
  const reused=idle.pop()
  if(reused)return reused
  if(live>=4)throw new Error('At capacity')
  // Nitro sets the real entry URL after evaluating its imported chunks.
  // Resolve worker dependencies here, once that URL is available.
  const localRequire=createRequire(import.meta.url)
  const created=new Worker(`
    const {parentPort,workerData}=require('node:worker_threads')
    const Y=require(workerData.yjs), D=require(workerData.decoder)
    const run=(${compute.toString()})
    parentPort.on('message',request=>{
      try{parentPort.postMessage(run(request,Y,D))}
      catch{parentPort.postMessage(null)}
    })
  `,{eval:true,workerData:{yjs:localRequire.resolve('yjs'),decoder:localRequire.resolve('lib0/decoding')},
     execArgv:[],resourceLimits:{maxOldGenerationSizeMb:128,maxYoungGenerationSizeMb:24,stackSizeMb:2}})
  live++
  created.once('exit',()=>{live--;const n=idle.indexOf(created);if(n>=0)idle.splice(n,1)})
  return created
}

async function calculate(work:Work) {
  const thread=worker()
  thread.ref()
  return await new Promise<unknown>((resolve,reject)=>{
    function cleanup(){
      clearTimeout(timer)
      thread.off('message',finish);thread.off('error',abort);thread.off('exit',abort)
    }
    function abort(){cleanup();void thread.terminate();reject(new Error())}
    function finish(output:unknown){
      if(!output)return abort()
      cleanup()
      idle.push(thread);thread.unref()
      resolve(output)
    }
    const timer=setTimeout(abort,1500)
    thread.once('message',finish);thread.once('error',abort);thread.once('exit',abort)
    try{thread.postMessage(work)}catch{abort()}
  })
}

export function crdtProcessor(action:Action):ProcessorExecutor {
  return async({value,params,label})=>{
    if(params.length&&action!=='crdt_reset')processorConfigError(action,'不接受参数。')
    const options=(params.length?params[0]:{}) as Options
    if(params.length>1||!options||typeof options!=='object'||Array.isArray(options)||
       Object.keys(options).some(k=>!['regenerate','mapping'].includes(k))||
       (options.regenerate!==undefined&&typeof options.regenerate!=='boolean')||
       (options.mapping!==undefined&&(!options.regenerate||!Array.isArray(options.mapping)||options.mapping.length>1000))){
      processorConfigError(action,'仅支持选项 regenerate 及其附件 mapping。')
    }
    try{return await calculate({action,value,options})}
    catch{return processorValidationError(action,label,'协作数据无效或超出处理预算。')}
  }
}
