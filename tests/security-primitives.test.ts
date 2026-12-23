import { randomBytes } from 'node:crypto'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { executeRandomIdBlock } from '../src/utils/blocks/randomId.js'
import { executeSecretCryptoBlock } from '../src/utils/blocks/secretCrypto.js'
import { buildConditionSql } from '../src/utils/blocks/shared.js'
import { digestProcessor } from '../src/utils/processors/digest.js'
import { datetimeNormalizeProcessor } from '../src/utils/processors/datetime_normalize.js'
import type { BlockExecutorInput } from '../src/utils/orchestration-schema.js'

function input(inputs: Record<string, unknown>, extra = {}): BlockExecutorInput {
  return { inputs, block: { uuid: 'x', functionName: 'test', inputs, nextBlock: null },
    executeSql: vi.fn(), processValue: vi.fn(), invokeFragment: vi.fn(), ...extra }
}

describe('portable security primitives', () => {
  it('generates tokens with explicit entropy and URL-safe encoding', async () => {
    const values = await Promise.all(Array.from({ length: 32 }, () => executeRandomIdBlock(input({ format: 'token', bytes: 32 }))))
    expect(new Set(values.map(v => v.value)).size).toBe(32)
    expect(values.every(v => /^[A-Za-z0-9_-]{43}$/.test(String(v.value)))).toBe(true)
    expect((await executeRandomIdBlock(input({ format: 'uuid' }))).value).toMatch(/^[a-f\d-]{14}4[a-f\d-]{21}$/)
    await expect(executeRandomIdBlock(input({ format: 'token', bytes: 8 }))).rejects.toThrow()
  })

  it('signs through credential references, validates signatures and never returns key material', async () => {
    const key = randomBytes(32), resolveCredential = vi.fn(async () => key)
    const params = { operation: 'hmac', credentialRef: 'test.csrf', data: 'browser-A' }
    const mac = await executeSecretCryptoBlock(input(params, { resolveCredential }))
    expect(resolveCredential).toHaveBeenCalledWith('test.csrf', 'hmac')
    expect(Object.keys(mac).sort()).toEqual(['valid', 'value'])
    expect(await executeSecretCryptoBlock(input({ ...params, operation: 'verifyHmac', signature: mac.value }, { resolveCredential }))).toEqual({ value: null, valid: true })
    expect(await executeSecretCryptoBlock(input({ ...params, operation: 'verifyHmac', data: 'browser-B', signature: mac.value }, { resolveCredential }))).toEqual({ value: null, valid: false })
    await expect(executeSecretCryptoBlock(input(params))).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
    await expect(executeSecretCryptoBlock(input(params, { resolveCredential: async () => new Uint8Array(8) }))).rejects.toThrow()
  })

  it('keeps explicit NULL predicates effective even with optional=true', () => {
    const pg = new PgDialect()
    for (const conditionType of ['ISNULL', 'NOTNULL'] as const) {
      const query = buildConditionSql({ group: false, fieldName: 'revoked_at', fieldValue: null, optional: true, conditionType })!
      expect(pg.sqlToQuery(query)).toMatchObject({ sql: `"revoked_at" IS ${conditionType === 'NOTNULL' ? 'NOT ' : ''}NULL`, params: [] })
    }
  })

  it('hashes UTF-8 deterministically and normalizes offsets as instants', () => {
    expect(digestProcessor({ value: 'abc', params: [], label: 'input' })).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(datetimeNormalizeProcessor({ value: '2026-03-08T01:30:00-05:00', params: [3600], label: 'time' })).toBe('2026-03-08T07:30:00.000Z')
    expect(() => digestProcessor({ value: {}, params: [], label: 'input' })).toThrow()
    expect(() => datetimeNormalizeProcessor({ value: 'not a date', params: [], label: 'time' })).toThrow()
  })
})
