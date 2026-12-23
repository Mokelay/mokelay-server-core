/** Pure, bounded CSV parsing shared by the runtime and API editor. */
export class CsvError extends Error {
  constructor(readonly kind: 'config' | 'value' | 'limit' | 'rows', message: string) { super(message) }
}
export type CsvOptions = { maxRows: number; maxColumns: number; maxFieldLength: number; maxBytes: number; allowedColumns?: string[] }
const limits = { maxRows: 10000, maxColumns: 64, maxFieldLength: 65536, maxBytes: 8 * 1024 * 1024 } as const
const columnName = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value) && !['__proto__', 'prototype', 'constructor'].includes(value)

export function validateCsvOptions(value: unknown): CsvOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CsvError('config', 'CSV 需要显式资源预算。')
  const options = value as Record<string, unknown>
  if (Object.keys(options).some(key => !(Object.prototype.hasOwnProperty.call(limits, key) || key === 'allowedColumns'))) throw new CsvError('config', 'CSV 配置包含未知字段。')
  for (const [key, maximum] of Object.entries(limits)) if (!Number.isSafeInteger(options[key]) || (options[key] as number) < 1 || (options[key] as number) > maximum) throw new CsvError('config', `CSV ${key} 必须在 1–${maximum} 范围内。`)
  if (options.allowedColumns !== undefined && (!Array.isArray(options.allowedColumns) || !options.allowedColumns.length || options.allowedColumns.length > limits.maxColumns || options.allowedColumns.some(x => !columnName(x)) || new Set(options.allowedColumns).size !== options.allowedColumns.length)) throw new CsvError('config', 'CSV 允许列名必须唯一且有效。')
  return options as CsvOptions
}

export function parseCsv(value: unknown, configuration: unknown): { headers: string[]; rows: { row: number; line: number; values: Record<string, string> }[] } {
  const options = validateCsvOptions(configuration)
  if (typeof value !== 'string') throw new CsvError('value', 'CSV 输入必须是文本。')
  if (value.length > options.maxBytes || new TextEncoder().encode(value).length > options.maxBytes) throw new CsvError('limit', 'CSV 文本超过字节预算。')
  // A UTF-8 BOM is allowed only at the beginning; never trim or coerce cell data.
  const text = value.startsWith('\uFEFF') ? value.slice(1) : value
  let headers: string[] | undefined, fields: string[] = [], field = '', fieldLength = 0
  let state: 'start' | 'plain' | 'quoted' | 'closed' = 'start', touched = false, line = 1, startLine = 1
  const rows: { row: number; line: number; values: Record<string, string> }[] = []
  let outputBytes = 24 // Object, array and property-name framing.
  const accountOutput = (candidate: unknown) => {
    outputBytes += new TextEncoder().encode(JSON.stringify(candidate)).length + 1
    if (outputBytes > options.maxBytes) throw new CsvError('limit', 'CSV 解析结果超过字节预算。')
  }
  const invalid = (): never => { throw new CsvError('value', `CSV 第 ${line} 行格式无效。`) }
  const append = (character: string, length = 1) => {
    fieldLength += length
    if (fieldLength > options.maxFieldLength) throw new CsvError('limit', `CSV 第 ${line} 行字段超过码点预算。`)
    field += character
  }
  const finishField = () => {
    if (fields.length >= options.maxColumns) throw new CsvError('limit', 'CSV 列数超过预算。')
    fields.push(field); field = ''; fieldLength = 0; state = 'start'
  }
  const finishRow = () => {
    finishField()
    if (!headers) {
      if (fields.some(name => !columnName(name)) || new Set(fields).size !== fields.length || (options.allowedColumns && fields.some(name => !options.allowedColumns!.includes(name)))) throw new CsvError('value', 'CSV 表头存在空列、重复列或不允许的列名。')
      headers = fields
      accountOutput(headers)
    } else {
      if (fields.length !== headers.length) throw new CsvError('value', `CSV 第 ${startLine} 行的列数与表头不同。`)
      if (rows.length >= options.maxRows) throw new CsvError('rows', 'CSV 数据行数超过预算。')
      const candidate = { row: rows.length + 1, line: startLine, values: Object.fromEntries(headers.map((key, index) => [key, fields[index]!])) }
      accountOutput(candidate); rows.push(candidate)
    }
    fields = []; touched = false
  }
  for (let index = 0; index < text.length;) {
    const code = text.codePointAt(index)!
    if (code === 0 || (code >= 0xD800 && code <= 0xDFFF)) invalid()
    const character = String.fromCodePoint(code); index += character.length
    if (state === 'quoted') {
      if (character === '"') {
        if (text[index] === '"') { append('"'); index++ } else state = 'closed'
      } else if (character === '\r' || character === '\n') {
        if (character === '\r') { if (text[index] !== '\n') invalid(); index++; append('\r\n', 2) } else append('\n')
        line++
      } else append(character)
      continue
    }
    if (character === ',') { finishField(); touched = true; continue }
    if (character === '\r' || character === '\n') {
      if (character === '\r') { if (text[index] !== '\n') invalid(); index++ }
      finishRow(); line++; startLine = line; continue
    }
    if (character === '"') { if (state !== 'start') invalid(); state = 'quoted'; touched = true; continue }
    if (state === 'closed') invalid()
    append(character); state = 'plain'; touched = true
  }
  if (state === 'quoted') invalid()
  if (touched || fields.length) finishRow()
  if (!headers) throw new CsvError('value', 'CSV 缺少表头。')
  return { headers, rows }
}
