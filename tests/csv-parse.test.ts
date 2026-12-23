import { describe, expect, it } from 'vitest'
import { parseCsv, validateCsvOptions } from '../src/utils/processors/csv-parser.js'
import { csvParseProcessor } from '../src/utils/processors/csv_parse.js'

const options = { maxRows: 2000, maxColumns: 20, maxFieldLength: 2000, maxBytes: 2 * 1024 * 1024 }
const run = (value: unknown, patch = {}) => csvParseProcessor({ value, params: [{ ...options, ...patch }], label: 'csv' })
const error = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) })
describe('bounded CSV candidates', () => {
  it('accepts UTF-8 BOM and preserves Unicode, empty cells, numeric strings and quoted comma/quote content', () => {
    expect(run('\uFEFFemployee_no,name,note\r\n00123,张😀,"quoted, ""value"""\r\n0,false,\r\n')).toEqual({
      headers: ['employee_no', 'name', 'note'], rows: [
        { row: 1, line: 2, values: { employee_no: '00123', name: '张😀', note: 'quoted, "value"' } },
        { row: 2, line: 3, values: { employee_no: '0', name: 'false', note: '' } },
      ],
    })
  })
  it('retains multiline cell bytes and reports the physical start line of each data record', () => {
    expect(run('a,b\r\n"one\r\ntwo",x\r\n"three\nfour",y\nend,z')).toEqual({ headers: ['a', 'b'], rows: [
      { row: 1, line: 2, values: { a: 'one\r\ntwo', b: 'x' } }, { row: 2, line: 4, values: { a: 'three\nfour', b: 'y' } }, { row: 3, line: 6, values: { a: 'end', b: 'z' } },
    ] })
  })
  it('does not invent a trailing record or silently discard empty records', () => {
    expect(run('a\n')).toEqual({ headers: ['a'], rows: [] })
    expect(parseCsv('a\n\n""', options).rows).toEqual([{ row: 1, line: 2, values: { a: '' } }, { row: 2, line: 3, values: { a: '' } }])
    expect(parseCsv('a\n  text  ', options).rows[0]!.values.a).toBe('  text  ')
  })
  it('rejects malformed quotes, invalid Unicode, NUL, bare CR and uneven records without returning a partial candidate', () => {
    for (const input of ['', 'a,b\nx', 'a\nx,y', 'a\n"unterminated', 'a\na"b', 'a\n"x" trailing', 'a\nx\r', 'a\n\uD800', 'a\n\0']) expect(() => run(input)).toThrowError(error('PROCESSOR_VALIDATION_FAILED'))
  })
  it('rejects duplicate, empty, unsupported and prototype column names', () => {
    for (const input of ['a,a\nx,y', ',a\nx,y', '__proto__\nx', 'constructor\nx', 'prototype\nx', 'a b\nx']) expect(() => run(input)).toThrowError(error('PROCESSOR_VALIDATION_FAILED'))
    expect(() => run('extra\nx', { allowedColumns: ['a'] })).toThrowError(error('PROCESSOR_VALIDATION_FAILED'))
    expect(run('b,a\n1,2', { allowedColumns: ['a', 'b'] })).toMatchObject({ rows: [{ values: { a: '2', b: '1' } }] })
  })
  it('accepts exactly 2000 data records and distinctly rejects the 2001st record', () => {
    expect(parseCsv('a\n' + 'x\n'.repeat(2000), options).rows).toHaveLength(2000)
    expect(() => run('a\n' + 'x\n'.repeat(2001))).toThrowError(error('CSV_ROW_LIMIT_EXCEEDED'))
  })
  it('counts field code points instead of UTF-16 units and checks column limits', () => {
    expect(run('a\n😀😀', { maxFieldLength: 2 })).toMatchObject({ rows: [{ values: { a: '😀😀' } }] })
    expect(() => run('a\n😀😀😀', { maxFieldLength: 2 })).toThrowError(error('RUNTIME_LIMIT_EXCEEDED'))
    expect(() => run('a,b\nx,y', { maxColumns: 1 })).toThrowError(error('RUNTIME_LIMIT_EXCEEDED'))
  })
  it('bounds both UTF-8 input and repeated-key output amplification', () => {
    expect(() => run('a\n' + '😀'.repeat(100), { maxBytes: 300 })).toThrowError(error('RUNTIME_LIMIT_EXCEEDED'))
    const input = 'long_column_name\n' + '\n'.repeat(30)
    expect(new TextEncoder().encode(input).length).toBeLessThan(300)
    expect(() => run(input, { maxBytes: 300 })).toThrowError(error('RUNTIME_LIMIT_EXCEEDED'))
  })
  it('requires static, bounded and fully declared budgets even for empty input', () => {
    for (const input of [null, {}, { ...options, maxRows: 0 }, { ...options, maxRows: 10001 }, { ...options, maxColumns: 65 }, { ...options, maxBytes: 8388609 }, { ...options, maxFieldLength: 65537 }, { ...options, maxRows: { template: '{{params.limit}}' } }, { ...options, maxRows: 1.5 }, { ...options, unknown: true }, { ...options, allowedColumns: ['a', 'a'] }, { ...options, allowedColumns: [] }]) expect(() => validateCsvOptions(input)).toThrow()
    expect(() => csvParseProcessor({ value: '', params: [], label: 'csv' })).toThrowError(error('PROCESSOR_INVALID_CONFIG'))
    expect(() => run({ text: 'a\nb' })).toThrowError(error('PROCESSOR_VALIDATION_FAILED'))
  })
  it('never includes imported values in a format error', () => {
    try { run('a\n"PRIVATE_IMPORTED_VALUE"suffix') } catch (caught) { expect(String(caught)).not.toContain('PRIVATE_IMPORTED_VALUE'); return }
    throw new Error('Expected invalid CSV')
  })
})
