/** Slice Unicode code points; never split a surrogate pair. */
export function sliceText(value: unknown, start: unknown, end?: unknown): string {
  if(typeof value!=='string'||value.length>131072||!Number.isSafeInteger(start)||Math.abs(start as number)>65536
    ||(end!==undefined&&(!Number.isSafeInteger(end)||Math.abs(end as number)>65536)))throw new Error('Invalid bounded text slice')
  const points=Array.from(value)
  if(points.length>65536)throw new Error('Text exceeds code point budget')
  return points.slice(start as number,end as number|undefined).join('')
}
