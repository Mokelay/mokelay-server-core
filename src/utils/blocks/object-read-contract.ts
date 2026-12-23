/** Shared literal/template contract; provider credentials never enter this input. */
export function objectReadInputError(value: unknown, template: (value: unknown) => boolean = () => false): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'getObject 输入必须是对象。'
  const input = value as Record<string, unknown>
  const fields = ['providerRef', 'objectKey', 'versionKey', 'expectedSha256', 'maxBytes', 'encoding']
  if (Object.keys(input).some(key => !fields.includes(key))) return 'getObject 包含未知输入。'
  for (const [key, maximum] of [['providerRef', 128], ['objectKey', 1024], ['versionKey', 200]] as const) {
    const item = input[key]
    if (key === 'versionKey' && item === undefined) continue
    if (!template(item) && (typeof item !== 'string' || !item.length || item.length > maximum)) return `getObject ${key} 必须是有效文本或模板。`
  }
  if (!template(input.expectedSha256) && (typeof input.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.expectedSha256))) return 'getObject 需要精确的SHA-256摘要或模板。'
  if (!template(input.maxBytes) && (!Number.isSafeInteger(input.maxBytes) || (input.maxBytes as number) < 1 || (input.maxBytes as number) > 8388608)) return 'getObject 字节上限必须在1–8388608范围内。'
  if (!template(input.encoding) && input.encoding !== 'utf8' && input.encoding !== 'base64') return 'getObject 编码必须为utf8或base64。'
  return null
}
