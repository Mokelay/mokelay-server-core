import { describe, expect, it } from 'vitest'
import { arrayWindow, validateArrayWindowArgs } from '../src/utils/processors/array-window.js'
import { arraySliceProcessor } from '../src/utils/processors/array_slice.js'

describe('bounded array batches', () => {
  it('visits 2000 records in 100-row windows without gaps, duplication or input changes', () => {
    const rows = Array.from({ length: 2000 }, (_, i) => ({ row: i + 1, value: String(i).padStart(4, '0') }))
    const copy = structuredClone(rows), batches = Array.from({ length: 20 }, (_, i) => arrayWindow(rows, [i * 100, 100]))
    expect(batches.flat()).toEqual(rows); expect(rows).toEqual(copy)
    expect(arrayWindow([null, false, 0, '', { nested: ['😀'] }], [1, 3])).toEqual([false, 0, ''])
    expect(arrayWindow(rows, [1999, 100])).toEqual([rows[1999]])
    expect(arrayWindow(rows, [Number.MAX_SAFE_INTEGER, 100])).toEqual([])
  })
  it('rejects implicit coercion, unbounded windows and non-JSON or excessive inputs', () => {
    for (const args of [[], [0], [0, 1, 2], [-1, 1], ['0', 1], [0.5, 1], [0, 0], [0, 1001], [Infinity, 1], [0, '100']]) expect(() => arrayWindow([], args)).toThrow()
    for (const input of [null, {}, Array(2), [undefined], [NaN], [1n], Array(10001).fill(0), ['x'.repeat(8 * 1024 * 1024)]]) expect(() => arrayWindow(input, [0, 1])).toThrow()
    const cycle: unknown[] = []; cycle.push(cycle); expect(() => arrayWindow(cycle, [0, 1])).toThrow()
  })
  it('permits a checked dynamic offset but requires a static page size', () => {
    expect(() => validateArrayWindowArgs([{ template: '{{params.offset}}' }, 100], true)).not.toThrow()
    expect(() => validateArrayWindowArgs([0, { template: '{{params.limit}}' }], true)).toThrow()
    expect(() => validateArrayWindowArgs([{ template: '{{params.offset}}' }, 100])).toThrow()
    expect(() => arraySliceProcessor({ value: [], params: [-1, 1], label: 'batch' } as any)).toThrow()
  })
})
