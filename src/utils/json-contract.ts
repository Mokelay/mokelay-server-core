import { createHash } from 'node:crypto'
import { Ajv } from 'ajv'
import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import type { ValidateFunction } from 'ajv'
import { mokelayError } from './mokelay-error.js'

// A complete application can contain hundreds of distinct input/result schemas.
// Keep a bounded working set across dependency closures, with a byte budget as
// well as an entry limit so large user schemas cannot retain unlimited memory.
const validators = new Map<string, { validate: ValidateFunction, bytes: number }>()
// Multi-module releases can contain thousands of small contracts. A 1024-entry
// cache thrashed while preflighting shared dependency closures even though the
// complete schema working set was far below the independent byte budget.
// 4,375 distinct contracts in the full release occupy 2.84 MB of source.
const maxCachedContracts = 5120
const maxCachedSchemaBytes = 8 * 1024 * 1024
let cachedSchemaBytes = 0

function boundedJson(value: unknown, maxBytes: number, maxNodes: number) {
  const pending: { value: unknown, depth: number }[] = [{ value, depth: 0 }]
  let count = 0
  while (pending.length) {
    const item = pending.pop()!
    if (++count > maxNodes || item.depth > 64) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', 'JSON 结构超过节点或深度预算。', 400)
    if (item.value && typeof item.value === 'object') {
      for (const child of Object.values(item.value)) pending.push({ value: child, depth: item.depth + 1 })
    }
  }
  const text = JSON.stringify(value)
  if (text === undefined || Buffer.byteLength(text) > maxBytes) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', 'JSON 超过字节预算或不是 JSON 值。', 400)
  return text
}

// Compiling the draft meta-schema once avoids thousands of identical setup
// passes during a cold application start. Identified schemas get a private
// namespace. Anonymous schemas never register their parsed object permanently.
function compiler(draft2020: boolean) {
  const Constructor = draft2020 ? Ajv2020 : Ajv
  const ajv = new Constructor({ addUsedSchema: false, strict: false, allErrors: false, ownProperties: true, coerceTypes: false, useDefaults: false, removeAdditional: false, validateFormats: true })
  // The formats package performs local computation; no remote schema loading is configured.
  ;(addFormats as unknown as (ajv: Ajv) => void)(ajv)
  ajv.addFormat('binary', true)
  ajv.addFormat('password', true)
  return ajv
}

const anonymous = new Map<boolean, ReturnType<typeof compiler>>()

export function compileJsonContract(schema: unknown): ValidateFunction {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw mokelayError('PROCESSOR_INVALID_CONFIG', 'schema_check 需要 JSON Schema 对象。', 400)
  const text = boundedJson(schema, 512 * 1024, 20000)
  const hash = createHash('sha256').update(text).digest('hex')
  const cached = validators.get(hash)
  if (cached) {
    validators.delete(hash)
    validators.set(hash, cached)
    return cached.validate
  }
  let identified = false
  const pending = [schema as Record<string, unknown>]
  while (pending.length) {
    const current = pending.pop()!
    for (const [key, value] of Object.entries(current)) {
      if (typeof value === 'string' && ['$id','id','$anchor','$dynamicAnchor','$recursiveAnchor'].includes(key)) identified = true
      if (['$ref','$dynamicRef','$recursiveRef'].includes(key) && (typeof value !== 'string' || !value.startsWith('#'))) throw mokelayError('PROCESSOR_INVALID_CONFIG', '契约只允许发布内嵌的本地引用。', 400)
      if (value && typeof value === 'object') pending.push(value as Record<string, unknown>)
    }
  }
  const draft = (schema as Record<string, unknown>).$schema
  const draft2020 = typeof draft === 'string' && draft.includes('2020-12')
  const ajv = (!identified && anonymous.get(draft2020)) || compiler(draft2020)
  if (!identified) anonymous.set(draft2020, ajv)
  const input = JSON.parse(text)
  let validate: ValidateFunction
  try { validate = ajv.compile(input) }
  catch { throw mokelayError('PROCESSOR_INVALID_CONFIG', 'JSON Schema 无效或存在未解析的引用。', 400) }
  finally { if (!identified) ajv.removeSchema(input) }
  const bytes = Buffer.byteLength(text)
  while (validators.size >= maxCachedContracts || cachedSchemaBytes + bytes > maxCachedSchemaBytes) {
    const oldest = validators.keys().next().value!
    cachedSchemaBytes -= validators.get(oldest)!.bytes
    validators.delete(oldest)
  }
  validators.set(hash, { validate, bytes })
  cachedSchemaBytes += bytes
  return validate
}

export function checkJsonContract(value: unknown, schema: unknown, label = 'value', large = false) {
  if (value === undefined) throw mokelayError('PROCESSOR_VALIDATION_FAILED', `${label} 缺失，不能作为 JSON 值。`, 400, undefined, { field: label, rule: 'required' })
  boundedJson(value, (large ? 36 : 2) * 1024 * 1024, large ? 800000 : 100000)
  const validate = compileJsonContract(schema)
  if (!validate(value)) {
    const first = validate.errors?.[0]
    throw mokelayError('PROCESSOR_VALIDATION_FAILED', `${label} 不符合 JSON 契约。`, 400, undefined,
      { field: label + (first?.instancePath ?? ''), rule: first?.keyword })
  }
  return value
}
