import { timestampNanoseconds } from './datetime-precision.js'
export type DatetimeDifferenceUnit = 'milliseconds' | 'seconds' | 'days'
export function datetimeDifferenceOptions(value: unknown): { from: unknown, unit: DatetimeDifferenceUnit } {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !Object.hasOwn(value, 'from') || Object.keys(value).some(key => !['from', 'unit'].includes(key))) throw new Error('Invalid time difference options')
  const options = value as { from: unknown, unit?: unknown }
  const unit = options.unit === undefined ? 'seconds' : options.unit
  if (unit !== 'milliseconds' && unit !== 'seconds' && unit !== 'days') throw new Error('Invalid time difference unit')
  return { from: options.from, unit }
}
/** Whole UTC milliseconds, seconds or fixed 86400-second days, rounded down; never calendar days. */
export function datetimeDifference(value: unknown, from: unknown, unit: DatetimeDifferenceUnit = 'seconds'): number {
  if (unit !== 'milliseconds' && unit !== 'seconds' && unit !== 'days') throw new Error('Invalid time difference unit')
  const delta = timestampNanoseconds(value, true) - timestampNanoseconds(from, true)
  const divisor = unit === 'days' ? 86400000000000n : unit === 'milliseconds' ? 1000000n : 1000000000n
  // BigInt division truncates toward zero; expiration windows require floor.
  const whole = delta / divisor - (delta < 0n && delta % divisor !== 0n ? 1n : 0n)
  const result = Number(whole)
  if (!Number.isSafeInteger(result)) throw new Error('Time difference exceeds safe integer range')
  return result
}
