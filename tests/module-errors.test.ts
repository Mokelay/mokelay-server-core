import { describe, expect, it } from 'vitest'
import { executeCurrentTimeBlock } from '../src/utils/blocks/currentTime.js'
import { createError } from 'h3'
import { moduleError, toMokelayErrorResponse } from '../src/utils/mokelay-error.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'

const definition = { statusCode: 409, message: 'Version changed.', detailsSchema: { type: 'object', required: ['field'], properties: { field: { const: 'version' } }, additionalProperties: false } }
const fragment = (code: string, condition = false) => ({ schemaVersion: 2, module: 'sample', uuid: 'sample__assert', fragment: true, params: [],
  blocks: [{ uuid: 'starter', nextBlock: 'check' }, { uuid: 'check', functionName: 'assert', inputs: { condition, code, details: { field: 'version' } }, nextBlock: null }],
  response: { browser: { template: '{{browser.publicId}}' }, trace: { template: '{{traceId}}' } } })
const context = createExecutionContext({ browser: { id: '1', publicId: '00000000-0000-4000-8000-000000000001' }, traceId: 'server-trace' })
const options = (value: unknown) => ({ context, loadApiJson: async () => value, resolveCapabilities: () => ({ blocks: ['assert'], modules: ['sample'], datasources: {}, errors: { VERSION_CONFLICT: definition } }) })

describe('host-approved module errors and browser context', () => {
  it('keeps approved details and rejects serialized or forged module error objects', () => {
    expect(toMokelayErrorResponse(moduleError('VERSION_CONFLICT', definition, { field: 'version' }))).toEqual({ ok: false, error: { code: 'VERSION_CONFLICT', message: 'Version changed.', details: { field: 'version' } } })
    expect(toMokelayErrorResponse(createError({ statusCode: 409, message: 'Untrusted', data: { code: 'VERSION_CONFLICT' } })).error.code).toBe('INTERNAL_ERROR')
    expect(() => moduleError('VERSION_CONFLICT', definition, { field: 'version', secret: 'never public' })).toThrow()
  })
  it('propagates a module assertion with host-owned message and status', async () => {
    const config = fragment('VERSION_CONFLICT')
    await expect(executeFragmentCommand({ fragmentUuid: config.uuid, params: {} }, options(config))).rejects.toMatchObject({ statusCode: 409, message: 'Version changed.', data: { code: 'VERSION_CONFLICT', details: { field: 'version' } } })
  })
  it('rejects unregistered codes during preflight even on an unreachable successful assertion', async () => {
    const config = fragment('NOT_REGISTERED', true)
    await expect(executeFragmentCommand({ fragmentUuid: config.uuid, params: {} }, options(config))).rejects.toMatchObject({ data: { code: 'API_JSON_INVALID_SCHEMA' } })
  })
  it('exposes immutable host browser and trace fields without accepting client context overrides', async () => {
    const config = fragment('VERSION_CONFLICT', true)
    expect(Object.isFrozen(context.browser)).toBe(true)
    const r = await executeFragmentCommand({ fragmentUuid: config.uuid, params: {} }, options(config))
    expect(r.data).toEqual({ browser: context.browser!.publicId, trace: 'server-trace' })
    await expect(executeFragmentCommand({ fragmentUuid: config.uuid, params: { browser: { id: '2' } } }, options(config))).rejects.toMatchObject({ data: { code: 'FRAGMENT_PARAMETER_UNDECLARED' } })
    expect(() => createExecutionContext({ browser: { id: '1;select', publicId: context.browser!.publicId } })).toThrow()
  })
})

it('reads time at node execution rather than a previously captured request timestamp', async () => {
  const before = Date.now()
  const result = await executeCurrentTimeBlock({} as never)
  expect(Date.parse(String(result.value))).toBeGreaterThanOrEqual(before)
  expect(Date.parse(String(result.value))).toBeLessThanOrEqual(Date.now())
})
