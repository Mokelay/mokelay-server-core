/** Pure IDNA normalization shared by runtime and IDE. It proves syntax, not ownership. */
export function normalizeDomain(value: unknown): string {
  if (typeof value !== 'string' || value.length < 3 || value.length > 255
    || /[\s/:?#@%\\\[\]]/u.test(value)) throw new Error('需要有效域名，不接受 URL、端口或地址。')
  let domain: string
  try { domain = new URL('http://' + value).hostname.toLowerCase().replace(/\.$/, '') }
  catch { throw new Error('域名无法规范化。') }
  const labels = domain.split('.')
  if (domain.length > 253 || labels.length < 2 || !/[a-z]/.test(labels.at(-1)!)
    || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw new Error('域名标签或长度无效。')
  return domain
}
