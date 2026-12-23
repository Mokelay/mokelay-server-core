import { randomBytes, timingSafeEqual } from 'node:crypto'
import { Hash } from '@adonisjs/hash'
import { Scrypt } from '@adonisjs/hash/drivers/scrypt'
import { argon2id } from 'hash-wasm'
import { assertExecutionActive, type ExecutionContext } from './execution-context.js'
import { mokelayError } from './mokelay-error.js'

export type PasswordHashOptions = { algorithm?: 'scrypt'|'argon2id', memoryKiB?: number, iterations?: number, parallelism?: number, cost?: number, blockSize?: number }
// Bound aggregate memory in this process, including concurrent requests. Queue
// depth is bounded as well; a queued call rechecks its host deadline before work.
let tail: Promise<unknown> = Promise.resolve(), queued = 0
async function compute<T>(operation:()=>Promise<T>, execution?:ExecutionContext):Promise<T>{
  if(execution)assertExecutionActive(execution)
  if(queued>=64)throw mokelayError('RUNTIME_LIMIT_EXCEEDED','密码计算队列已满。',429)
  queued++
  const previous=tail
  const result=previous.then(async()=>{if(execution)assertExecutionActive(execution);const value=await operation();if(execution)assertExecutionActive(execution);return value})
  tail=result.catch(()=>undefined)
  try{return await result}finally{queued--}
}
function integer(value:unknown,min:number,max:number){if(!Number.isSafeInteger(value)||Number(value)<min||Number(value)>max)throw new Error('Invalid password cost');return value as number}
export function passwordHashOptions(input:unknown={}):Required<Pick<PasswordHashOptions,'algorithm'>> & PasswordHashOptions{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Invalid password profile')
  const o=input as PasswordHashOptions,algorithm=o.algorithm??'scrypt'
  if(algorithm==='argon2id'){
    if(Object.keys(o).some(k=>!['algorithm','memoryKiB','iterations','parallelism'].includes(k)))throw new Error('Invalid Argon2 profile')
    return {algorithm,memoryKiB:integer(o.memoryKiB??65536,19456,65536),iterations:integer(o.iterations??3,2,6),parallelism:integer(o.parallelism??1,1,4)}
  }
  if(algorithm!=='scrypt'||Object.keys(o).some(k=>!['algorithm','cost','blockSize','parallelism'].includes(k)))throw new Error('Invalid password algorithm')
  const cost=integer(o.cost??16384,16384,131072),blockSize=integer(o.blockSize??8,8,8),parallelism=integer(o.parallelism??1,1,4)
  if((cost&(cost-1))!==0)throw new Error('Scrypt cost must be a power of two')
  return{algorithm,cost,blockSize,parallelism}
}
function scrypt(o:PasswordHashOptions){return new Hash(new Scrypt({cost:o.cost,blockSize:o.blockSize,parallelization:o.parallelism,maxMemory:160*1024*1024}))}
function passwordInput(password:unknown){if(typeof password!=='string'||Buffer.byteLength(password,'utf8')>65536)throw new Error('Invalid bounded password');return password}
export async function hashPassword(password:string,options:PasswordHashOptions={},execution?:ExecutionContext){
  passwordInput(password);const o=passwordHashOptions(options)
  return compute(async()=>o.algorithm==='argon2id'
    ? await argon2id({password,salt:randomBytes(16),memorySize:o.memoryKiB!,iterations:o.iterations!,parallelism:o.parallelism!,hashLength:32,outputType:'encoded'})
    : await scrypt(o).make(password),execution)
}
function base64(value:string,min:number,max:number){
  if(!/^[A-Za-z0-9+/]+$/.test(value)||value.length>Math.ceil(max*4/3))throw new Error('Invalid PHC bytes')
  const bytes=Buffer.from(value,'base64');if(bytes.length<min||bytes.length>max||bytes.toString('base64').replace(/=+$/,'')!==value)throw new Error('Invalid PHC bytes');return bytes
}
function parameters(value:string,keys:string[]){
  const entries=value.split(',').map(v=>v.split('='));if(entries.length!==keys.length||entries.some(v=>v.length!==2||!keys.includes(v[0]!)||! /^[1-9][0-9]{0,8}$/.test(v[1]!))||new Set(entries.map(v=>v[0])).size!==keys.length)throw new Error('Invalid PHC costs')
  return Object.fromEntries(entries.map(([k,v])=>[k!,Number(v)]))
}
export async function verifyPassword(hash:string,password:string,execution?:ExecutionContext){
  passwordInput(password)
  if(typeof hash!=='string'||hash.length>1024)return false
  // Validate encoded costs before the library can allocate memory or perform work.
  let check:()=>Promise<boolean>
  try{
    const parts=hash.split('$')
    if(parts.length===6&&parts[0]===''&&parts[1]==='argon2id'&&parts[2]==='v=19'){
      const p=parameters(parts[3]!,['m','t','p']),salt=base64(parts[4]!,8,64),expected=base64(parts[5]!,16,64)
      integer(p.m,8,65536);integer(p.t,1,6);integer(p.p,1,4);if(p.m!<8*p.p!)return false
      check=async()=>{const actual=await argon2id({password,salt,memorySize:p.m!,iterations:p.t!,parallelism:p.p!,hashLength:expected.length,outputType:'binary'});return timingSafeEqual(actual,expected)}
    }else if(parts.length===5&&parts[0]===''&&parts[1]==='scrypt'){
      const p=parameters(parts[2]!,['n','r','p']);base64(parts[3]!,8,64);base64(parts[4]!,64,128)
      integer(p.n,2,131072);integer(p.r,1,8);integer(p.p,1,4);if((p.n!&(p.n!-1))!==0)return false
      check=()=>scrypt({cost:p.n,blockSize:p.r,parallelism:p.p}).verify(hash,password)
    }else return false
  }catch{return false}
  return compute(check,execution)
}
