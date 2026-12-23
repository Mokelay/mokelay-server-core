import { prepareCollectionKeys } from './collection-keys.js'
/** Pure rules shared by the server compiler, runtime and API IDE. The host
 * supplies its ceiling separately; DSL values can only request a smaller cap. */
export const collectionLimits = {defaultItems:1000,hardItems:10000} as const
export type BoundedCollectionProcessor = 'array_unique'|'array_map'|'array_sort'|'array_filter'|'array_flatten'
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)
export function resolveCollectionItems(requested:unknown,hostMaxItems:unknown=collectionLimits.defaultItems):number{
 if(typeof hostMaxItems!=='number'||!Number.isSafeInteger(hostMaxItems)||hostMaxItems<1)throw new Error('宿主集合预算必须为正安全整数。')
 const ceiling=Math.min(hostMaxItems,collectionLimits.hardItems)
 if(requested===undefined)return Math.min(collectionLimits.defaultItems,ceiling)
 if(typeof requested!=='number'||!Number.isSafeInteger(requested)||requested<1||requested>ceiling)throw new Error('maxItems 必须为不超过宿主预算和10000硬限的静态正整数。')
 return requested
}
function budget(value:unknown):unknown{
 if(!object(value)||Object.keys(value).join(',')!=='maxItems')throw new Error('集合预算只接受 {maxItems:静态正整数}。')
 return value.maxItems
}
export function collectionArguments(name:BoundedCollectionProcessor,params:unknown[],hostMaxItems:unknown=collectionLimits.defaultItems,allowTemplate=false):{argument:unknown;maxItems:number}{
 let argument:unknown,requested:unknown
 if(name==='array_unique'){
  if(params.length>1)throw new Error('array_unique 仅接受可选集合预算。')
  if(params.length){
   const options=params[0]
   if(!object(options)||!Object.keys(options).length||Object.keys(options).some(key=>!['maxItems','keyPointers'].includes(key)))throw new Error('array_unique 仅接受maxItems和keyPointers。')
   requested=options.maxItems;argument=options.keyPointers
   if(Object.hasOwn(options,'keyPointers'))prepareCollectionKeys(argument)
  }
 }else if(name==='array_flatten'){
  if(params.length>1)throw new Error('array_flatten 仅接受可选集合预算。')
  if(params.length)requested=budget(params[0])
 }else if(name==='array_map'){
  if(params.length!==1)throw new Error('array_map 需要一个投影参数。')
  argument=params[0]
  if(object(argument)&&Object.hasOwn(argument,'projection')){
   if(Object.keys(argument).sort().join(',')!=='maxItems,projection')throw new Error('投影预算包装需要 projection 和 maxItems。')
   requested=argument.maxItems;argument=argument.projection
  }
 }else if(name==='array_sort'){
  const options=params[0]
  if(allowTemplate&&params.length===1&&object(options)&&typeof options.template==='string'&&options.template.length>0&&Object.keys(options).every(key=>['template','processors'].includes(key)))return{argument:options,maxItems:resolveCollectionItems(undefined,hostMaxItems)}
  if(params.length!==1||!object(options)||!Object.hasOwn(options,'keys')||Object.keys(options).some(key=>!['keys','maxItems'].includes(key)))throw new Error('array_sort 需要 keys 和可选 maxItems。')
  argument=options.keys;requested=options.maxItems
 }else{
  if(params.length<1||params.length>2)throw new Error('array_filter 需要 Schema 和可选第二项集合预算。')
  argument=params[0];if(params.length===2)requested=budget(params[1])
 }
 return{argument,maxItems:resolveCollectionItems(requested,hostMaxItems)}
}
/** Processor param arrays are already an argument list in the DSL. */
export function collectionParamArguments(param:unknown):unknown[]{return param===undefined?[]:Array.isArray(param)?param:[param]}
