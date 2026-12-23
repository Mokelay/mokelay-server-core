import { describe, expect, it } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { arrayMapProcessor } from '../src/utils/processors/array_map.js'
import { arrayFilterProcessor } from '../src/utils/processors/array_filter.js'
import { executeReadBlock } from '../src/utils/blocks/read.js'
import { defaultValueProcessor } from '../src/utils/processors/default_value.js'

describe('bounded collection projection and deterministic reads', () => {
  it('supports missing-only defaults without overwriting explicit empty, null, false or zero', () => {
    for (const value of [null, '', false, 0]) expect(defaultValueProcessor({ value, params: ['fallback', 'missing'], label: 'value' })).toBe(value)
    expect(defaultValueProcessor({ value: undefined, params: ['fallback', 'missing'], label: 'value' })).toBe('fallback')
    expect(defaultValueProcessor({ value: '', params: ['legacy'], label: 'value' })).toBe('legacy')
  })
  it('preserves false, zero and null, rejects missing and prototype paths', () => {
    const value = [{ a: null }, { a: false }, { a: 0 }]
    expect(arrayMapProcessor({ value, params: ['/a'], label: 'test' })).toEqual([null, false, 0])
    expect(() => arrayMapProcessor({ value, params: ['/b'], label: 'test' })).toThrow()
    expect(() => arrayMapProcessor({ value, params: ['/__proto__'], label: 'test' })).toThrow()
    expect(() => arrayMapProcessor({ value: Array(1001).fill({ a: 0 }), params: ['/a'], label: 'test' })).toThrow()
    expect(arrayMapProcessor({ value: [{ 'a/b': 2 }], params: ['/a~1b'], label: 'test' })).toEqual([2])
  })
  it('filters by a local JSON contract without mutating or coercing values', () => {
    const value = [null, { enabled: true }, { enabled: 'true' }, { enabled: false }]
    expect(arrayFilterProcessor({ value, params: [{ type: 'object', required: ['enabled'], properties: { enabled: { const: true } } }], label: 'test' })).toEqual([{ enabled: true }])
    expect(value).toHaveLength(4)
    expect(() => arrayFilterProcessor({ value, params: [{ $ref: 'https://example.invalid/schema' }], label: 'test' })).toThrow()
  })
  it('projects explicit object fields and scalar constants without losing exact values', () => {
    const value = [{ public_id: '9007199254740993', flag: false, count: 0, nested: { 'a/b': null } }]
    const original = structuredClone(value)
    const fields = { id: { pointer: '/public_id' }, enabled: { pointer: '/flag' }, n: { pointer: '/count' }, empty: { pointer: '/nested/a~1b' }, descendants: { constant: false }, kind: { constant: 'member' } }
    expect(arrayMapProcessor({ value, params: [{ fields }], label: 'test' })).toEqual([{ id: '9007199254740993', enabled: false, n: 0, empty: null, descendants: false, kind: 'member' }])
    expect(value).toEqual(original)
    expect(arrayMapProcessor({ value: [], params: [{ fields }], label: 'test' })).toEqual([])
  })
  it('validates object projection configuration even when no rows are present', () => {
    for (const options of [undefined, {}, { fields: {} }, { fields: { x: { pointer: '/a', constant: null } } }, { fields: { x: { unknown: true } } }, { fields: { x: { constant: {} } } }, { fields: { x: { pointer: '/constructor/x' } } }, JSON.parse('{"fields":{"__proto__":{"constant":false}}}'), { fields: Object.fromEntries(Array.from({ length: 65 }, (_, i) => ['key' + i, { constant: 0 }])) }]) {
      expect(() => arrayMapProcessor({ value: [], params: [options], label: 'test' })).toThrowError(expect.objectContaining({ data: expect.objectContaining({ code: 'PROCESSOR_INVALID_CONFIG' }) }))
    }
    expect(() => arrayMapProcessor({ value: [{}], params: [{ fields: { x: { pointer: '/absent' } } }], label: 'test' })).toThrowError(expect.objectContaining({ data: expect.objectContaining({ code: 'PROCESSOR_VALIDATION_FAILED' }) }))
  })
  it('rejects oversized input and output amplification before returning a candidate', () => {
    const options = { fields: Object.fromEntries(Array.from({ length: 64 }, (_, i) => ['key' + i, { pointer: '/text' }])) }
    expect(() => arrayMapProcessor({ value: [{ text: '汉'.repeat(12_000) }], params: [options], label: 'test' })).toThrowError(expect.objectContaining({ data: expect.objectContaining({ code: 'RUNTIME_LIMIT_EXCEEDED' }) }))
    expect(() => arrayMapProcessor({ value: ['x'.repeat(2 * 1024 * 1024)], params: [''], label: 'test' })).toThrowError(expect.objectContaining({ data: expect.objectContaining({ code: 'RUNTIME_LIMIT_EXCEEDED' }) }))
  })
  it('places composite ordering before the row limit and lock, with identifiers escaped', async () => {
    let captured = ''
    await executeReadBlock({ inputs: { table: 'items', fields: ['id'], orderBy: [{ fieldName: 'published_at', direction: 'DESC' }, { fieldName: 'id', direction: 'DESC' }], lock: 'share' },
      inTransaction: true, databaseType: 'postgres', executeSql: async (query: never) => { captured = new PgDialect().sqlToQuery(query).sql; return { rows: [], databaseType: 'postgres' } } } as never)
    expect(captured).toContain('ORDER BY "published_at" DESC, "id" DESC LIMIT 1 FOR SHARE')
  })
})
