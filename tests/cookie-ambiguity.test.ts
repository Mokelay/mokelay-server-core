import { createServer } from 'node:http'
import { createApp, defineEventHandler, toNodeListener } from 'h3'
import { expect, it, vi } from 'vitest'
import { executeReadCookieBlock, executeReadCookiesBlock, executeSetCookieBlock, setCookieInputs } from '../src/utils/blocks/cookies.js'

it('rejects duplicate credential cookies instead of choosing one attacker-controlled value', async () => {
  const app = createApp()
  app.use(defineEventHandler(event => executeReadCookieBlock({ event, inputs: { name: '__Host-auth_test' },
    block: { uuid: 'cookie', functionName: 'readCookie', inputs: {}, nextBlock: null },
    executeSql: vi.fn(), processValue: vi.fn(), invokeFragment: vi.fn() })))
  const server = createServer(toNodeListener(app)); await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  try {
    for (const cookie of ['__Host-auth_test=a; __Host-auth_test=b', '__Host-auth_test=a;__Host-auth_test=a', 'other=a', '__Host-auth_test=' + 'a'.repeat(4097)]) {
      expect(await (await fetch(url, { headers: { cookie } })).json()).toEqual({ value: null })
    }
    expect(await (await fetch(url, { headers: { cookie: 'other=x; __Host-auth_test=valid' } })).json()).toEqual({ value: 'valid' })
  } finally { await new Promise<void>(done => server.close(() => done())) }
})

it('sets an absolute cookie deadline without moving it on repeat responses', async () => {
  const deadline = new Date(Date.now() + 60000).toISOString()
  expect(setCookieInputs.safeParse({ name: 'token', value: 'x' }).success).toBe(false)
  expect(setCookieInputs.safeParse({ name: 'token', value: 'x', maxAge: 60, expires: deadline }).success).toBe(false)
  expect(setCookieInputs.safeParse({ name: 'token', value: 'x', expires: 'not-a-date' }).success).toBe(false)
  const app = createApp()
  app.use(defineEventHandler(async event => {
    await executeSetCookieBlock({ event, inputs: { name: '__Host-test', value: 'session-secret', expires: deadline },
      block: { uuid: 'set', functionName: 'setCookie', inputs: {}, nextBlock: null }, executeSql: vi.fn(), processValue: vi.fn(), invokeFragment: vi.fn() })
    return { ok: true }
  }))
  const server = createServer(toNodeListener(app)); await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  try {
    const first = (await fetch(url)).headers.get('set-cookie')!
    expect(first).toContain('Expires=' + new Date(deadline).toUTCString())
    expect(first).not.toContain('Max-Age')
    for (const flag of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/']) expect(first).toContain(flag)
    expect((await fetch(url)).headers.get('set-cookie')).toBe(first)
  } finally { await new Promise<void>(done => server.close(() => done())) }
})

it('lists only unique prefix-matched cookies and rejects overflow instead of truncating credentials', async () => {
  const app = createApp()
  app.use(defineEventHandler(event => executeReadCookiesBlock({ event, inputs: { prefix: '__Host-auth_', maxItems: 3 },
    block: { uuid: 'cookies', functionName: 'readCookies', inputs: {}, nextBlock: null }, executeSql: vi.fn(), processValue: vi.fn(), invokeFragment: vi.fn() })))
  const server = createServer(toNodeListener(app)); await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  try {
    expect(await (await fetch(url, { headers: { cookie: 'other=secret; __Host-auth_a=one; __Host-auth_b=two; __Host-auth_a=forged; __Host-auth_c=' } })).json()).toEqual({ items: [{ name: '__Host-auth_b', value: 'two' }] })
    expect(await (await fetch(url, { headers: { cookie: '__Host-auth_a=' + 'x'.repeat(4097) } })).json()).toEqual({ items: [] })
    expect((await fetch(url, { headers: { cookie: ['a', 'b', 'c', 'd'].map(n => '__Host-auth_' + n + '=value').join('; ') } })).status).toBe(400)
  } finally { await new Promise<void>(done => server.close(() => done())) }
})
