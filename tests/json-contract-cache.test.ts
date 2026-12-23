import { expect, it } from 'vitest'
import { compileJsonContract, checkJsonContract } from '../src/utils/json-contract.js'

it('reuses contracts across a full application working set while detecting schema changes', () => {
  const schema = { type: 'string', minLength: 2, description: 'working-set anchor' }
  const original = compileJsonContract(schema)
  // The current seven-module release already has over 4300 distinct top-level
  // contracts. Repeated dependency validation must retain that working set.
  for (let index = 0; index < 4500; index++) compileJsonContract({ type: 'integer', minimum: index, description: 'application contract' })
  expect(compileJsonContract(structuredClone(schema))).toBe(original)
  schema.minLength = 4
  expect(compileJsonContract(schema)).not.toBe(original)
  expect(() => checkJsonContract('abc', schema)).toThrow()
  expect(checkJsonContract('abcd', schema)).toBe('abcd')
}, 30_000)

it('evicts large contracts at the aggregate schema byte budget without caching invalid schemas', () => {
  const schema = { type: 'string', description: 'byte-budget anchor' }, original = compileJsonContract(schema)
  // Each schema stays within the per-contract 512 KiB input bound. Together
  // they exceed the 8 MiB cache bound well before reaching its entry limit.
  for (let index = 0; index < 24; index++) compileJsonContract({ type: 'string', description: String(index) + 'x'.repeat(400 * 1024) })
  expect(compileJsonContract(schema)).not.toBe(original)
  for (let attempt = 0; attempt < 2; attempt++) expect(() => compileJsonContract({ type: 'unknown-type' })).toThrow()
}, 15_000)

it('isolates local definitions, repeated IDs and failed compilations across drafts', () => {
  for (const draft of [undefined, 'https://json-schema.org/draft/2020-12/schema']) {
    const local = (value: number, id?:string) => compileJsonContract({
      $schema:draft, $id:id, $defs:{ Data:{const:value} }, $ref:'#/$defs/Data',
    })
    for (const id of [undefined,'https://example.test/contract']) {
      const one=local(1,id), two=local(2,id)
      expect(one(1)).toBe(true)
      expect(one(2)).toBe(false)
      expect(two(2)).toBe(true)
      expect(two(1)).toBe(false)
    }
    expect(() => compileJsonContract({$schema:draft,$ref:'#/$defs/Data'})).toThrow()
    expect(local(3)(3)).toBe(true)
  }
  expect(() => compileJsonContract({$dynamicRef:'https://example.test/contract'})).toThrow()
})
