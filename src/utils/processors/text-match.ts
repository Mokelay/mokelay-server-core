import { pinyin } from 'pinyin-pro'

/** Literal matching only: no regex, locale state, database or authorization. */
export class TextMatchError extends Error {
  constructor(public readonly kind: 'config' | 'value' | 'limit', message: string) { super(message) }
}
type Options = { query: string; mode?: 'exact' | 'prefix' | 'contains'; caseSensitive?: boolean; normalization?: 'NFC' | 'NFKC'; phonetic?: 'none' | 'pinyin' | 'pinyin_surname' }
const fail = (kind: TextMatchError['kind'], message: string): never => { throw new TextMatchError(kind, message) }
function text(value: unknown, max: number, kind: 'config' | 'value'): string {
  if (typeof value !== 'string') fail(kind, '需要文本，不能隐式转换类型。')
  const input = value as string
  if (input.length > max * 2 || Array.from(input).length > max) fail('limit', '文本长度超过预算。')
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(input)) fail(kind, '文本包含无效 Unicode。')
  return input
}
export function validateTextMatchOptions(value: unknown, template?: (value: unknown) => boolean): asserts value is Options {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('config', '需要文本匹配配置对象。')
  const raw = value as Record<string, unknown>
  if (Object.getOwnPropertySymbols(raw).length) fail('config', '不支持 Symbol 配置。')
  for (const key of Object.getOwnPropertyNames(raw)) {
    const descriptor = Object.getOwnPropertyDescriptor(raw, key)!
    if (!['query', 'mode', 'caseSensitive', 'normalization', 'phonetic'].includes(key) || !descriptor.enumerable || !('value' in descriptor)) fail('config', '配置字段无效。')
  }
  if (!Object.hasOwn(raw, 'query')) fail('config', '必须声明 query。')
  if (!template?.(raw.query)) text(raw.query, 256, 'config')
  if (raw.mode !== undefined && !['exact', 'prefix', 'contains'].includes(raw.mode as string)) fail('config', 'mode 无效。')
  if (raw.caseSensitive !== undefined && typeof raw.caseSensitive !== 'boolean') fail('config', 'caseSensitive 必须为布尔值。')
  if (raw.normalization !== undefined && !['NFC', 'NFKC'].includes(raw.normalization as string)) fail('config', 'normalization 无效。')
  if (raw.phonetic !== undefined && !['none', 'pinyin', 'pinyin_surname'].includes(raw.phonetic as string)) fail('config', 'phonetic 无效。')
}
export function matchText(value: unknown, raw: unknown): boolean {
  validateTextMatchOptions(raw)
  const phonetic = raw.phonetic ?? 'none'
  let source = text(value, phonetic === 'none' ? 4096 : 512, 'value').normalize(raw.normalization ?? 'NFC')
  let query = raw.query.normalize(raw.normalization ?? 'NFC')
  if (phonetic !== 'none') {
    source = pinyin(source, { type: 'array', toneType: 'none', nonZh: 'consecutive', v: true, ...(phonetic === 'pinyin_surname' ? { mode: 'surname' as const } : {}) }).join('')
    // Full syllables, no initials or tone guessing. Whitespace separates syllables.
    source = source.replace(/\s/gu, '').replace(/ü/giu, 'v')
    query = query.replace(/\s/gu, '').replace(/ü/giu, 'v')
  }
  if (!raw.caseSensitive) { source = source.toLowerCase(); query = query.toLowerCase() }
  switch (raw.mode ?? 'contains') {
    case 'exact': return source === query
    case 'prefix': return source.startsWith(query)
    default: return source.includes(query)
  }
}
