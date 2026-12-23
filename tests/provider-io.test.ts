import { createServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeHttpRequestBlock } from '../src/utils/blocks/httpRequest.js'
import { binaryCodecProcessor } from '../src/utils/processors/binary_codec.js'
let server: ReturnType<typeof createServer>, base: string
beforeAll(async () => {
  server = createServer(async (req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { location: base + '/ok' }); res.end(); return }
    if (req.url === '/slow') { await new Promise(done => setTimeout(done, 100)); res.end('{}'); return }
    if (req.url === '/large') { res.end('x'.repeat(2000)); return }
    if (req.url === '/invalid') { res.end('{invalid'); return }
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    res.writeHead(202, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ body: JSON.parse(Buffer.concat(chunks).toString()), key: req.headers['idempotency-key'], authorization: req.headers.authorization }))
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())) })
const run = (path = '/ok', timeoutMs = 1000, maxResponseBytes = 1024) => executeHttpRequestBlock({ inputs: { targetRef: 'approved', body: { a: 1 }, idempotencyKey: 'event-1' }, resolveHttpTarget: async (ref: string) => { expect(ref).toBe('approved'); return { url: base + path, method: 'POST', timeoutMs, maxResponseBytes, headers: { authorization: 'Bearer test-only' } } } } as never)
describe('host-approved bounded HTTP and byte encoding', () => {
  it('uses the host target and credential with a stable request idempotency key', async () => {
    expect(await run()).toEqual({ status: 202, data: { body: { a: 1 }, key: 'event-1', authorization: 'Bearer test-only' }, errorCode: null })
    await expect(executeHttpRequestBlock({ inputs: { targetRef: 'unregistered' } } as never)).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
  })
  it('rejects redirects and bounds response bytes, parsing and duration', async () => {
    expect(await run('/redirect')).toMatchObject({ status: 0, data: null, errorCode: 'HTTP_NETWORK_ERROR' })
    expect(await run('/large')).toMatchObject({ data: null, errorCode: 'HTTP_RESPONSE_TOO_LARGE' })
    expect(await run('/invalid')).toMatchObject({ data: null, errorCode: 'HTTP_RESPONSE_INVALID' })
    expect(await run('/slow', 10)).toMatchObject({ status: 0, data: null, errorCode: 'HTTP_TIMEOUT' })
  })
  it('preserves bytes and refuses noncanonical, invalid UTF-8 and oversized input', () => {
    const convert = (value: unknown, from: string, to: string) => binaryCodecProcessor({ value, params: [{ from, to }], label: 'bytes' })
    const bytes = convert('中文é', 'utf8', 'bytes')
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(convert(bytes, 'bytes', 'utf8')).toBe('中文é')
    expect(convert(convert(bytes, 'bytes', 'base64url'), 'base64url', 'hex')).toBe(Buffer.from('中文é').toString('hex'))
    for (const [value, from] of [['a', 'hex'], ['AA==', 'base64url'], ['AB', 'base64url'], ['ff', 'hex'], ['x'.repeat(1048577), 'utf8'], [[1, 2], 'bytes']]) expect(() => convert(value, from as string, 'utf8')).toThrow()
  })
})
