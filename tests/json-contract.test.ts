import { describe, expect, it, vi } from 'vitest'
import { checkJsonContract, compileJsonContract } from '../src/utils/json-contract.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'
import { createExecutionContext } from '../src/utils/execution-context.js'

describe('JSON contracts', () => {
  const schema = { type: 'object', additionalProperties: false, required: ['value'], properties: {
    value: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'boolean' }, { type: 'null' }] },
    entries: { type: 'array', maxItems: 2, items: { type: 'string', format: 'uuid' } },
  } }
  it('preserves false, zero, null and absence without coercion', () => {
    for (const value of [false, 0, null]) {
      const input = { value }
      expect(checkJsonContract(input, schema)).toBe(input)
      expect(input).not.toHaveProperty('entries')
    }
    for (const value of [{}, { value: '0' }, { value: -1 }, { value: 1, extra: 'forbidden' }]) {
      expect(() => checkJsonContract(value, schema)).toThrow()
    }
  })
  it('checks nested formats, resource budgets and local-only references', () => {
    expect(() => checkJsonContract({ value: true, entries: ['invalid'] }, schema)).toThrow()
    expect(() => compileJsonContract({ $ref: 'https://example.invalid/remote' })).toThrow()
    expect(() => checkJsonContract('x'.repeat(2 * 1024 * 1024), { type: 'string' })).toThrow()
    expect(checkJsonContract({ id: 1 }, { $defs: { id: { type: 'integer' } }, type: 'object', properties: { id: { $ref: '#/$defs/id' } } })).toEqual({ id: 1 })
  })
  it('rejects invalid results before a Fragment transaction can commit', async () => {
    let commits = 0, rollbacks = 0
    const api = { schemaVersion: 2, uuid: 'write', module: 'test', fragment: true, params: [],
      transaction: { datasource: 'Test', rls: false },
      blocks: [{ uuid: 'starter', nextBlock: 'change' }, { uuid: 'change', functionName: 'probe', inputs: {}, nextBlock: null }],
      response: { value: 'wrong' }, resultSchema: schema }
    const mutation = vi.fn(async () => ({}))
    await expect(executeFragmentCommand({ fragmentUuid: 'write', params: {} }, {
      context: createExecutionContext(), loadApiJson: async () => api,
      resolveCapabilities: () => ({ blocks: ['probe'], modules: ['test'], datasources: { Test: { read: [], write: [], rls: false } } }),
      blockDefinitions: { probe: { executor: mutation, allowedOutputs: [], effect: 'write' } },
      executeTransaction: async (_source, run) => {
        try { const value = await run(vi.fn()); commits++; return value }
        catch (error) { rollbacks++; throw error }
      },
    })).rejects.toMatchObject({ data: { code: 'API_JSON_INVALID_RESPONSE' } })
    expect(mutation).toHaveBeenCalledTimes(1)
    expect({ commits, rollbacks }).toEqual({ commits: 0, rollbacks: 1 })
  })
})
