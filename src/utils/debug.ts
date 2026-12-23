/** Debug is an explicitly authorized diagnostic surface, never a public query flag. */
const sensitiveKey = /step.?up.?grant|password|passwd|secret|token|authorization|cookie|credential|provider.?ref|target.?ref|object.?key|version.?key|bucket|private.?key|code.?verifier|recovery.?code|otp|totp|identifier|destination|ciphertext|code_digest|nonce|RelayState|SAMLRequest|SAMLResponse/i

export function redactDebugValue(value: unknown, sensitiveKeys: readonly string[] = []): unknown {
  const seen = new WeakSet<object>()
  const keys = new Set(sensitiveKeys.map(key => key.toLowerCase()))
  function visit(item: unknown, depth: number): unknown {
    if (Buffer.isBuffer(item) || item instanceof Uint8Array) return { type: Buffer.isBuffer(item) ? 'Buffer' : 'Uint8Array', byteLength: item.byteLength }
    if (typeof item === 'bigint') return item.toString()
    if (typeof item === 'string') {
      let value = item
      if (/^https?:\/\//i.test(value)) {
        try {
          const url = new URL(value)
          for (const key of [...url.searchParams.keys()]) if (/^(code|state|code_challenge)$/i.test(key) || sensitiveKey.test(key)) url.searchParams.set(key, '[redacted]')
          if (url.hash) url.hash = '[redacted]'
          if (url.username || url.password) { url.username = '[redacted]'; url.password = '[redacted]' }
          value = url.href
        } catch { value = '[invalid URL]' }
      }
      return value.length > 4096 ? `${value.slice(0, 4096)}…` : value
    }
    if (!item || typeof item !== 'object') return item
    if (depth > 16 || seen.has(item)) return '[truncated]'
    seen.add(item)
    if (Array.isArray(item)) return item.slice(0, 100).map(child => visit(child, depth + 1))
    const record = item as Record<string, unknown>
    const factorValue = ['totp', 'recovery_code', 'channel_otp'].includes(String(record.method))
    return Object.fromEntries(Object.entries(item).slice(0, 100).map(([key, child]) => [
      key, sensitiveKey.test(key) || keys.has(key.toLowerCase()) || (key === 'state' && ('nonce' in record || 'code' in record || 'code_challenge' in record)) || (key === 'response' && typeof child === 'string') || (factorValue && key === 'value') || (key === 'codes' && record.requires_acknowledgement === true) ? '[redacted]' : visit(child, depth + 1),
    ]))
  }
  return visit(value, 0)
}
