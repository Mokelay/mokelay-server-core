import { validateRangeMergeOptions } from './processors/range-merge.js'
import { prepareTreeInspection, prepareTreePatch } from './processors/tree-inspection.js'
import {collectionArguments, collectionParamArguments, type BoundedCollectionProcessor} from './processors/collection-budget.js'
import { readFile } from 'node:fs/promises'
import { assertAssetApp } from './app-assets.js'
import { resolve, sep } from 'node:path'
import { sql, type SQL } from 'drizzle-orm'
import {
  defineEventHandler,
  getHeader,
  getMethod,
  getQuery,
  getRequestHeaders,
  getRouterParam,
  readBody,
  readMultipartFormData,
  setResponseHeader,
  setResponseStatus,
  type EventHandler,
  type H3Event,
} from 'h3'
import { blockDefinitions as builtInBlockDefinitions } from './blocks/index.js'
import { inheritMysqlMetadataCache } from './blocks/mysql-values.js'
import { identifierSql, isRecord, requireDatabaseType } from './blocks/shared.js'
import { controllerExecutors } from './controllers/index.js'
import {
  datasourceDatabaseType,
  executeDatasourceSql,
  executeDatasourceTransaction,
  initializeTransactionContext,
  normalizeDatasourceName,
} from './db.js'
import { mokelayError, toMokelayErrorResponse } from './mokelay-error.js'
import {
  assertApiJsonUuid,
  calculateTemplateSchema,
  parseApiJson,
  type ApiJsonSource,
  type ApiJson,
  type Block,
  type BlockDefinition,
  type BlockExecutionContext,
  type CalculateTemplate,
  type Controller,
  type DatasourceSqlExecutor,
  type DatasourceTransactionRunner,
  type EndpointApiJson,
  type FragmentApiJson,
  type FragmentInvocation,
  type MokelayDebugBlockStep,
  type MokelayDebugControllerStep,
  type MokelayDebugError,
  type MokelayDebugResponse,
  type MokelayDebugStep,
  type OrchestrationBlock,
  type MokelaySuccessResponse,
  type NextBlockUuid,
  type OrchestrationHandlerOptions,
  type ProcessableKey,
  type ProcessorConfig,
  type ResponseConfig,
  type RequestContext,
  type SqlExecutor,
  type StarterBlock,
  isFragmentApiJson,
} from './orchestration-schema.js'
import { processorExecutors } from './processors/index.js'
import { checkJsonContract } from './json-contract.js'
import { loadApiJsonFromR2 } from './r2-api-json.js'
import { redactDebugValue } from './debug.js'
import { assertExecutionActive, createExecutionContext, type ExecutionContext } from './execution-context.js'
import { assertBlockCapability, assertReadScopeCapability, assertWriteScopeCapability, blockEffect, compileRuntimeExecution, type CompiledExecution } from './orchestration-compiler.js'

export type {
  ApiJsonSource,
  OrchestrationCondition as Condition,
} from './orchestration-schema.js'

const templatePattern = /\{\{\s*([^}]+?)\s*\}\}/g
const wholeTemplatePattern = /^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/
const debugQueryParam = '__debug'

type MokelayEventContext = H3Event['context'] & {
  mokelayDebug?: MokelayDebugResponse
}

function mokelayEventContext(event: H3Event) {
  return event.context as MokelayEventContext
}

async function shouldIncludeDebug(event: H3Event, options: OrchestrationHandlerOptions) {
  const value = getQuery(event)[debugQueryParam]
  const requested = Array.isArray(value) ? value.includes('1') : value === '1'
  return requested && (await options.authorizeDebug?.(event)) === true
}

function setDebugResponse(event: H3Event, debug: MokelayDebugResponse) {
  mokelayEventContext(event).mokelayDebug = debug
}

function getDebugResponse(event: H3Event) {
  return mokelayEventContext(event).mokelayDebug
}

function includeDebug<T extends { debug?: MokelayDebugResponse }>(response: T, debug: MokelayDebugResponse | undefined): T {
  return debug ? { ...response, debug } : response
}

function createDebugResponse(): MokelayDebugResponse {
  return {
    uuid: 'starter',
    nextBlock: null,
  }
}

function toDebugError(error: unknown): MokelayDebugError {
  return redactDebugValue(toMokelayErrorResponse(error).error) as MokelayDebugError
}

function toDebugValue(value: unknown): unknown {
  return redactDebugValue(value)
}

function formatSqlTimestamp(date: Date) {
  return date.toISOString().replace('T', ' ').replace('Z', '+00:00')
}

type SystemApiAssetDirectory = '' | 'fragment'

function systemApiAssetPath(apiJsonUuid: string, directory: SystemApiAssetDirectory, assetApp: string) {
  return directory
    ? `${assetApp}/apis/${directory}/${apiJsonUuid}.json`
    : `${assetApp}/apis/${apiJsonUuid}.json`
}

async function loadApiJsonFromNitroAssets(
  apiJsonUuid: string,
  directory: SystemApiAssetDirectory = '',
  assetApp = 'mokelay',
) {
  let runtime: {
    useStorage?: (base: string) => {
      getItem: (key: string) => Promise<unknown>
    }
  }

  try {
    runtime = await import('nitropack/runtime') as unknown as typeof runtime
  } catch {
    return undefined
  }

  if (!runtime.useStorage) {
    return undefined
  }

  // Nitro reports a missing key as null/undefined. Do not swallow storage
  // failures here: falling through to R2/database after a system-asset outage
  // could execute a user API with the same UUID and cross ownership domains.
  const value = await runtime.useStorage('assets:server').getItem(
    systemApiAssetPath(apiJsonUuid, directory, assertAssetApp(assetApp)),
  )

  return value ?? undefined
}

async function loadApiJsonFromFileSystem(
  apiJsonUuid: string,
  directory: SystemApiAssetDirectory = '',
  assetApp = 'mokelay',
) {
  const apiJsonDir = resolve(process.cwd(), 'server/assets', assertAssetApp(assetApp), 'apis')
  const filePath = resolve(apiJsonDir, directory, `${apiJsonUuid}.json`)

  if (!filePath.startsWith(`${apiJsonDir}${sep}`)) {
    throw mokelayError('API_JSON_UUID_INVALID', 'API_JSON_UUID 无效。', 400)
  }

  try {
    return await readFile(filePath, 'utf8')
  } catch (error) {
    const code = typeof error === 'object' && error && 'code' in error ? error.code : undefined

    if (code === 'ENOENT') {
      return undefined
    }

    throw error
  }
}

function parseLoadedApiJson(apiJsonUuid: string, value: unknown) {
  if (typeof value !== 'string') {
    return value
  }

  try {
    return JSON.parse(value) as unknown
  } catch {
    throw mokelayError('API_JSON_INVALID_JSON', `API JSON ${apiJsonUuid} 不是合法 JSON。`, 400)
  }
}

async function defaultExecuteSql<T extends Record<string, unknown> = Record<string, unknown>>(query: SQL, datasource: string) {
  return await executeDatasourceSql<T>(query, datasource)
}

function hasMokelayDatabaseConfiguration() {
  return [
    'Mokelay_DATABASE_URL',
    'Mokelay_Type',
    'Mokelay_Host',
    'Mokelay_Port',
    'Mokelay_Schema',
    'Mokelay_User',
    'Mokelay_Password',
  ].some((key) => Object.prototype.hasOwnProperty.call(process.env, key))
}

type ApiJsonDatabaseLookup = {
  found: false
} | {
  found: true
  value: unknown
  fragment: boolean
  status: unknown
}

function databaseBoolean(value: unknown) {
  return value === true || value === 1 || value === '1'
}

async function loadApiJsonDatabaseRecord(
  apiJsonUuid: string,
  executeSql: DatasourceSqlExecutor,
): Promise<ApiJsonDatabaseLookup> {
  if (!hasMokelayDatabaseConfiguration()) {
    return { found: false }
  }

  try {
    const table = identifierSql('apis', 'table', 'BLOCK_INVALID_TABLE')
    const apiJsonField = identifierSql('api_json', 'fields', 'BLOCK_INVALID_FIELDS')
    const fragmentField = identifierSql('fragment', 'fields', 'BLOCK_INVALID_FIELDS')
    const uuidField = identifierSql('uuid', 'fields', 'BLOCK_INVALID_FIELDS')
    const statusField = identifierSql('status', 'fields', 'BLOCK_INVALID_FIELDS')
    const databaseType = datasourceDatabaseType('Mokelay')
    const result = await executeSql<{ api_json: unknown, fragment: unknown, status: unknown }>(
      sql`SELECT ${apiJsonField}, ${fragmentField}, ${statusField} FROM ${table} WHERE ${uuidField} = ${apiJsonUuid} LIMIT 1`,
      'Mokelay',
      databaseType,
    )
    const row = result.rows[0]

    return row
      ? {
          found: true,
          value: row.api_json,
          fragment: databaseBoolean(row.fragment),
          status: row.status,
        }
      : { found: false }
  } catch (error) {
    const data = typeof error === 'object' && error && 'data' in error ? error.data : undefined
    const code = isRecord(data) ? data.code : undefined

    if (code === 'BLOCK_DATASOURCE_URL_MISSING') {
      return { found: false }
    }

    throw error
  }
}

type FragmentDatabaseLookup = {
  found: boolean
  value?: unknown
}

async function loadPublishedFragmentFromDatabase(
  apiJsonUuid: string,
  executeSql: DatasourceSqlExecutor,
): Promise<FragmentDatabaseLookup> {
  const row = await loadApiJsonDatabaseRecord(apiJsonUuid, executeSql)

  if (!row.found) {
    return { found: false }
  }

  if (!row.fragment) {
    throw mokelayError('FRAGMENT_TARGET_INVALID', `${apiJsonUuid} 不是 Fragment。`, 400)
  }

  if (row.status !== 'published') {
    throw mokelayError('FRAGMENT_TARGET_INVALID', `Fragment ${apiJsonUuid} 尚未发布。`, 409)
  }

  return { found: true, value: row.value }
}

export type LoadedApiJson = {
  apiJson: unknown
  source: ApiJsonSource
}

/**
 * Loads a top-level HTTP API and reports the ownership domain used for all
 * Fragment references made by that API. Root server/Nitro assets are system
 * APIs; R2 and database records are user APIs.
 */
export async function loadApiJsonWithSource(
  apiJsonUuid: string,
  executeSql: DatasourceSqlExecutor = defaultExecuteSql,
  assetApp = 'mokelay',
): Promise<LoadedApiJson> {
  assertAssetApp(assetApp)
  assertApiJsonUuid(apiJsonUuid)

  const localFileValue = await loadApiJsonFromFileSystem(apiJsonUuid, '', assetApp)

  if (localFileValue !== undefined) {
    return {
      apiJson: parseLoadedApiJson(apiJsonUuid, localFileValue),
      source: 'system',
    }
  }

  const nitroAssetsValue = await loadApiJsonFromNitroAssets(apiJsonUuid, '', assetApp)

  if (nitroAssetsValue !== undefined) {
    return {
      apiJson: parseLoadedApiJson(apiJsonUuid, nitroAssetsValue),
      source: 'system',
    }
  }

  if (assetApp !== 'mokelay') {
    const fragment = await loadApiJsonFromFileSystem(apiJsonUuid, 'fragment', assetApp)
      ?? await loadApiJsonFromNitroAssets(apiJsonUuid, 'fragment', assetApp)
    if (fragment !== undefined) {
      throw mokelayError('FRAGMENT_DIRECT_EXECUTION_FORBIDDEN', `Fragment ${apiJsonUuid} 不能通过 HTTP 独立执行。`, 400)
    }
    throw mokelayError('API_JSON_NOT_FOUND', `应用 ${assetApp} 的 API ${apiJsonUuid} 不存在。`, 404)
  }

  const databaseConfigured = hasMokelayDatabaseConfiguration()
  const [r2Lookup, databaseLookup] = await Promise.allSettled([
    loadApiJsonFromR2(apiJsonUuid),
    loadApiJsonDatabaseRecord(apiJsonUuid, executeSql),
  ])
  const databaseRecord = databaseLookup.status === 'fulfilled' ? databaseLookup.value : undefined

  // A current Fragment record always wins over an old endpoint object in R2.
  // Without this preflight, deleting an endpoint and reusing its UUID for a
  // Fragment could leave the old HTTP endpoint executable indefinitely.
  if (databaseRecord?.found && databaseRecord.fragment) {
    throw mokelayError(
      'FRAGMENT_DIRECT_EXECUTION_FORBIDDEN',
      `Fragment ${apiJsonUuid} 不能通过 HTTP 独立执行。`,
      400,
    )
  }

  // If a configured database cannot answer the kind preflight, fail closed:
  // serving R2 here could execute an old endpoint after its UUID became a Fragment.
  if (databaseLookup.status === 'rejected') {
    throw databaseLookup.reason
  }

  // In a database-backed deployment, an R2 object without a current metadata
  // row is stale (for example after deletion) and must not resurrect the API.
  if (databaseConfigured && databaseRecord && !databaseRecord.found) {
    throw mokelayError('API_JSON_NOT_FOUND', 'API JSON 不存在。', 404)
  }

  if (databaseRecord?.found && databaseRecord.status !== 'published') {
    throw mokelayError('API_JSON_NOT_FOUND', 'API JSON 不存在。', 404)
  }

  const r2Value = r2Lookup.status === 'fulfilled' ? r2Lookup.value : undefined

  // A published database revision is authoritative. Never execute an older
  // object while its replacement upload is pending or failed.
  if (databaseRecord?.found && databaseRecord.status === 'published') {
    return { apiJson: parseLoadedApiJson(apiJsonUuid, databaseRecord.value), source: 'user' }
  }
  if (r2Value !== undefined) {
    return {
      apiJson: parseLoadedApiJson(apiJsonUuid, r2Value),
      source: 'user',
    }
  }

  throw mokelayError('API_JSON_NOT_FOUND', 'API JSON 不存在。', 404)
}

/**
 * Backward-compatible raw top-level API loader. Use loadApiJsonWithSource when
 * the caller will execute the API and therefore needs Fragment source routing.
 */
export async function loadApiJson(
  apiJsonUuid: string,
  executeSql: DatasourceSqlExecutor = defaultExecuteSql,
) {
  return (await loadApiJsonWithSource(apiJsonUuid, executeSql)).apiJson
}

/**
 * Loads a Fragment owned by a built-in API. System Fragments live only below
 * server/assets/{app}/apis/fragment (or the equivalent Nitro asset path).
 */
export async function loadSystemFragmentApiJson(apiJsonUuid: string, assetApp = 'mokelay') {
  assertApiJsonUuid(apiJsonUuid)

  const localFileValue = await loadApiJsonFromFileSystem(apiJsonUuid, 'fragment', assetApp)

  if (localFileValue !== undefined) {
    return parseLoadedApiJson(apiJsonUuid, localFileValue)
  }

  const nitroAssetsValue = await loadApiJsonFromNitroAssets(apiJsonUuid, 'fragment', assetApp)

  if (nitroAssetsValue !== undefined) {
    return parseLoadedApiJson(apiJsonUuid, nitroAssetsValue)
  }

  throw mokelayError('API_JSON_NOT_FOUND', `内置 Fragment ${apiJsonUuid} 不存在。`, 404)
}

/**
 * Loads a Fragment owned by a user API from the authoritative published
 * database record. System assets and R2 are deliberately excluded.
 */
export async function loadUserFragmentApiJson(
  apiJsonUuid: string,
  executeSql: DatasourceSqlExecutor = defaultExecuteSql,
) {
  assertApiJsonUuid(apiJsonUuid)

  const databaseLookup = await loadPublishedFragmentFromDatabase(apiJsonUuid, executeSql)

  if (databaseLookup.found) {
    return parseLoadedApiJson(apiJsonUuid, databaseLookup.value)
  }

  throw mokelayError('API_JSON_NOT_FOUND', `Fragment ${apiJsonUuid} 不存在。`, 404)
}

/** @deprecated Prefer loadUserFragmentApiJson for explicit source ownership. */
export async function loadFragmentApiJson(
  apiJsonUuid: string,
  executeSql: DatasourceSqlExecutor = defaultExecuteSql,
) {
  return await loadUserFragmentApiJson(apiJsonUuid, executeSql)
}

function declarationKey(declaration: ProcessableKey) {
  return typeof declaration === 'string' ? declaration : declaration.key
}

function declarationProcessors(declaration: ProcessableKey) {
  return typeof declaration === 'string' ? [] : declaration.processors ?? []
}

function processorName(config: ProcessorConfig) {
  return typeof config === 'string' ? config : config.processor
}

async function processorParams(config: ProcessorConfig, context?: BlockExecutionContext) {
  if (typeof config === 'string' || config.param === undefined) {
    return []
  }

  const param = context ? await resolveTemplates(config.param, context) : config.param

  return Array.isArray(param) ? param : [param]
}

async function applyProcessor(value: unknown, config: ProcessorConfig, label: string, context?: BlockExecutionContext) {
  const name = processorName(config)
  const executor = processorExecutors[name]

  if (!executor) {
    throw mokelayError('PROCESSOR_UNSUPPORTED', `不支持的 Processor：${name}`, 400)
  }

  const state = context && processorStates.get(context)
  if (state?.enforceLimits && ['hash_make','hash_check'].includes(name)) {
    assertExecutionActive(state.execution)
    if (++state.budget.passwordHashes > (state.options.limits?.maxPasswordHashes ?? 32)) throw mokelayError('RUNTIME_LIMIT_EXCEEDED','密码计算次数超过执行预算。',400)
  }
  let processorLimits = state?.options.limits
  if (['range_merge','tree_inspect','tree_reindex','tree_patch'].includes(name)) {
    try {
      const args = collectionParamArguments(typeof config === 'string' ? undefined : config.param)
      if (args.length > 1 || name !== 'range_merge' && args.length !== 1) throw new Error('需要单个静态配置。')
      if (name === 'range_merge') processorLimits = { ...processorLimits, maxItems: validateRangeMergeOptions(args[0], true, processorLimits?.maxItems).maxRanges }
      else if (name === 'tree_inspect' || name === 'tree_reindex') prepareTreeInspection(args[0], processorLimits?.maxItems)
      else prepareTreePatch(args[0], processorLimits?.maxItems)
    } catch(error) { throw mokelayError('PROCESSOR_INVALID_CONFIG', (error as Error).message, 400) }
  }
  if (['array_unique','array_map','array_sort','array_filter','array_flatten'].includes(name)) {
    try {
      // Determine the node cap before templates are resolved. A dynamic old
      // projection can never smuggle a larger maxItems through its result.
      const rawParam = typeof config === 'string' ? undefined : config.param
      const bounded = collectionArguments(name as BoundedCollectionProcessor, collectionParamArguments(rawParam), state?.options.limits?.maxItems, true)
      processorLimits = { ...processorLimits, maxItems: bounded.maxItems }
    } catch (error) { throw mokelayError('PROCESSOR_INVALID_CONFIG', (error as Error).message, 400) }
  }
  return await executor({
    execution: state?.execution,
    limits: processorLimits,
    schemaVersion: state?.compiled ? 2 : undefined,
    value,
    params: await processorParams(config, context),
    label,
    context,
  })
}

async function applyProcessors(value: unknown, processors: ProcessorConfig[], label: string, context?: BlockExecutionContext) {
  let current = value

  for (const processor of processors) {
    current = await applyProcessor(current, processor, label, context)
  }

  return current
}

function parseCalculateTemplate(value: unknown): CalculateTemplate | undefined {
  // Literal leaves and containers cannot be templates. Avoid constructing
  // failed Zod parses for them, but validate every candidate exactly as before.
  if (!isRecord(value) || typeof value.template !== 'string') return undefined
  const parsed = calculateTemplateSchema.safeParse(value)

  if (parsed.success) {
    return parsed.data
  }

  if (Object.prototype.hasOwnProperty.call(value, 'processors')) {
    throw mokelayError(
      'PROCESSOR_INVALID_CONFIG',
      `template processors 配置无效：${parsed.error.issues[0]?.message || '输入内容无效。'}`,
      400,
    )
  }

  return undefined
}

function stringifyTemplateValue(value: unknown) {
  if (value === undefined) {
    return ''
  }

  if (typeof value === 'string') {
    return value
  }

  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }

  return JSON.stringify(value)
}

function parsePathExpression(expression: string) {
  const tokens: string[] = []
  const matcher = /(?:^|\.)([A-Za-z_$][A-Za-z0-9_$]*)|\[['"]([^'"\]]+)['"]\]|\[(\d+)\]/g
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = matcher.exec(expression)) !== null) {
    if (match.index !== cursor) {
      throw mokelayError('TEMPLATE_PATH_INVALID', `模板路径无效：${expression}`, 400)
    }

    tokens.push(match[1] ?? match[2] ?? match[3] ?? '')
    cursor = match.index + match[0].length
  }

  if (tokens.length === 0 || cursor !== expression.length) {
    throw mokelayError('TEMPLATE_PATH_INVALID', `模板路径无效：${expression}`, 400)
  }

  return tokens
}

function getByPath(source: unknown, expression: string, allowMissingLeaf = false) {
  const tokens = parsePathExpression(expression.trim())
  let current = source

  for (const [index, token] of tokens.entries()) {
    if (token === '__proto__' || token === 'prototype' || token === 'constructor') {
      throw mokelayError('TEMPLATE_PATH_INVALID', '模板不能访问原型属性。', 400)
    }
    if (current === null || current === undefined) {
      throw mokelayError('TEMPLATE_VARIABLE_NOT_FOUND', `模板变量不存在：${expression}`, 400)
    }

    if (Array.isArray(current)) {
      if (token === 'length') {
        current = current.length
        continue
      }
      const index = Number(token)

      if (!Number.isSafeInteger(index)) {
        throw mokelayError('TEMPLATE_ARRAY_INDEX_INVALID', `模板数组索引无效：${expression}`, 400)
      }

      current = current[index]
      continue
    }

    if (!isRecord(current) || !Object.prototype.hasOwnProperty.call(current, token)) {
      if (allowMissingLeaf && isRecord(current) && index === tokens.length - 1) return undefined
      throw mokelayError('TEMPLATE_VARIABLE_NOT_FOUND', `模板变量不存在：${expression}`, 400)
    }

    current = current[token]
  }

  return current
}

function renderTemplate(template: string, context: BlockExecutionContext, allowMissingLeaf = false) {
  const wholeTemplate = wholeTemplatePattern.exec(template)

  if (wholeTemplate?.[1]) {
    return getByPath(context, wholeTemplate[1], allowMissingLeaf)
  }

  return template.replace(templatePattern, (_, expression: string) => stringifyTemplateValue(getByPath(context, expression)))
}

async function resolveTemplates(value: unknown, context: BlockExecutionContext): Promise<unknown> {
  const template = parseCalculateTemplate(value)

  if (template) {
    // Only an explicit leading default can consume a missing leaf. Invalid paths,
    // missing parents and prototype access remain errors.
    const first = template.processors?.[0]
    const rendered = renderTemplate(template.template, context, typeof first === 'object' && first.processor === 'default_value')
    return await applyProcessors(rendered, template.processors ?? [], 'template', context)
  }

  if (Array.isArray(value)) {
    return await Promise.all(value.map((item) => resolveTemplates(item, context)))
  }

  if (isRecord(value)) {
    const entries = await Promise.all(Object.entries(value).map(async ([key, item]) => {
      return [key, await resolveTemplates(item, context)] as const
    }))

    return Object.fromEntries(entries)
  }

  return value
}

function normalizeHeaderValue(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0] ?? ''
  }

  return value ?? ''
}

function normalizeBody(body: unknown) {
  return isRecord(body) ? body : {}
}

function isMultipartRequest(event: H3Event) {
  return (getHeader(event, 'content-type') || '').toLowerCase().startsWith('multipart/form-data')
}

async function readDeclaredMultipartBody(event: H3Event, declarations: ProcessableKey[]) {
  const declaredKeys = new Set(declarations.map((declaration) => declarationKey(declaration)))
  const body: Record<string, unknown> = {}

  try {
    const formData = await readMultipartFormData(event)

    for (const item of formData ?? []) {
      if (!item.name || !declaredKeys.has(item.name) || Object.prototype.hasOwnProperty.call(body, item.name)) {
        continue
      }

      if (item.filename) {
        body[item.name] = {
          data: item.data,
          mimeType: item.type || '',
          fileName: item.filename,
          size: item.data.byteLength,
        }
        continue
      }

      body[item.name] = item.data.toString('utf8')
    }
  } catch (error) {
    throw mokelayError('REQUEST_INVALID_BODY', '请求 multipart/form-data body 无效。', 400, error)
  }

  return body
}

function requireDeclaredValue(source: Record<string, unknown>, name: string, sourceName: string) {
  if (!(name in source) || source[name] === undefined || source[name] === null || source[name] === '') {
    throw mokelayError('REQUEST_PARAMETER_MISSING', `缺少 ${sourceName} 参数：${name}`, 400)
  }

  return source[name]
}

async function readRequestContext(event: H3Event, apiJson: EndpointApiJson, state?: ExecutionState): Promise<RequestContext> {
  const processorContext: BlockExecutionContext = { params: {}, blocks: {}, now: formatSqlTimestamp(new Date()), publicConfig: state?.options.publicConfig, identity: state?.execution.principal }
  if (state) processorStates.set(processorContext, state)
  const shouldReadBody = getMethod(event) !== 'GET'
  const headers = getRequestHeaders(event)
  const headerContext: Record<string, unknown> = {}
  const rawQuery = getQuery(event)
  const queryContext: Record<string, unknown> = {}
  let bodyContext: Record<string, unknown> = {}

  if (shouldReadBody && (apiJson.request.body.length > 0 || apiJson.inputSchema)) {
    if (isMultipartRequest(event)) {
      bodyContext = await readDeclaredMultipartBody(event, apiJson.request.body)
    } else {
      try {
        bodyContext = normalizeBody(await readBody(event))
      } catch (error) {
        throw mokelayError('REQUEST_INVALID_BODY', '请求 body 不是合法 JSON。', 400, error)
      }
    }
  }

  for (const declaration of apiJson.request.header) {
    const name = declarationKey(declaration)
    const value = normalizeHeaderValue(headers[name.toLowerCase()])

    headerContext[name] = typeof declaration === 'string'
      ? requireDeclaredValue({ [name]: value }, name, 'header')
      : await applyProcessors(value, declarationProcessors(declaration), `request.header.${name}`, processorContext)
  }

  for (const declaration of apiJson.request.query) {
    const name = declarationKey(declaration)
    const value = rawQuery[name]
    const normalizedValue = Array.isArray(value) && apiJson.schemaVersion !== 2 ? value[0] : value

    queryContext[name] = typeof declaration === 'string'
      ? requireDeclaredValue({ [name]: normalizedValue }, name, 'query')
      : await applyProcessors(normalizedValue, declarationProcessors(declaration), `request.query.${name}`, processorContext)
  }

  if (shouldReadBody) {
    for (const declaration of apiJson.request.body) {
      const name = declarationKey(declaration)

      bodyContext[name] = typeof declaration === 'string'
        ? requireDeclaredValue(bodyContext, name, 'body')
        : await applyProcessors(bodyContext[name], declarationProcessors(declaration), `request.body.${name}`, processorContext)
    }
  }

  // v2 missing fields remain absent JSON members; explicit null/false/0 and
  // processor defaults remain values. Legacy declaration shape is unchanged.
  if (apiJson.schemaVersion === 2) {
    for (const record of [headerContext, queryContext, bodyContext]) {
      for (const key of Object.keys(record)) if (record[key] === undefined) delete record[key]
    }
  }
  if (apiJson.inputSchema) checkJsonContract({ header: headerContext, query: { ...rawQuery, ...queryContext }, body: bodyContext }, apiJson.inputSchema, 'request')
  return {
    header: headerContext as Record<string, string>,
    query: queryContext,
    body: bodyContext,
  }
}

function requireFragmentParam(params: Record<string, unknown>, name: string) {
  if (!(name in params) || params[name] === undefined || params[name] === null || params[name] === '') {
    throw mokelayError('FRAGMENT_PARAMETER_MISSING', `缺少 Fragment 参数：${name}`, 400)
  }

  return params[name]
}

async function processFragmentParams(
  fragment: FragmentApiJson,
  rawParams: Record<string, unknown>,
  now: string,
  publicConfig?: Readonly<Record<string, unknown>>,
  execution?: ExecutionContext,
  state?: ExecutionState,
) {
  const declaredNames = new Set(fragment.params.map((declaration) => declarationKey(declaration)))

  for (const name of Object.keys(rawParams)) {
    if (!declaredNames.has(name)) {
      throw mokelayError('FRAGMENT_PARAMETER_UNDECLARED', `Fragment 未声明参数：${name}`, 400)
    }
  }

  const context: BlockExecutionContext = {
    params: { ...rawParams },
    publicConfig,
    identity: execution?.principal,
    subject: execution?.databaseScope?.subject,
    now,
    blocks: {},
  }

  if (state) processorStates.set(context, state)
  for (const declaration of fragment.params) {
    const name = declarationKey(declaration)
    const value = typeof declaration === 'string'
      ? requireFragmentParam(rawParams, name)
      : await applyProcessors(
          rawParams[name],
          declarationProcessors(declaration),
          `params.${name}`,
          context,
        )

    if (fragment.schemaVersion === 2 && value === undefined) delete context.params[name]
    else context.params[name] = value
  }

  return context.params
}

function resolveBlockDefinitions(customDefinitions: OrchestrationHandlerOptions['blockDefinitions']) {
  if (!customDefinitions) {
    return builtInBlockDefinitions
  }

  for (const functionName of Object.keys(customDefinitions)) {
    if (Object.prototype.hasOwnProperty.call(builtInBlockDefinitions, functionName)) {
      throw new Error(`Custom Block definition cannot override built-in Block: ${functionName}`)
    }
  }

  return {
    ...builtInBlockDefinitions,
    ...customDefinitions,
  }
}

function validateDeclaredOutputs(block: Block, definition: BlockDefinition) {
  if (!block.outputs?.length) {
    return
  }

  for (const outputName of block.outputs) {
    const key = declarationKey(outputName)

    if (!definition.allowedOutputs.includes(key)) {
      throw mokelayError('BLOCK_UNSUPPORTED_OUTPUT', `Block ${block.functionName} 不支持输出：${key}`, 400)
    }
  }
}

type InternalFragmentInvoker = (
  input: FragmentInvocation,
  debugStep?: MokelayDebugBlockStep,
  transaction?: FragmentTransaction,
) => Promise<Record<string, unknown>>

type FragmentTransaction = { datasource: string, query: SqlExecutor, savepoints: { count: number } }
type ExecutionState = { execution: ExecutionContext, options: OrchestrationHandlerOptions, compiled?: CompiledExecution, budget: { steps: number, passwordHashes: number }, enforceLimits: boolean, readScopeGrant?: import('./execution-context.js').ReadScopeGrant, writeScopeGrant?: import('./execution-context.js').WriteScopeGrant }
const processorStates = new WeakMap<BlockExecutionContext, ExecutionState>()
const recoveredSavepointErrors = new WeakSet<object>()

async function prepareExecution(api: ApiJson, options: OrchestrationHandlerOptions, definitions: Readonly<Record<string, BlockDefinition>>, source: ApiJsonExecutionSource): Promise<ExecutionState> {
  for (const value of Object.values(options.limits ?? {})) {
    if (!Number.isSafeInteger(value) || value! <= 0) throw mokelayError('RUNTIME_CONTEXT_INVALID', '执行预算必须为正安全整数。', 400)
  }
  if (options.context?.databaseScope?.subject) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '对象范围只能由受控 Fragment 调用建立。', 403)
  const execution = createExecutionContext(options.context ?? { entrypoint: 'http', deadline: Date.now() + (options.limits?.timeoutMs ?? 30_000) })
  const compiled = api.schemaVersion === 2
    ? await compileRuntimeExecution(api, source === 'custom' && options.loadApiJson
        ? options.loadApiJson : uuid => loadReferencedApiJson(uuid, options, source),
        definitions, new Set(Object.keys(processorExecutors)), options, execution)
    : undefined
  return { execution, options, compiled, budget: { steps: 0, passwordHashes: 0 }, enforceLimits: api.schemaVersion === 2 || Boolean(options.context || options.createExecutionContext || options.limits) }
}

async function executeBlock(
  block: Block,
  context: BlockExecutionContext,
  executeSql: DatasourceSqlExecutor,
  executeTransaction: DatasourceTransactionRunner,
  event: H3Event | undefined,
  definitions: Readonly<Record<string, BlockDefinition>>,
  invokeFragment: InternalFragmentInvoker,
  debugStep?: MokelayDebugBlockStep,
  transaction?: FragmentTransaction,
  state?: ExecutionState,
  api?: ApiJson,
) {
  const definition = Object.prototype.hasOwnProperty.call(definitions, block.functionName)
    ? definitions[block.functionName]
    : undefined

  if (!definition) {
    throw mokelayError('BLOCK_UNSUPPORTED_FUNCTION', `不支持的 Block functionName：${block.functionName}`, 400)
  }

  validateDeclaredOutputs(block, definition)

  const inputs = await resolveTemplates(block.inputs, context) as Record<string, unknown>
  if (state && api) assertBlockCapability(api, block.functionName, definition, inputs, state.options, state.execution)
  if (state?.readScopeGrant) assertReadScopeCapability(block.functionName, definition, inputs, state.readScopeGrant)
  if (state?.writeScopeGrant) assertWriteScopeCapability(block.functionName, definition, inputs, state.writeScopeGrant)
  if (definition.inputSchema) {
    const result = definition.inputSchema.safeParse(inputs)
    if (!result.success) throw mokelayError('API_JSON_INVALID_SCHEMA', `Block ${block.uuid} 输入不符合契约。`, 400, undefined, result.error.flatten())
  }
  if (api?.schemaVersion === 2 && transaction && ['external', 'http'].includes(blockEffect(block.functionName, definition, block.inputs))) {
    throw mokelayError('TRANSACTION_SIDE_EFFECT_FORBIDDEN', `事务中禁止执行 ${block.functionName} 的外部副作用。`, 400)
  }

  if (debugStep) {
    debugStep.inputs = redactDebugValue(inputs, definition.sensitiveInputs) as Record<string, unknown>
  }

  context.blocks[block.uuid] = {
    inputs,
    outputs: {},
  }

  const datasource = definition.requiresDatasource
    ? normalizeDatasourceName(inputs.datasource)
    : undefined
  if (transaction && datasource && datasource !== transaction.datasource) {
    throw mokelayError('BLOCK_INVALID_DATASOURCE', `事务内的 Block 必须使用数据源 ${transaction.datasource}。`, 400)
  }
  const databaseType = datasource ? datasourceDatabaseType(datasource) : undefined
  const executeBlockSql: SqlExecutor = async <T extends Record<string, unknown>>(query: SQL) => {
    if (!datasource) {
      throw mokelayError('BLOCK_SQL_UNSUPPORTED', `Block ${block.functionName} 不支持 SQL 执行。`, 500)
    }

    if (state?.enforceLimits) assertExecutionActive(state.execution)
    const result = await (transaction ? transaction.query<T>(query) : executeSql<T>(query, datasource, requireDatabaseType(databaseType)))
    if (state?.enforceLimits) assertExecutionActive(state.execution)
    return result
  }
  if (transaction && databaseType === 'mysql') inheritMysqlMetadataCache(executeBlockSql, transaction.query)

  const withTransaction: import('./db.js').TransactionRunner | undefined = datasource && !transaction
    ? async <T>(callback: (executeSql: SqlExecutor) => Promise<T>, transactionOptions?: import('./db.js').TransactionOptions) => (
        await executeTransaction(datasource, callback, transactionOptions)
      )
    : undefined

  const outputs = await definition.executor({
    event,
    execution: state?.execution,
    moduleErrors: api?.schemaVersion === 2 ? state?.options.resolveCapabilities?.(api.module!, state.execution).errors : undefined,
    resolveCredential: state?.options.resolveCredential && api?.module
      ? (reference, operation) => state.options.resolveCredential!(reference, operation, api.module!, state.execution,
        Object.freeze({ apiUuid: api.uuid, blockUuid: block.uuid }))
      : undefined,
    resolveFederationProfile: state?.options.resolveFederationProfile && api?.module
      ? profile => state.options.resolveFederationProfile!(profile, api.module!, state.execution)
      : undefined,
    resolveDnsTarget: state?.options.resolveDnsTarget && api?.module
      ? (reference, name) => state.options.resolveDnsTarget!(reference, name, api.module!, state.execution)
      : undefined,
    resolveHttpTarget: state?.options.resolveHttpTarget && api?.module
      ? reference => state.options.resolveHttpTarget!(reference, api.module!, state.execution)
      : undefined,
    resolveByteSource: state?.options.resolveByteSource && api?.module
      ? reference => state.options.resolveByteSource!(reference, api.module!, state.execution)
      : undefined,
    resolveObjectWriter: state?.options.resolveObjectWriter && api?.module
      ? (reference, objectKey) => state.options.resolveObjectWriter!(reference, objectKey, api.module!, state.execution)
      : undefined,
    resolveObjectMetadata: state?.options.resolveObjectMetadata && api?.module
      ? (reference, objectKey, versionKey) => state.options.resolveObjectMetadata!(reference, objectKey, versionKey, api.module!, state.execution)
      : undefined,
    resolveObjectRemover: state?.options.resolveObjectRemover && api?.module
      ? (reference, objectKey, versionKey) => state.options.resolveObjectRemover!(reference, objectKey, versionKey, api.module!, state.execution)
      : undefined,
    resolveObjectReader: state?.options.resolveObjectReader && api?.module
      ? (reference, objectKey, versionKey) => state.options.resolveObjectReader!(reference, objectKey, versionKey, api.module!, state.execution)
      : undefined,
    block,
    inputs,
    executeSql: executeBlockSql,
    inTransaction: Boolean(transaction),
    databaseType,
    withTransaction,
    processValue: async (value, processors, label) => (
      await applyProcessors(value, processors, label, context)
    ),
    invokeFragment: block.functionName === 'executeFragment'
      ? async (input) => await invokeFragment(input, debugStep, transaction)
      : async () => {
          throw mokelayError(
            'FRAGMENT_TARGET_INVALID',
            'Fragment 只能通过 executeFragment Block 调用。',
            400,
          )
        },
  })
  if (definition.outputSchema && !definition.outputSchema.safeParse(outputs).success) {
    throw mokelayError('BLOCK_OUTPUT_MISSING', `Block ${block.uuid} 输出不符合契约。`, 500)
  }
  context.blocks[block.uuid].outputs = outputs

  if (block.outputs) {
    for (const outputDeclaration of block.outputs) {
      const outputName = declarationKey(outputDeclaration)

      if (!(outputName in outputs)) {
        throw mokelayError('BLOCK_OUTPUT_MISSING', `Block ${block.uuid} 未产生声明的输出：${outputName}`, 400)
      }

      outputs[outputName] = await applyProcessors(
        outputs[outputName],
        declarationProcessors(outputDeclaration),
        `blocks['${block.uuid}'].outputs.${outputName}`,
        context,
      )
    }
  }

  context.blocks[block.uuid].outputs = outputs
  if (debugStep) {
    debugStep.outputs = redactDebugValue(outputs, definition.sensitiveOutputs) as Record<string, unknown>
  }

  return outputs
}

function isController(block: OrchestrationBlock): block is Controller {
  return 'type' in block && block.type === 'controller'
}

function isStarterBlock(block: OrchestrationBlock): block is StarterBlock {
  return block.uuid === 'starter'
}

async function executeController(
  controller: Controller,
  context: BlockExecutionContext,
  debugStep?: MokelayDebugControllerStep,
  strict = false,
) {
  const executor = controllerExecutors[controller.functionName]

  if (!executor) {
    throw mokelayError('CONTROLLER_UNSUPPORTED_FUNCTION', `不支持的 Controller functionName：${controller.functionName}`, 400)
  }

  const inputs = await resolveTemplates(controller.inputs, context) as Record<string, unknown>
  if (strict && controller.functionName === 'if_controller' && typeof inputs.value !== 'boolean') {
    throw mokelayError('CONTROLLER_INVALID_INPUTS', 'DSL v2 的 if_controller 必须使用布尔值。', 400)
  }
  if (debugStep) {
    debugStep.inputs = toDebugValue(inputs) as Record<string, unknown>
  }

  const selectedNode = executor({ controller, inputs })

  if (debugStep) {
    debugStep.node = {
      uuid: selectedNode.uuid,
      nextBlock: null,
    }
  }

  return selectedNode
}

function buildBlockMap(blocks: OrchestrationBlock[]) {
  let starterNextBlock: NextBlockUuid = null
  const blockMap = new Map<string, Block | Controller>()

  for (const block of blocks) {
    if (isStarterBlock(block)) {
      starterNextBlock = block.nextBlock
      continue
    }

    blockMap.set(block.uuid, block)
  }

  return { starterNextBlock, blockMap }
}

function hasResponseConfig(apiJson: ApiJson) {
  return Object.prototype.hasOwnProperty.call(apiJson, 'response')
}

function responseForTerminal(apiJson: ApiJson, terminalUuid: string): ResponseConfig {
  if (apiJson.responses && Object.prototype.hasOwnProperty.call(apiJson.responses, terminalUuid)) {
    return apiJson.responses[terminalUuid] ?? null
  }

  if (hasResponseConfig(apiJson)) {
    return apiJson.response ?? null
  }

  if (apiJson.responses) {
    throw mokelayError('API_JSON_INVALID_RESPONSE', `responses 缺少终点 ${terminalUuid} 的响应配置。`, 400)
  }

  return null
}

type AppendDebugStep = (step: MokelayDebugStep) => void

async function executeForEach(
  controller: Controller,
  context: BlockExecutionContext,
  invokeFragment: InternalFragmentInvoker,
  transaction?: FragmentTransaction,
  state?: ExecutionState,
) {
  if (!state?.compiled) throw mokelayError('CONTROLLER_INVALID_INPUTS', 'for_each_controller 需要 DSL v2。', 400)
  const items = await resolveTemplates(controller.inputs.items, context)
  const maxItems = controller.inputs.maxItems ?? state.options.limits?.maxItems ?? 100
  if (!Number.isSafeInteger(maxItems) || Number(maxItems) < 1 || Number(maxItems) > (state.options.limits?.maxItems ?? 100)) {
    throw mokelayError('CONTROLLER_INVALID_INPUTS', 'maxItems 超过宿主集合预算。', 400)
  }
  if (!Array.isArray(items) || items.length > Number(maxItems)) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', '集合必须为数组且不能超过最大数量。', 400)
  const results: Record<string, unknown>[] = []
  context.blocks[controller.uuid] = { inputs: { items }, outputs: { results } }
  for (const [index, item] of items.entries()) {
    assertExecutionActive(state.execution)
    if (++state.budget.steps > (state.options.limits?.maxSteps ?? 10_000)) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', '集合迭代超过执行预算。', 400)
    // Parameter bindings belong to the caller and may read its earlier outputs.
    // executeFragmentInvocation creates a fresh blocks scope for every child.
    const iterationContext: BlockExecutionContext = { ...context, iteration: { item, index } }
    if (state) processorStates.set(iterationContext, state)
    const params = await resolveTemplates(controller.inputs.params ?? {}, iterationContext)
    if (!isRecord(params)) throw mokelayError('CONTROLLER_INVALID_INPUTS', 'params 必须是对象。', 400)
    try {
      results.push(await invokeFragment({ fragmentUuid: String(controller.inputs.fragmentUuid), params }, undefined, transaction))
    } catch (error) {
      const recovered = typeof error === 'object' && error !== null && recoveredSavepointErrors.delete(error)
      const failedNode = controller.nodes.find(node => node.value === 'error')
      if ((!transaction || recovered) && failedNode) {
        context.error = toMokelayErrorResponse(error).error
        return failedNode
      }
      throw error
    }
  }
  return controllerExecutors.for_each_controller({ controller, inputs: { items } })
}

async function executeBlockGraph(
  blocks: OrchestrationBlock[],
  context: BlockExecutionContext,
  executeSql: DatasourceSqlExecutor,
  executeTransaction: DatasourceTransactionRunner,
  event: H3Event | undefined,
  definitions: Readonly<Record<string, BlockDefinition>>,
  invokeFragment: InternalFragmentInvoker,
  debug?: MokelayDebugResponse,
  transaction?: FragmentTransaction,
  state?: ExecutionState,
  api?: ApiJson,
) {
  const { starterNextBlock, blockMap } = buildBlockMap(blocks)
  const visited = new Set<string>()
  let nextBlockUuid = starterNextBlock
  let terminalUuid = 'starter'
  let appendDebugStep: AppendDebugStep | undefined = debug
    ? (step) => {
        debug.nextBlock = step
      }
    : undefined

  while (nextBlockUuid !== null) {
    if (state?.enforceLimits) {
      assertExecutionActive(state.execution)
      if (++state.budget.steps > (state.options.limits?.maxSteps ?? 10_000)) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', '执行节点数超过限制。', 400)
    }
    if (visited.has(nextBlockUuid)) {
      throw mokelayError('API_JSON_INVALID_FLOW', `API JSON 流程存在循环：${nextBlockUuid}`, 400)
    }

    visited.add(nextBlockUuid)

    const block = blockMap.get(nextBlockUuid)

    if (!block) {
      throw mokelayError('API_JSON_INVALID_FLOW', `API JSON 流程指向不存在的 block：${nextBlockUuid}`, 400)
    }

    if (isController(block)) {
      const debugStep: MokelayDebugControllerStep | undefined = debug
        ? {
            uuid: block.uuid,
            type: 'controller',
            inputs: {},
          }
        : undefined

      if (debugStep) {
        appendDebugStep?.(debugStep)
      }

      try {
        const selectedNode = block.functionName === 'for_each_controller'
          ? await executeForEach(block, context, invokeFragment, transaction, state)
          : await executeController(block, context, debugStep, api?.schemaVersion === 2)
        if (debugStep && !debugStep.node) debugStep.node = { uuid: selectedNode.uuid, nextBlock: null }
        terminalUuid = selectedNode.uuid
        nextBlockUuid = selectedNode.nextBlock
        appendDebugStep = debugStep?.node
          ? (step) => {
              debugStep.node!.nextBlock = step
            }
          : undefined
      } catch (error) {
        if (debugStep) {
          debugStep.error = toDebugError(error)
          if (debugStep.node) {
            debugStep.node.nextBlock = null
          }
        }

        throw error
      }

      continue
    }

    const debugStep: MokelayDebugBlockStep | undefined = debug
      ? {
          uuid: block.uuid,
          type: 'block',
          inputs: {},
          outputs: {},
          nextBlock: null,
        }
      : undefined

    if (debugStep) {
      appendDebugStep?.(debugStep)
    }

    try {
      await executeBlock(
        block,
        context,
        executeSql,
        executeTransaction,
        event,
        definitions,
        invokeFragment,
        debugStep,
        transaction,
        state,
        api,
      )
      terminalUuid = block.uuid
      nextBlockUuid = block.nextBlock
      appendDebugStep = debugStep
        ? (step) => {
            debugStep.nextBlock = step
          }
        : undefined
    } catch (error) {
      if (debugStep) {
        debugStep.error = toDebugError(error)
        debugStep.nextBlock = null
      }

      const recovered = typeof error === 'object' && error !== null && recoveredSavepointErrors.delete(error)
      if ((!transaction || recovered) && block.errorNextBlock !== undefined) {
        context.error = toMokelayErrorResponse(error).error
        terminalUuid = block.uuid
        nextBlockUuid = block.errorNextBlock ?? null
        appendDebugStep = debugStep
          ? (step) => {
              debugStep.nextBlock = step
            }
          : undefined
        continue
      }

      throw error
    }
  }

  return terminalUuid
}

type ApiJsonExecutionSource = ApiJsonSource | 'custom'

async function loadReferencedApiJson(
  apiJsonUuid: string,
  options: OrchestrationHandlerOptions,
  source: ApiJsonExecutionSource,
) {
  if (source === 'custom') {
    if (!options.loadApiJson) {
      throw mokelayError('FRAGMENT_TARGET_INVALID', '自定义 API loader 不可用。', 500)
    }

    return await options.loadApiJson(apiJsonUuid)
  }

  return source === 'system'
    ? await loadSystemFragmentApiJson(apiJsonUuid, options.assetApp)
    : await loadUserFragmentApiJson(apiJsonUuid, options.executeSql)
}

async function executeFragmentInvocation(
  invocation: FragmentInvocation,
  event: H3Event | undefined,
  options: OrchestrationHandlerOptions,
  definitions: Readonly<Record<string, BlockDefinition>>,
  executeSql: DatasourceSqlExecutor,
  executeTransaction: DatasourceTransactionRunner,
  now: string,
  source: ApiJsonExecutionSource,
  parentDebugStep?: MokelayDebugBlockStep,
  parentTransaction?: FragmentTransaction,
  state?: ExecutionState,
  stack: string[] = [],
) {
  const fragmentUuid = assertApiJsonUuid(invocation.fragmentUuid)
  if (stack.includes(fragmentUuid)) throw mokelayError('FRAGMENT_CYCLE', 'Fragment 调用存在循环。', 400)
  if (stack.length >= (options.limits?.maxDepth ?? 16)) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', 'Fragment 调用超过深度限制。', 400)
  const debug = parentDebugStep ? createDebugResponse() : undefined

  if (parentDebugStep && debug) {
    parentDebugStep.fragment = debug
  }

  const fragment = state?.compiled?.apis.get(fragmentUuid)
    ?? parseApiJson(fragmentUuid, await loadReferencedApiJson(fragmentUuid, options, source))

  if (!isFragmentApiJson(fragment)) {
    throw mokelayError('FRAGMENT_TARGET_INVALID', `${fragmentUuid} 不是 Fragment。`, 400)
  }

  // Reject before routing/scope work, parameter processors or child nodes.
  // This mode requires a root DSL transaction; it never suspends a parent or
  // starts an implicit requires-new transaction inside it.
  if (fragment.transaction?.mode === 'root' && parentTransaction) {
    throw mokelayError('TRANSACTION_PARENT_FORBIDDEN', '独立事务 Fragment 不能加入已有父事务。', 400)
  }

  if (invocation.readScope || invocation.writeScope) {
    const scope = invocation.readScope ?? invocation.writeScope!
    const caller = stack.length ? state?.compiled?.apis.get(stack[stack.length - 1]!) : undefined
    const policy = caller && state && options.resolveCapabilities?.(caller.module!, state.execution)
    const grant = invocation.readScope ? policy?.readScopes?.[scope.fragmentUuid] : policy?.writeScopes?.[scope.fragmentUuid]
    if (!state?.execution.principal?.memberId || !state.compiled || !parentTransaction || !stack.length || !grant?.fragments.includes(fragmentUuid)
        || invocation.routing || (invocation.readScope && invocation.writeScope) || state.readScopeGrant || state.writeScopeGrant
        || state.execution.databaseScope?.subject || fragment.schemaVersion !== 2 || state.execution.entrypoint === 'worker'
        || (state.execution.databaseScope?.authFlow && state.execution.databaseScope.authFlow !== 'pre_auth')) {
      throw mokelayError('RUNTIME_CAPABILITY_DENIED', '对象范围未获宿主授权或缺少可信调用者与共享事务。', 403)
    }
    const subject = await executeFragmentInvocation(scope, event, options, definitions, executeSql, executeTransaction,
      now, source, undefined, parentTransaction, state, [...stack, fragmentUuid])
    const tenantPartition = !!invocation.writeScope && (grant as import('./execution-context.js').WriteScopeGrant).partition === 'tenant'
    if (typeof subject.tenantId !== 'string' || !/^[1-9]\d*$/.test(subject.tenantId)
        || (tenantPartition
          ? Object.keys(subject).join(',') !== 'tenantId' || subject.tenantId !== state.execution.principal.tenantId
          : Object.keys(subject).sort().join(',') !== 'memberId,tenantId' || typeof subject.memberId !== 'string' || !/^[1-9]\d*$/.test(subject.memberId))) {
      throw mokelayError('RUNTIME_CONTEXT_INVALID', '对象范围证明必须精确匹配宿主授权的成员身份或调用者租户分区。', 403)
    }
    const execution = createExecutionContext({ ...state.execution, databaseScope: { ...state.execution.databaseScope, authFlow: undefined,
      subject: tenantPartition ? { tenantId: subject.tenantId, partition: 'tenant' } : { tenantId: subject.tenantId, memberId: subject.memberId as string } } })
    let failed = false
    try {
      await initializeTransactionContext(parentTransaction.query, { context: execution, rls: true }, parentTransaction.datasource)
      return await executeFragmentInvocation({ fragmentUuid, params: invocation.params }, event, options, definitions, executeSql, executeTransaction,
        now, source, parentDebugStep, parentTransaction, { ...state, execution,
          readScopeGrant: invocation.readScope ? grant : undefined,
          writeScopeGrant: invocation.writeScope ? grant as import('./execution-context.js').WriteScopeGrant : undefined }, stack)
    } catch (error) { failed = true; throw error }
    finally {
      try { await initializeTransactionContext(parentTransaction.query, { context: state.execution, rls: true }, parentTransaction.datasource) }
      catch (error) { if (!failed) throw error }
    }
  }

  if (invocation.routing) {
    const caller = stack.length ? state?.compiled?.apis.get(stack[stack.length - 1]!) : fragment
    const policy = caller && state && options.resolveCapabilities?.(caller.module!, state.execution)
    if (fragment.schemaVersion !== 2 || !state || !stack.length || !state.compiled?.apis.has(invocation.routing.fragmentUuid)
        || (state.execution.databaseScope?.authFlow !== 'pre_auth' && state.execution.databaseScope?.staff !== 'workforce' && !(state.execution.databaseScope?.service === 'mtls' && state.execution.service?.authentication === 'mtls'))
        || !policy?.routingFragments?.includes(invocation.routing.fragmentUuid)) {
      throw mokelayError('RUNTIME_CAPABILITY_DENIED', '租户路由未获宿主授权或缺少可信启动身份。', 403)
    }
    const route = await executeFragmentInvocation(invocation.routing, event, options, definitions, executeSql, executeTransaction,
      now, source, undefined, parentTransaction, state, [...stack, fragmentUuid])
    const tenantId = route.tenantId
    if (Object.keys(route).length !== 1 || (tenantId !== null && (typeof tenantId !== 'string' || !/^[1-9]\d*$/.test(tenantId)))
        || (state.execution.principal && tenantId !== state.execution.principal.tenantId)) {
      throw mokelayError('RUNTIME_CONTEXT_INVALID', '路由结果无效或试图改变已认证租户。', 403)
    }
    const execution = createExecutionContext({ ...state.execution,
      databaseScope: { ...state.execution.databaseScope, routingTenantId: tenantId ?? undefined } })
    const childState = { ...state, execution }
    let failed = false
    try {
      if (parentTransaction) await initializeTransactionContext(parentTransaction.query, { context: execution, rls: true }, parentTransaction.datasource)
      return await executeFragmentInvocation({ fragmentUuid, params: invocation.params }, event, options, definitions,
        executeSql, executeTransaction, now, source, parentDebugStep, parentTransaction, childState, stack)
    } catch (error) {
      failed = true
      throw error
    } finally {
      if (parentTransaction) {
        try { await initializeTransactionContext(parentTransaction.query, { context: state.execution, rls: true }, parentTransaction.datasource) }
        catch (error) { if (!failed) throw error } // An aborted SQL transaction must preserve its original failure.
      }
    }
  }

  const params = await processFragmentParams(fragment, invocation.params, now, options.publicConfig, state?.execution, state)
  const largeContracts = fragment.schemaVersion === 2 && state
    ? options.resolveCapabilities?.(fragment.module!, state.execution).largeJsonContracts?.includes(fragmentUuid) : false
  if (fragment.inputSchema) checkJsonContract(params, fragment.inputSchema, 'params', largeContracts)
  const invokeNestedFragment: InternalFragmentInvoker = async (child, debugStep, transaction) => {
    if (fragment.schemaVersion !== 2) throw mokelayError('FRAGMENT_NESTING_FORBIDDEN', `Fragment ${fragmentUuid} 不允许调用 Fragment。`, 400)
    return executeFragmentInvocation(child, event, options, definitions, executeSql, executeTransaction, now, source, debugStep, transaction, state, [...stack, fragmentUuid])
  }
  async function run(transaction?: FragmentTransaction) {
    const context: BlockExecutionContext = { params: structuredClone(params), now, blocks: {}, publicConfig: options.publicConfig, identity: state?.execution.principal, subject: state?.execution.databaseScope?.subject, browser: state?.execution.browser, requestSource: state?.execution.requestSource, service: state?.execution.service, staff: state?.execution.staff, operator: state?.execution.operator, job: state?.execution.job, traceId: state?.execution.traceId }
    if (state) processorStates.set(context, state)
    const terminalUuid = await executeBlockGraph(
      fragment.blocks,
      context,
      executeSql,
      executeTransaction,
      event,
      definitions,
      invokeNestedFragment,
      debug,
      transaction,
      state,
      fragment,
    )
    const responseConfig = responseForTerminal(fragment, terminalUuid)
    const result = responseConfig == null ? null : await resolveTemplates(responseConfig, context)
    if (state?.enforceLimits) assertExecutionActive(state.execution)

    if (!isRecord(result) || Object.keys(result).length === 0) {
      throw mokelayError('API_JSON_INVALID_RESPONSE', `Fragment ${fragmentUuid} 的 result 必须是对象。`, 400)
    }

    if (fragment.resultSchema) {
      try { checkJsonContract(result, fragment.resultSchema, 'result', largeContracts) }
      catch (error) { throw mokelayError('API_JSON_INVALID_RESPONSE', 'Fragment 结果不符合契约，事务已拒绝提交。', 500, error) }
    }

    return result
  }

  if (parentTransaction) {
    if (fragment.transaction && fragment.transaction.datasource !== parentTransaction.datasource) throw mokelayError('BLOCK_INVALID_DATASOURCE', '嵌套事务数据源不一致。', 400)
    if (fragment.transaction?.mode !== 'savepoint') return run(parentTransaction)
    const name = `mokelay_sp_${++parentTransaction.savepoints.count}`
    await parentTransaction.query(sql.raw(`SAVEPOINT ${name}`))
    try {
      const result = await run(parentTransaction)
      await parentTransaction.query(sql.raw(`RELEASE SAVEPOINT ${name}`))
      return result
    } catch (error) {
      await parentTransaction.query(sql.raw(`ROLLBACK TO SAVEPOINT ${name}`))
      await parentTransaction.query(sql.raw(`RELEASE SAVEPOINT ${name}`))
      const recovered = typeof error === 'object' && error !== null ? error : new Error(String(error))
      recoveredSavepointErrors.add(recovered)
      throw recovered
    }
  }
  if (!fragment.transaction) return run()
  if (fragment.transaction.mode === 'savepoint') throw mokelayError('TRANSACTION_REQUIRED', 'SAVEPOINT 需要父事务。', 400)
  const { datasource, isolationLevel, retries = 0 } = fragment.transaction
  return executeTransaction(datasource, query => run({ datasource, query, savepoints: { count: 0 } }), {
    isolationLevel, retries,
    ...(fragment.schemaVersion === 2 ? { context: state?.execution, rls: fragment.transaction.rls ?? true } : {}),
  })
}

async function executeApiJsonWithDefinitions(
  event: H3Event,
  rawApiJson: unknown,
  options: OrchestrationHandlerOptions,
  definitions: Readonly<Record<string, BlockDefinition>>,
  source: ApiJsonExecutionSource,
) {
  const apiJsonUuid = assertApiJsonUuid(getRouterParam(event, 'apiJsonUuid'))
  const includeDebugResponse = await shouldIncludeDebug(event, options)

  let apiJson = parseApiJson(apiJsonUuid, rawApiJson)
  if (options.createExecutionContext) options = { ...options, context: await options.createExecutionContext(event) }
  const state = await prepareExecution(apiJson, options, definitions, source)
  apiJson = state.compiled?.apis.get(apiJsonUuid) ?? apiJson

  if (isFragmentApiJson(apiJson)) {
    throw mokelayError(
      'FRAGMENT_DIRECT_EXECUTION_FORBIDDEN',
      `Fragment ${apiJsonUuid} 不能通过 HTTP 独立执行。`,
      400,
    )
  }

  const actualMethod = getMethod(event).toUpperCase()

  if (apiJson.method !== actualMethod) {
    throw mokelayError('REQUEST_METHOD_MISMATCH', `请求方法不匹配，应使用 ${apiJson.method}。`, 400)
  }

  const request = await readRequestContext(event, apiJson, state)
  const executeSql = options.executeSql ?? defaultExecuteSql
  const executeTransaction: DatasourceTransactionRunner = options.executeTransaction
    ?? (options.executeSql
      ? async () => {
          throw mokelayError(
            'BLOCK_SQL_UNSUPPORTED',
            '自定义 executeSql 必须同时注入 executeTransaction 才能执行事务 Block。',
            500,
          )
        }
      : executeDatasourceTransaction)
  const debug: MokelayDebugResponse | undefined = includeDebugResponse ? createDebugResponse() : undefined

  if (debug) {
    setDebugResponse(event, debug)
  }

  const now = formatSqlTimestamp(new Date())
  const context: BlockExecutionContext = {
    request,
    publicConfig: options.publicConfig,
    identity: state.execution.principal,
    browser: state.execution.browser,
    requestSource: state.execution.requestSource,
    service: state.execution.service,
    staff: state.execution.staff,
    operator: state.execution.operator,
    job: state.execution.job,
    traceId: state.execution.traceId,
    header: request.header,
    query: request.query,
    body: request.body,
    now,
    blocks: {},
  }

  processorStates.set(context, state)
  const invokeFragment: InternalFragmentInvoker = async (invocation, debugStep, transaction) => await executeFragmentInvocation(
    invocation,
    event,
    options,
    definitions,
    executeSql,
    executeTransaction,
    now,
    source,
    debugStep,
    transaction,
    state,
    [apiJson.uuid],
  )

  const terminalUuid = await executeBlockGraph(
    apiJson.blocks,
    context,
    executeSql,
    executeTransaction,
    event,
    definitions,
    invokeFragment,
    debug,
    undefined,
    state,
    apiJson,
  )
  const responseConfig = responseForTerminal(apiJson, terminalUuid)

  const data = responseConfig == null ? null : await resolveTemplates(responseConfig, context)
  if (apiJson.resultSchema) {
    try { checkJsonContract(data, apiJson.resultSchema, 'response', apiJson.schemaVersion === 2 && state
      ? options.resolveCapabilities?.(apiJson.module!, state.execution).largeJsonContracts?.includes(apiJson.uuid) : false) }
    catch (error) { throw mokelayError('API_JSON_INVALID_RESPONSE', '接口结果不符合契约。', 500, error) }
  }
  if (isRecord(data) && isRecord(data.redirect)) {
    const redirectUrl = data.redirect.url
    const statusCode = Number(data.redirect.statusCode ?? 302)

    if (typeof redirectUrl !== 'string' || !redirectUrl.trim()) {
      throw mokelayError('API_JSON_INVALID_RESPONSE', 'redirect.url 必须是非空字符串。', 400)
    }

    if (statusCode !== 302 && statusCode !== 303) {
      throw mokelayError('API_JSON_INVALID_RESPONSE', 'redirect.statusCode 只能是 302 或 303。', 400)
    }

    setResponseStatus(event, statusCode)
    setResponseHeader(event, 'Location', redirectUrl)

    return ''
  }

  const response: MokelaySuccessResponse = {
    ok: true,
    data,
  }

  return includeDebug(response, debug)
}

export async function executeApiJson(event: H3Event, rawApiJson: unknown, options: OrchestrationHandlerOptions = {}) {
  return await executeApiJsonWithDefinitions(
    event,
    rawApiJson,
    options,
    resolveBlockDefinitions(options.blockDefinitions),
    options.apiJsonSource ?? (options.loadApiJson ? 'custom' : 'user'),
  )
}

/** Transport-independent v2 command entry point. The host supplies authenticated context. */
export async function executeFragmentCommand(invocation: FragmentInvocation, options: OrchestrationHandlerOptions & { context: ExecutionContext }) {
  const source = options.apiJsonSource ?? (options.loadApiJson ? 'custom' : 'user')
  const uuid = assertApiJsonUuid(invocation.fragmentUuid)
  const api = parseApiJson(uuid, await loadReferencedApiJson(uuid, options, source))
  if (!api.fragment || api.schemaVersion !== 2) throw mokelayError('FRAGMENT_TARGET_INVALID', '命令入口必须为 DSL v2 Fragment。', 400)
  const definitions = resolveBlockDefinitions(options.blockDefinitions)
  const state = await prepareExecution(api, options, definitions, source)
  const executeSql = options.executeSql ?? defaultExecuteSql
  const executeTransaction = options.executeTransaction ?? (options.executeSql
    ? async () => { throw mokelayError('BLOCK_SQL_UNSUPPORTED', '自定义 SQL 执行器必须同时提供事务执行器。', 500) }
    : executeDatasourceTransaction)
  const data = await executeFragmentInvocation(invocation, undefined, options, definitions, executeSql, executeTransaction,
    formatSqlTimestamp(new Date()), source, undefined, undefined, state)
  return { ok: true as const, data, traceId: state.execution.traceId, configDigest: state.compiled!.digest }
}

export function createMokelayOrchestrationHandler(options: OrchestrationHandlerOptions = {}): EventHandler {
  const definitions = resolveBlockDefinitions(options.blockDefinitions)

  return defineEventHandler(async (event) => {
    try {
      const apiJsonUuid = assertApiJsonUuid(getRouterParam(event, 'apiJsonUuid'))
      const loaded = options.loadApiJson
        ? {
            apiJson: await options.loadApiJson(apiJsonUuid),
            source: 'custom' as const,
          }
        : await loadApiJsonWithSource(apiJsonUuid, options.executeSql, options.assetApp)

      return await executeApiJsonWithDefinitions(event, loaded.apiJson, options, definitions, loaded.source)
    } catch (error) {
      setResponseStatus(event, 200)
      return includeDebug(toMokelayErrorResponse(error), getDebugResponse(event))
    }
  })
}
