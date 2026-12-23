import { regexProcessor } from '../src/utils/processors/regex.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { describe, expect, it } from 'vitest'
import { contactNormalizeProcessor } from '../src/utils/processors/contact_normalize.js'
import { datetimeNormalizeProcessor } from '../src/utils/processors/datetime_normalize.js'
const contact = (value: unknown) => contactNormalizeProcessor({ value, params: [], label: 'identifier' })
const date = (value: string, options: unknown) => datetimeNormalizeProcessor({ value, params: [options], label: 'date' })
describe('pure contact normalization and UTC windows', () => {
  it('preserves local-part identity and normalizes only domain and phone formatting', () => {
    expect(contact({ kind: 'email', value: ' User.Name+Tag@EXAMPLE.COM ' })).toEqual({ kind: 'email', issuer: 'email:exact-local', value: 'User.Name+Tag@example.com', masked: 'U***@example.com' })
    expect(contact({ kind: 'phone', value: '+86 (138) 0000-0000' })).toEqual({ kind: 'phone', issuer: 'phone:e164', value: '+8613800000000', masked: '+86****0000' })
    for (const value of [{ kind: 'phone', value: '13800000000' }, { kind: 'phone', value: '+86１３８００００００００' }, { kind: 'email', value: 'a@example.com/ignored' }, { kind: 'email', value: 'a@b@c.com' }, { kind: 'email', value: 'a@example.com', tenant: '1' }]) expect(() => contact(value)).toThrow()
  })
  it('aligns UTC windows before offset and keeps legacy relative offsets', () => {
    expect(date('2026-12-03T01:59:59+08:00', { floorSeconds: 3600 })).toBe('2026-12-02T17:00:00.000Z')
    expect(date('2026-12-03T01:59:59+08:00', { floorSeconds: 86400, offsetSeconds: 86400 })).toBe('2026-12-03T00:00:00.000Z')
    expect(date('2026-12-03T01:59:59+08:00', 60)).toBe('2026-12-02T18:00:59.000Z')
    for (const options of [{ floorSeconds: 0 }, { floorSeconds: 1.5 }, { floorSeconds: 86401 }, { unknown: 1 }]) expect(() => date('2026-12-03T00:00:00Z', options)).toThrow()
  })
  it('adds boolean regex matching without changing the validation default', () => {
    const run = (value: unknown, params: unknown[]) => regexProcessor({ value, params, label: 'value' })
    expect(run('abc', ['^a'])).toBe('abc'); expect(() => run('xyz', ['^a'])).toThrow()
    expect(run('xyz', ['^a', 'test'])).toBe(false); expect(run('ABC', ['/abc/i', 'test'])).toBe(true)
    expect(() => run('abc', ['^a','unknown'])).toThrow()
  })
  it('freezes transport-owned peer address and rejects invalid source context', () => {
    const source = { ip: '127.0.0.1' }, context = createExecutionContext({ requestSource: source })
    source.ip = '203.0.113.1'; expect(context.requestSource?.ip).toBe('127.0.0.1'); expect(Object.isFrozen(context.requestSource)).toBe(true)
    expect(() => createExecutionContext({ requestSource: { ip: 'forwarded-header-not-an-ip' } })).toThrow()
  })

})
