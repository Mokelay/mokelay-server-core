import { expect, it } from 'vitest'
import { checkFiniteNumber, checkJsonNumber, numberCheckMode } from '../src/utils/processors/json-number.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'

it('preserves precise decimal carriers, scientific notation, zeros and subnormal values', () => {
  for (const value of ['0', '-0.000', '0.1', '1.2300e2', '1e-7', '5e-324', '9007199254740991', '-9007199254740991', 0, 0.1]) {
    expect(checkJsonNumber(value)).toBe(value)
  }
})

it('rejects rounded decimal values, unsafe integers, underflow and overflow', () => {
  for (const value of ['9007199254740993', '0.10000000000000000001', '1.234567890123456789', '1e-400', '1e309', '4e-324', '9007199254740991.1', Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) {
    expect(() => checkJsonNumber(value)).toThrow()
  }
})

it('enforces JSON syntax, type and bounded text/exponent without coercing objects', () => {
  for (const value of ['', ' 1', '1 ', '+1', '01', '0x10', '.1', '1.', '1e10001', '0'.repeat(2001), null, true, [], {}, 1n]) expect(() => checkJsonNumber(value)).toThrow()
})

it('retains legacy finite-number semantics and ignored parameters', () => {
  for (const value of ['0x10', '+1', ' 1 ', '9007199254740993', 1e100]) expect(checkFiniteNumber(value)).toBe(value)
  for (const value of ['', '  ', true, null, {}, [], Infinity]) expect(() => checkFiniteNumber(value)).toThrow()
  for (const params of [[], [null], [12], [{ old: true }], ['ignored', false]]) expect(numberCheckMode(params)).toBe('legacy')
  expect(numberCheckMode([{ mode: 'legacy' }])).toBe('legacy')
  expect(numberCheckMode([{ mode: 'json-safe' }])).toBe('json-safe')
})

it('rejects invalid explicit modes and does not run configuration accessors', () => {
  let invoked = false
  const accessor = Object.defineProperty({}, 'mode', { get() { invoked = true; return 'json-safe' } })
  for (const params of [[{ mode: 'safe' }], [{ mode: 'json-safe', other: 1 }], [{ mode: 'json-safe' }, 1], [accessor]]) expect(() => numberCheckMode(params)).toThrow()
  expect(invoked).toBe(false)
})

it('executes precision protection before JSON parsing through the registered DSL kernel', async () => {
  const api: any = { schemaVersion: 2, module: 'organization', uuid: 'number_facts', fragment: true, params: ['input'],
    blocks: [{ uuid: 'starter', nextBlock: null }], response: { value: { template: '{{params.input}}', processors: [{ processor: 'number_check', param: { mode: 'json-safe' } }, 'json_parse'] } } }
  const run = (input: string) => executeFragmentCommand({ fragmentUuid: api.uuid, params: { input } }, { loadApiJson: async () => api })
  expect((await run('0.1')).data).toEqual({ value: 0.1 })
  await expect(run('0.10000000000000000001')).rejects.toMatchObject({ data: { code: 'PROCESSOR_VALIDATION_FAILED' } })
  api.response.value.processors[0].param.mode = 'invalid'
  await expect(run('1')).rejects.toMatchObject({ data: { code: 'PROCESSOR_INVALID_CONFIG' } })
})
