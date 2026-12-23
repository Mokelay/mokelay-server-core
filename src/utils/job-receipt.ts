import {createHash} from 'node:crypto'
import {z} from 'zod'
import {checkJsonContract} from './json-contract.js'
import {canonicalJson} from './processors/canonical_json.js'
import {mokelayError} from './mokelay-error.js'

const forbidden=new Set(['__proto__','prototype','constructor'])
const path=z.string().max(512).regex(/^(?:payload|prepared)(?:\.[A-Za-z_][A-Za-z0-9_]{0,63}){0,15}$/)
 .refine(value=>value.split('.').every(part=>!forbidden.has(part)))
export const jobReceiptSchema=z.object({
 valuePath:path,
 contract:z.string().regex(/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.json$/),
 resourceVersionPath:path.optional(),
}).strict()
export type JobReceiptDefinition=z.infer<typeof jobReceiptSchema>

/** Paths must traverse explicit required object properties. Ambiguous unions,
 * optional parents and open objects cannot silently become a runtime lookup. */
export function assertJobReceiptPaths(definition:JobReceiptDefinition,payloadSchema:unknown,preparedSchema?:unknown){
 for(const selected of[definition.valuePath,definition.resourceVersionPath].filter((value):value is string=>value!==undefined)){
  const[root,...parts]=selected.split('.')
  let schema:any=root==='payload'?payloadSchema:preparedSchema
  if(!schema||typeof schema!=='object'||Array.isArray(schema))throw mokelayError('APPLICATION_RELEASE_INVALID','任务回执缺少明确的来源结果契约。',503)
  for(const part of parts){
   if(schema.type!=='object'||!Array.isArray(schema.required)||!schema.required.includes(part)
     ||!schema.properties||!Object.hasOwn(schema.properties,part))throw mokelayError('APPLICATION_RELEASE_INVALID','任务回执路径必须经过契约显式声明的必填对象字段。',503)
   schema=schema.properties[part]
  }
 }
}

const invalid=():never=>{throw mokelayError('RUNTIME_CONTEXT_INVALID','任务回执候选缺失、类型不符或超过预算。',400)}
function ownPath(root:unknown,path:string):unknown{
 let value=root
 for(const key of path.split('.')){
  if(!value||typeof value!=='object'||Array.isArray(value))return invalid()
  const descriptor=Object.getOwnPropertyDescriptor(value,key)
  if(!descriptor||!('value'in descriptor))return invalid()
  value=descriptor.value
 }
 return value
}

/** A pinned Job may select its typed canonical domain result as the receipt
 * payload shared with HTTP callbacks. No arbitrary hash is accepted from DSL.
 * Existing Jobs retain their host's default digest until explicitly opted in. */
export function resolveJobReceipt(parameters:{payload:unknown;prepared?:unknown},definition:JobReceiptDefinition,readContract:(path:string)=>unknown){
 const config=jobReceiptSchema.safeParse(definition)
 if(!config.success)throw mokelayError('APPLICATION_RELEASE_INVALID','任务回执配置无效。',503)
 const selected=ownPath(parameters,config.data.valuePath)
 let encoded:string
 try{encoded=canonicalJson(selected)}catch{return invalid()}
 // Validate the detached JSON value; getters and non-JSON values are rejected
 // by canonicalization before a contract or digest can see candidate data.
 checkJsonContract(JSON.parse(encoded),readContract(config.data.contract),'job.receipt')
 let resourceVersion:string|undefined
 if(config.data.resourceVersionPath){
  const value=ownPath(parameters,config.data.resourceVersionPath)
  if(value!==null){
   if(typeof value==='number'){
    if(!Number.isSafeInteger(value)||value<1)return invalid()
    resourceVersion=String(value)
   }else if(typeof value==='string'&&/^[1-9][0-9]{0,18}$/.test(value)&&BigInt(value)<=9223372036854775807n)resourceVersion=value
   else return invalid()
  }
 }
 return{resultHash:createHash('sha256').update(encoded).digest('hex'),...(resourceVersion===undefined?{}:{resourceVersion})}
}
