/** Shared by the runtime and API IDE; storage coordinates are host-approved. */
export function objectOperationInputError(value: unknown, operation: 'headObject' | 'deleteObject', template: (value: unknown) => boolean = () => false): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return `${operation} 输入必须是对象。`
  const input = value as Record<string, unknown>
  if (Object.keys(input).some(key => !['providerRef', 'objectKey', 'versionKey'].includes(key))) return `${operation} 包含未知输入。`
  for (const [key, maximum] of [['providerRef', 128], ['objectKey', 1024], ['versionKey', 200]] as const) {
    const item = input[key]
    if (key === 'versionKey' && item === undefined) continue
    if (!template(item) && (typeof item !== 'string' || !item.length || item.length > maximum || /[\x00-\x1f\x7f]/.test(item))) return `${operation} ${key} 必须是无控制字符的有效文本或模板。`
  }
  return null
}

export function objectWriteInputError(value: unknown, template: (value: unknown) => boolean = () => false): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'putObject 输入必须是对象。'
  const input = value as Record<string, unknown>
  const allowed = ['providerRef', 'objectKey', 'sourceRef', 'expectedBytes', 'expectedSha256', 'maxBytes']
  if (Object.keys(input).some(key => !allowed.includes(key))) return 'putObject 包含未知输入。'
  for (const [key, maximum] of [['providerRef', 128], ['objectKey', 1024], ['sourceRef', 128]] as const) {
    const item = input[key]
    if (!template(item) && (typeof item !== 'string' || !item.length || item.length > maximum || /[\x00-\x1f\x7f]/.test(item))) return `putObject ${key} 必须是无控制字符的有效文本或模板。`
  }
  for (const [key, minimum] of [['expectedBytes', 0], ['maxBytes', 1]] as const) if (!template(input[key]) && (!Number.isSafeInteger(input[key]) || (input[key] as number) < minimum || (input[key] as number) > 104857600)) return `putObject ${key} 字节预算无效。`
  if (!template(input.expectedSha256) && (typeof input.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.expectedSha256))) return 'putObject 需要精确的SHA-256摘要或模板。'
  if (typeof input.expectedBytes === 'number' && typeof input.maxBytes === 'number' && input.expectedBytes > input.maxBytes) return 'putObject 声明大小超过字节上限。'
  return null
}
