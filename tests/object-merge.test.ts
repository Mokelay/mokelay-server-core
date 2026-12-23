import { describe, expect, it } from 'vitest'
import { mergeJsonObjects, ObjectCompositionError } from '../src/utils/processors/object-composition.js'
import { objectMergeProcessor } from '../src/utils/processors/object_merge.js'

describe('bounded non-overwriting JSON object composition', () => {
  it('preserves absent fields and exact falsy values while deeply isolating every nested candidate', () => {
    const shared = { items: [{ value: false }] }
    const input = [{ id: '9007199254740993', zero: 0, empty: '', nullable: null }, {}, { a: shared, b: shared }]
    const result = mergeJsonObjects(input)
    expect(result).toEqual({ id: '9007199254740993', zero: 0, empty: '', nullable: null, a: shared, b: shared })
    expect(result).not.toHaveProperty('missing')
    ;(result.a as typeof shared).items[0]!.value = true
    expect(shared.items[0]!.value).toBe(false)
    expect((result.b as typeof shared).items[0]!.value).toBe(false)
    expect(mergeJsonObjects([])).toEqual({})
    expect(mergeJsonObjects([Object.assign(Object.create(null), { safe: null })])).toEqual({ safe: null })
  })
  it('rejects duplicate fields even if equal instead of overwriting a previous identity or permission', () => {
    for (const value of [[{ id: 'trusted' }, { id: 'untrusted' }], [{ enabled: false }, { enabled: false }], [{ nested: {} }, { nested: { x: 1 } }]]) {
      expect(() => mergeJsonObjects(value)).toThrowError(expect.objectContaining({ kind: 'value' }))
    }
  })
  it('does not read getters, invoke toJSON or copy prototype and hidden properties', () => {
    let touched = 0
    const getter = Object.defineProperty({}, 'value', { enumerable: true, get() { touched++; return 'secret' } })
    const toJSON = { toJSON() { touched++; return {} } }
    for (const input of [getter, toJSON, Object.create({ inherited: true }), Object.defineProperty({}, 'hidden', { value: 1 }), JSON.parse('{"nested":{"__proto__":{"polluted":true}}}'), JSON.parse('{"constructor":0}'), JSON.parse('{"prototype":null}'), { [Symbol('hidden')]: true }]) {
      expect(() => mergeJsonObjects([input])).toThrowError(ObjectCompositionError)
    }
    expect(touched).toBe(0)
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })
  it('rejects cycles, exotic objects and non-JSON values without coercing or dropping them', () => {
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic
    for (const item of [undefined, BigInt(1), NaN, Infinity, () => 1, Symbol('x'), new Date(), new Map(), cyclic]) {
      expect(() => mergeJsonObjects([{ item }])).toThrowError(expect.objectContaining({ kind: 'value' }))
    }
    for (const value of [null, {}, [null], [false], [[]], [1], ['text']]) expect(() => mergeJsonObjects(value)).toThrow()
  })
  it('rejects sparse arrays, attached attributes and array accessors at every level', () => {
    let reads = 0
    const accessor = Object.defineProperty([{}], '0', { enumerable: true, get() { reads++; return {} } })
    const extra = Object.assign([{}], { extra: true })
    const symbol = Object.assign([{}], { [Symbol('extra')]: true })
    for (const input of [new Array(1), accessor, extra, symbol, [{ nested: new Array(1) }], [{ nested: extra }]]) expect(() => mergeJsonObjects(input)).toThrow()
    expect(reads).toBe(0)
  })
  it('bounds object count and combined fields, accepting the complete maximum without truncation', () => {
    expect(mergeJsonObjects(Array.from({ length: 100 }, () => ({})))).toEqual({})
    expect(() => mergeJsonObjects(Array.from({ length: 101 }, () => ({})))).toThrowError(expect.objectContaining({ kind: 'limit' }))
    const fields = (start: number, count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => ['k' + (start + index), index]))
    expect(Object.keys(mergeJsonObjects([fields(0, 500), fields(500, 500)]))).toHaveLength(1000)
    expect(() => mergeJsonObjects([fields(0, 500), fields(500, 501)])).toThrowError(expect.objectContaining({ kind: 'limit' }))
  })
  it('enforces encoded byte, depth and JSON node budgets on nested values', () => {
    for (const text of ['x'.repeat(2 * 1024 * 1024), '界'.repeat(700_000)]) expect(() => mergeJsonObjects([{ text }])).toThrowError(expect.objectContaining({ kind: 'limit' }))
    let nested: unknown = null
    for (let i = 0; i < 30; i++) nested = { next: nested }
    expect(() => mergeJsonObjects([{ nested }])).not.toThrow()
    expect(() => mergeJsonObjects([{ nested: { next: nested } }])).toThrowError(expect.objectContaining({ kind: 'limit' }))
    expect(() => mergeJsonObjects([{ many: Array(50_000).fill(null) }])).toThrowError(expect.objectContaining({ kind: 'limit' }))
  })
  it('reports stable processor errors without echoing secret input values', () => {
    expect(objectMergeProcessor({ value: [{ enabled: false }, { count: 0 }], params: [], label: 'response' })).toEqual({ enabled: false, count: 0 })
    expect(() => objectMergeProcessor({ value: [], params: [null], label: 'response' })).toThrowError(expect.objectContaining({ data: expect.objectContaining({ code: 'PROCESSOR_INVALID_CONFIG' }) }))
    expect(() => objectMergeProcessor({ value: [{ id: 'secret-one' }, { id: 'secret-two' }], params: [], label: 'response' })).toThrowError(expect.objectContaining({ data: expect.objectContaining({ code: 'PROCESSOR_VALIDATION_FAILED' }) }))
    expect(() => objectMergeProcessor({ value: Array.from({ length: 101 }, () => ({})), params: [], label: 'response' })).toThrowError(expect.objectContaining({ data: expect.objectContaining({ code: 'RUNTIME_LIMIT_EXCEEDED' }) }))
    try { mergeJsonObjects([{ id: 'secret-one' }, { id: 'secret-two' }]) } catch (error) { expect(String(error)).not.toMatch(/secret-one|secret-two/) }
  })
})
