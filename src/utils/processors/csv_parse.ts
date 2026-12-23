import { mokelayError } from '../mokelay-error.js'
import { CsvError, parseCsv } from './csv-parser.js'
import { getSingleParam, processorConfigError, processorValidationError, type ProcessorExecutor } from './shared.js'

/**
 * @serverProcessorDoc
 * {"version":1,"functionName":"csv_parse","category":"transform","displayName":"有界 CSV 解析","description":"解析逗号分隔、双引号转义、LF/CRLF和可选UTF-8 BOM。保留字符串原值、空值和数据行号；拒绝重复或未知表头及不齐的列。只计算，不读取文件或写数据库。","inputs":[{"key":"value","type":"string","required":true}],"params":[{"key":"options","type":"object","required":true,"description":"显式maxRows(1–10000)、maxColumns(1–64)、maxFieldLength码点(1–65536)、maxBytes输入和输出各限(1–8388608)；可选allowedColumns白名单。预算必须为静态整数。"}],"outputs":[{"key":"value","type":"object","description":"{headers,rows:[{row:数据行序号,line:源文本起始行,values:列名到原始字符串}]}"}],"errors":[{"code":"PROCESSOR_INVALID_CONFIG","description":"预算或列配置无效。"},{"code":"PROCESSOR_VALIDATION_FAILED","description":"CSV格式或表头无效。"},{"code":"CSV_ROW_LIMIT_EXCEEDED","description":"数据行数超过预算。"},{"code":"RUNTIME_LIMIT_EXCEEDED","description":"字节、列或字段超过预算。"}],"config":[],"runtime":[{"key":"sideEffect","value":"none"}],"examples":[]}
 */
export const csvParseProcessor: ProcessorExecutor = ({ value, params, label }) => {
  const options = getSingleParam('csv_parse', params)
  try { return parseCsv(value, options) }
  catch (error) {
    if (!(error instanceof CsvError)) throw error
    if (error.kind === 'config') processorConfigError('csv_parse', error.message)
    if (error.kind === 'rows') throw mokelayError('CSV_ROW_LIMIT_EXCEEDED', error.message, 400)
    if (error.kind === 'limit') throw mokelayError('RUNTIME_LIMIT_EXCEEDED', error.message, 400)
    return processorValidationError('csv_parse', label, error.message)
  }
}
