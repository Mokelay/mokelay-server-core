import { timestampNanoseconds } from './datetime-precision.js'
import { z } from 'zod'
import { processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

const options = z.object({ operator: z.enum(['eq','ne','gt','ge','lt','le']), value: z.unknown(), type: z.enum(['strict','integer','datetime']).default('strict') }).strict()
/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"compare","displayName":"类型化比较","category":"transform","description":"严格标量、任意精度十进制整数文本或保留至纳秒精度的带时区时间点比较；不进行隐式类型转换。","inputs":[{"key":"value","type":"unknown","required":true}],"params":[{"key":"options","type":"object","required":true,"description":"operator 为 eq/ne/gt/ge/lt/le；type 为 strict/integer/datetime；value 为比较值，可使用模板。"}],"outputs":[{"key":"value","type":"boolean"}],"errors":[{"code":"PROCESSOR_VALIDATION_FAILED","description":"比较类型不符。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const compareProcessor: ProcessorExecutor = ({ value, params, label }) => {
  const parsed = options.safeParse(params[0])
  if (params.length !== 1 || !parsed.success) return processorConfigError('compare', '需要 operator、value 和可选 type。')
  const p = parsed.data
  const invalid = () => processorValidationError('compare', label, '比较值类型不符。')
  function normalize(v: unknown): string | number | boolean | bigint | null {
    if (p.type === 'integer') {
      if (typeof v === 'number') { if (!Number.isSafeInteger(v)) return invalid(); return BigInt(v) }
      if (typeof v !== 'string' || v.length > 128 || !/^-?(?:0|[1-9][0-9]*)$/.test(v)) return invalid()
      return BigInt(v)
    }
    if (p.type === 'datetime') {
      try { return timestampNanoseconds(v) } catch { return invalid() }
    }
    if (v === null || typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) return v
    return invalid()
  }
  const a = normalize(value), b = normalize(p.value)
  if (p.operator === 'eq') return a === b
  if (p.operator === 'ne') return a !== b
  if (a === null || b === null || typeof a === 'boolean' || typeof a !== typeof b) return invalid()
  if (p.operator === 'gt') return a > b
  if (p.operator === 'ge') return a >= b
  if (p.operator === 'lt') return a < b
  return a <= b
}
