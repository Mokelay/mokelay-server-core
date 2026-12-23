import { expect, it } from 'vitest'
import { blockDefinitions } from '../src/utils/blocks/index.js'
import { redactDebugValue } from '../src/utils/debug.js'

const proof = 'lark.files.write:7:12:' + 's'.repeat(43)
it.each(['getObject','putObject','headObject','deleteObject'])('%s hides the approved storage capability as well as private keys', name => {
  const definition = blockDefinitions[name]!
  expect(definition.sensitiveInputs).toContain('providerRef')
  const redacted = redactDebugValue({ providerRef: proof, objectKey: 'private/object', versionKey: 'opaque-version', expectedBytes: 123 }, definition.sensitiveInputs)
  expect(redacted).toMatchObject({ providerRef: '[redacted]', objectKey: '[redacted]', expectedBytes: 123 })
  expect(JSON.stringify(redacted)).not.toContain(proof)
})
it('intermediate Fragment outputs and diagnostic URLs cannot expose a storage capability', () => {
  const redacted = redactDebugValue({ result: { providerRef: proof, provider_ref: proof, owner: '7' }, nested: [{ providerRef: proof }],
    link: 'https://example.test/object?providerRef=' + encodeURIComponent(proof) })
  expect(JSON.stringify(redacted)).not.toContain(proof)
  expect(redacted).toMatchObject({ result: { providerRef: '[redacted]', provider_ref: '[redacted]', owner: '7' } })
})
