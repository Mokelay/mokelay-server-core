import { checkCollectionJson } from './collection-json.js'
/** One-level flattening. Both input and output obey the explicit item cap;
 * byte/structure checks reject rather than truncate and never invoke getters. */
export function flattenArray(value: unknown, maxItems = 1000): unknown[] {
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 10000 || !Array.isArray(value) || value.length > maxItems) throw new Error('Invalid bounded array')
  checkCollectionJson(value)
  const result: unknown[] = []
  for (const item of value) {
    if (result.length + (Array.isArray(item) ? item.length : 1) > maxItems) throw new Error('Flattened array exceeds budget')
    if (Array.isArray(item)) for (const child of item) result.push(child)
    else result.push(item)
  }
  return result
}
