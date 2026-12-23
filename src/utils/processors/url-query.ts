/** Pure URL construction shared with the Editor. Destination authorization belongs
 * to the host/provider configuration; this function performs no network access. */
export function appendUrlQuery(value: unknown, query: unknown): string {
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u0020\u007f]/u.test(value)) throw new Error('Invalid base URL')
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('HTTPS URL without user information or fragment required')
  if (!query || typeof query !== 'object' || Array.isArray(query) || ![Object.prototype, null].includes(Object.getPrototypeOf(query))) throw new Error('Query map required')
  const existing = new Set<string>()
  for (const key of url.searchParams.keys()) {
    if (existing.has(key)) throw new Error('Duplicate existing query key')
    existing.add(key)
  }
  const entries = Object.entries(query)
  if (entries.length > 32) throw new Error('Query item budget exceeded')
  for (const [key, item] of entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (!/^[A-Za-z][A-Za-z0-9_.~-]{0,63}$/.test(key) || existing.has(key) || typeof item !== 'string' || item.length > 4096) throw new Error('Invalid or duplicate query entry')
    // URLSearchParams replaces unpaired surrogates. Reject that lossy conversion
    // so a caller's exact state or verification value is never silently changed.
    for (let i = 0; i < item.length; i++) {
      const code = item.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = item.charCodeAt(++i)
        if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('Invalid Unicode')
      } else if (code >= 0xdc00 && code <= 0xdfff) throw new Error('Invalid Unicode')
    }
    url.searchParams.append(key, item)
  }
  const result = url.href
  if (new TextEncoder().encode(result).byteLength > 8192) throw new Error('URL budget exceeded')
  return result
}
