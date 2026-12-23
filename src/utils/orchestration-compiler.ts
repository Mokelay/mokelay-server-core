import { validateRangeMergeOptions } from './processors/range-merge.js'
import { prepareTreeInspection, prepareTreePatch } from './processors/tree-inspection.js'
import {collectionArguments, collectionParamArguments, type BoundedCollectionProcessor} from './processors/collection-budget.js'
import { validateTextMatchOptions } from './processors/text-match.js'
import { validateArrayJoinOptions } from './processors/array-join.js'
import { validateTimeRangeOptions } from './processors/time-range.js'
import { validateRecurrenceOptions } from './processors/recurrence-engine.js'
import { validateDatetimeOptions } from './processors/normalized-time.js'
import { validateIntegerAddArgument } from './processors/integer-sum.js'
import { aggregateExistsError, aggregateExistsTables } from './blocks/aggregate-contract.js'
import { blockDefinitions } from './blocks/index.js'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { hasValidatedReleaseShapes } from './application-release.js'
import { z } from 'zod'
import { compileJsonContract } from './json-contract.js'
import { prepareArrayProjection } from './processors/array-projection.js'
import { validateObjectMergeArguments } from './processors/object-composition.js'
import { validateArrayWindowArgs } from './processors/array-window.js'
import { validateCsvOptions } from './processors/csv-parser.js'
import { mokelayError, mokelayErrorCodes }  from './mokelay-error.js'
import { assertExecutionActive, type ExecutionContext, type ReadScopeGrant, type WriteScopeGrant } from './execution-context.js'
import { conditionSchema, calculateTemplateSchema, parseApiJson, type ApiJson, type BlockDefinition, type Controller, type OrchestrationHandlerOptions } from './orchestration-schema.js'

/** Validate literal shape before execution, while deferring only actual template values. */
function templateInputSchema(schema: z.ZodTypeAny): z.ZodTypeAny {
  let shape: z.ZodTypeAny = schema
  if (schema instanceof z.ZodOptional) return templateInputSchema(schema.unwrap()).optional()
  if (schema instanceof z.ZodNullable) return templateInputSchema(schema.unwrap()).nullable()
  if (schema instanceof z.ZodDefault) return templateInputSchema(schema.removeDefault()).optional()
  if (schema instanceof z.ZodObject) {
    const object = z.object(Object.fromEntries(Object.entries(schema.shape).map(([key, value]) => [key, templateInputSchema(value as z.ZodTypeAny)])))
    shape = schema._def.unknownKeys === 'passthrough' ? object.passthrough() : object.strict()
  } else if (schema instanceof z.ZodArray) {
    let array = z.array(templateInputSchema(schema.element))
    if (schema._def.minLength) array = array.min(schema._def.minLength.value)
    if (schema._def.maxLength) array = array.max(schema._def.maxLength.value)
    shape = array
  } else if (schema instanceof z.ZodRecord) shape = z.record(schema.keySchema, templateInputSchema(schema.valueSchema))
  else if (schema instanceof z.ZodUnion) shape = z.union(schema.options.map((option: z.ZodTypeAny) => templateInputSchema(option)))
  return z.union([calculateTemplateSchema, shape])
}

/** Check literal SQL condition structure even for legacy components without a full input contract. */
function preflightConditions(value: unknown): boolean {
  if (calculateTemplateSchema.safeParse(value).success) return true
  if (!Array.isArray(value)) return false
  return value.every(raw => {
    if (calculateTemplateSchema.safeParse(raw).success) return true
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
    const item = raw as Record<string, unknown>
    if (item.group === true) {
      return Object.keys(item).every(k => ['group', 'groupType', 'groups'].includes(k))
        && (['AND','OR'].includes(String(item.groupType)) || calculateTemplateSchema.safeParse(item.groupType).success)
        && (calculateTemplateSchema.safeParse(item.groups).success || (Array.isArray(item.groups) && item.groups.length > 0 && preflightConditions(item.groups)))
    }
    // Only syntactically valid templates defer validation. Their resolved values
    // still go through the normal SQL condition parser before executing a query.
    const leaf = { ...item }
    for (const [key, fallback] of Object.entries({ fieldName: '_dynamic', conditionType: 'EQ', optional: false })) {
      if (calculateTemplateSchema.safeParse(leaf[key]).success) leaf[key] = fallback
    }
    return conditionSchema.safeParse(leaf).success
  })
}

export type CompiledExecution = {
  apis: Map<string, ApiJson>
  digest: string
}

// A loader is private to one hash-checked application snapshot. Store no
// caller inputs, contexts, policy decisions, SQL results or execution state.
// Different roots share immutable definitions, never their mutable Map.
type ReleaseGraph = { definitions: Map<string, ApiJson>, digests: Map<string, string> }
const releaseGraphs = new WeakMap<Function, ReleaseGraph>()

function immutableDefinition(cache: Map<string, ApiJson> | undefined, api: ApiJson) {
  if (!cache) return api
  const existing = cache.get(api.uuid)
  if (existing) return existing
  // Only detached JSON from the exact release loader enters this path.
  const pending: object[] = [api]
  while (pending.length) {
    const item = pending.pop()!
    Object.freeze(item)
    for (const child of Object.values(item)) if (child && typeof child === 'object') pending.push(child)
  }
  cache.set(api.uuid, api)
  return api
}

export function blockEffect(name: string, definition: BlockDefinition, inputs: Record<string, unknown> = {}): NonNullable<BlockDefinition['effect']> {
  if (name === 'callDbFunction') return inputs.mode === undefined || inputs.mode === 'read' ? 'read' : 'write'
  if (definition.effect) return definition.effect
  if (['read', 'list', 'page', 'count', 'schema', 'assertUnique', 'aggregate', 'treeQuery'].includes(name)) return 'read'
  if (['create', 'update', 'upsert', 'delete', 'cascadeDelete', 'createSchema', 'dropSchemas'].includes(name)) return 'write'
  if (['assert', 'randomId', 'executeFragment'].includes(name)) return 'pure'
  if (['addSession', 'removeSession', 'readSession', 'oauthAuthorizeUrl', 'oauthCallback'].includes(name)) return 'http'
  return 'external'
}

// Both preflight and execution apply the module and any object-scope grants
// independently. A per-table allowlist can only narrow an existing write grant.
function permitsTableWrite(grant: WriteScopeGrant['datasources'][string], table: string, name: string) {
  if (!grant.write.includes(table)) return false
  const restrictions = grant.writeBlocksByTable
  if (restrictions === undefined) return true
  if (!restrictions || typeof restrictions !== 'object' || Array.isArray(restrictions)) return false
  if (!Object.hasOwn(restrictions, table)) return true
  const blocks = restrictions[table]
  return Array.isArray(blocks) && blocks.includes(name)
}

export function assertBlockCapability(api: ApiJson, name: string, definition: BlockDefinition, inputs: Record<string, unknown>, options: OrchestrationHandlerOptions, context: ExecutionContext) {
  if (name === 'callDbFunction' && api.schemaVersion !== 2) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '数据库函数要求 DSL v2 能力授权。', 403)
  if (api.schemaVersion !== 2) return
  const policy = options.resolveCapabilities?.(api.module!, context)
  if (!policy?.blocks.includes(name)) throw mokelayError('RUNTIME_CAPABILITY_DENIED', `模块 ${api.module} 未获准使用 ${name}。`, 403)
  if (!definition.requiresDatasource) return
  const grant = policy.datasources[String(inputs.datasource)]
  if (!grant) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '数据源未获授权。', 403)
  // An entire relations template would otherwise hide every child table at
  // preflight. Only values inside a statically declared cascade may be dynamic.
  if (name === 'cascadeDelete' && (!inputs.root || typeof inputs.root !== 'object' || Array.isArray(inputs.root)
      || (inputs.relations !== undefined && !Array.isArray(inputs.relations)))) {
    throw mokelayError('RUNTIME_CAPABILITY_DENIED', '级联删除必须显式声明根表和所有关联表。', 403)
  }
  const tables: unknown[] = []
  if (inputs.table !== undefined) tables.push(inputs.table)
  if (inputs.root && typeof inputs.root === 'object') tables.push((inputs.root as Record<string, unknown>).table)
  if (Array.isArray(inputs.relations)) tables.push(...inputs.relations.map(relation => relation?.table))
  if (name === 'aggregate') {
    if (aggregateExistsError(inputs.exists, true)) throw mokelayError('BLOCK_INVALID_CONDITIONS', '聚合 EXISTS 配置无效。', 400)
    tables.push(...aggregateExistsTables(inputs.exists))
  }
  const read = blockEffect(name, definition, inputs) === 'read'
  for (const table of tables) {
    if (typeof table !== 'string' || !(read ? grant.read.includes(table) : permitsTableWrite(grant, table, name))) {
      throw mokelayError('RUNTIME_CAPABILITY_DENIED', '数据库表未获授权。', 403)
    }
  }
  if (name === 'callDbFunction') {
    if (inputs.mode !== undefined && inputs.mode !== 'read' && inputs.mode !== 'write') throw mokelayError('RUNTIME_CAPABILITY_DENIED', '数据库函数 mode 必须为 read/write 字面量。', 403)
    const functions = inputs.mode === 'write' ? grant.writeFunctions : grant.functions
    if (!functions?.includes(String(inputs.functionName))) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '数据库函数未获此执行模式授权。', 403)
  }
  if (['createSchema', 'dropSchemas', 'schema'].includes(name)) {
    throw mokelayError('RUNTIME_CAPABILITY_DENIED', '业务 DSL 不允许执行数据库管理操作。', 403)
  }
}

function visitValues(value: unknown, visit: (value: Record<string, unknown>) => void) {
  if (Array.isArray(value)) { for (const item of value) visitValues(item, visit); return }
  if (!value || typeof value !== 'object') return
  visit(value as Record<string, unknown>)
  for (const child of Object.values(value)) visitValues(child, visit)
}

function validateController(controller: Controller) {
  const nodes = controller.nodes
  if (controller.functionName === 'if_controller') {
    const value = controller.inputs.value
    if (typeof value !== 'boolean' && !(value && typeof value === 'object' && 'template' in value)) throw mokelayError('CONTROLLER_INVALID_INPUTS', 'DSL v2 的 IF 条件必须为 boolean 或模板。', 400)
    if (nodes.length !== 2 || nodes.filter(n => n.value === true && !n.type).length !== 1 || nodes.filter(n => n.value === false && !n.type).length !== 1) {
      throw mokelayError('CONTROLLER_INVALID_NODES', 'if_controller 需要唯一的 true/false 分支。', 400)
    }
  } else if (controller.functionName === 'switch_controller') {
    const type = controller.inputs.dataType
    const cases = nodes.filter(n => !n.type)
    if (!['string', 'number', 'boolean'].includes(String(type)) || cases.some(n => typeof n.value !== type)
      || new Set(cases.map(n => `${typeof n.value}:${n.value}`)).size !== cases.length
      || nodes.filter(n => n.type === 'DEFAULT').length > 1) {
      throw mokelayError('CONTROLLER_INVALID_NODES', 'switch_controller 分支类型、唯一性或默认分支无效。', 400)
    }
  } else if (controller.functionName === 'for_each_controller') {
    if (!Array.isArray(controller.inputs.items) && !(controller.inputs.items && typeof controller.inputs.items === 'object' && 'template' in controller.inputs.items)) throw mokelayError('CONTROLLER_INVALID_INPUTS', '集合迭代 items 必须是数组或模板。', 400)
    if (controller.inputs.maxItems !== undefined && (!Number.isSafeInteger(controller.inputs.maxItems) || Number(controller.inputs.maxItems) < 1)) throw mokelayError('CONTROLLER_INVALID_INPUTS', 'maxItems 必须是正整数。', 400)
    if (nodes.filter(n => n.value === 'done').length !== 1 || nodes.filter(n => n.value === 'error').length > 1
      || nodes.some(n => n.type || !['done', 'error'].includes(String(n.value)))) {
      throw mokelayError('CONTROLLER_INVALID_NODES', 'for_each_controller 需要 done 和可选 error 分支。', 400)
    }
  } else throw mokelayError('CONTROLLER_UNSUPPORTED_FUNCTION', `未知 Controller：${controller.functionName}`, 400)
}

/** Loads and pins the complete dependency closure before any business side effect. */
export function assertReadScopeCapability(name: string, definition: BlockDefinition, inputs: Record<string, unknown>, grant: ReadScopeGrant) {
  if (!grant.blocks.includes(name) || !['pure', 'read'].includes(blockEffect(name, definition, inputs)) || inputs.lock
      || (name === 'executeFragment' && (inputs.routing || inputs.readScope || inputs.writeScope))) {
    throw mokelayError('RUNTIME_CAPABILITY_DENIED', '只读对象范围禁止未授权组件、锁、副作用或再次切换范围。', 403)
  }
  if (!definition.requiresDatasource) return
  const source = grant.datasources[String(inputs.datasource)]
  const tables: unknown[] = inputs.table === undefined ? [] : [inputs.table]
  if (inputs.root && typeof inputs.root === 'object') tables.push((inputs.root as Record<string, unknown>).table)
  if (Array.isArray(inputs.relations)) tables.push(...inputs.relations.map(row => row?.table))
  if (name === 'aggregate') {
    if (aggregateExistsError(inputs.exists, true)) throw mokelayError('BLOCK_INVALID_CONDITIONS', '聚合 EXISTS 配置无效。', 400)
    tables.push(...aggregateExistsTables(inputs.exists))
  }
  if (!source || tables.some(table => typeof table !== 'string' || !source.read.includes(table))
      || (name === 'callDbFunction' && !source.functions?.includes(String(inputs.functionName)))) {
    throw mokelayError('RUNTIME_CAPABILITY_DENIED', '只读对象范围未获数据表或函数授权。', 403)
  }
}

export function assertWriteScopeCapability(name: string, definition: BlockDefinition, inputs: Record<string, unknown>, grant: WriteScopeGrant) {
  const effect = blockEffect(name, definition, inputs)
  if (!grant.blocks.includes(name) || !['pure', 'read', 'write'].includes(effect)
      || ['schema', 'createSchema', 'dropSchemas', 'cascadeDelete'].includes(name)
      || (effect === 'write' && !definition.requiresDatasource)
      || (name === 'executeFragment' && (inputs.routing || inputs.readScope || inputs.writeScope))) {
    throw mokelayError('RUNTIME_CAPABILITY_DENIED', '对象写入范围禁止未授权组件、不透明写入、外部副作用或再次切换范围。', 403)
  }
  if (!definition.requiresDatasource) return
  const source = grant.datasources[String(inputs.datasource)]
  const tables: unknown[] = inputs.table === undefined ? [] : [inputs.table]
  if (inputs.root && typeof inputs.root === 'object') tables.push((inputs.root as Record<string, unknown>).table)
  if (Array.isArray(inputs.relations)) tables.push(...inputs.relations.map(row => row?.table))
  if (name === 'aggregate') {
    if (aggregateExistsError(inputs.exists, true)) throw mokelayError('BLOCK_INVALID_CONDITIONS', '聚合 EXISTS 配置无效。', 400)
    tables.push(...aggregateExistsTables(inputs.exists))
  }
  if (!source || tables.some(table => typeof table !== 'string'
      || !(effect === 'write' ? permitsTableWrite(source, table, name) : source.read.includes(table))
      || (inputs.lock && !source.write.includes(table)))
      || (name === 'callDbFunction' && !(effect === 'write' ? source.writeFunctions : source.functions)?.includes(String(inputs.functionName)))) {
    throw mokelayError('RUNTIME_CAPABILITY_DENIED', '对象写入范围未获数据表、锁或函数授权。', 403)
  }
}

type CompileInputs = [
  root: ApiJson,
  load: (uuid: string) => Promise<unknown>,
  definitions: Readonly<Record<string, BlockDefinition>>,
  processors: ReadonlySet<string>,
  options: OrchestrationHandlerOptions,
  context: ExecutionContext,
]

/** Public compilation returns independent, editable definitions. */
export function compileExecution(...args: CompileInputs) {
  return compileChecked(false, ...args)
}

/** @internal Runtime definitions may be shared and deeply frozen. */
export function compileRuntimeExecution(...args: CompileInputs) {
  return compileChecked(true, ...args)
}

async function compileChecked(runtime: boolean, ...[root, load, definitions, processors, options, context]: CompileInputs): Promise<CompiledExecution> {
  if (!options.blockDefinitions && hasValidatedReleaseShapes(load, definitions, processors, options.limits?.maxItems)) {
    const builtIn = definitions === blockDefinitions
    let graph = builtIn ? releaseGraphs.get(load) : undefined
    const pinned = (runtime ? graph?.definitions.get(root.uuid) : undefined) ?? await load(root.uuid)
    // HTTP callers may provide an edited root with the same UUID. Never trust
    // it merely because its dependencies come from a published snapshot.
    if (isDeepStrictEqual(pinned, root)) {
      if (builtIn && !graph) {
        graph = releaseGraphs.get(load) ?? { definitions: new Map(), digests: new Map() }
        releaseGraphs.set(load, graph)
      }
      const immutable = runtime ? graph?.definitions : undefined
      const checked = new Set([pinned.uuid])
      return compileGraph(immutableDefinition(immutable, pinned), async uuid => {
        const child = immutable?.get(uuid) ?? immutableDefinition(immutable, await load(uuid))
        checked.add(uuid)
        return child
      }, definitions, processors, options, context, checked, graph?.digests)
    }
  }
  return compileGraph(parseApiJson(root.uuid, structuredClone(root)), async uuid =>
    parseApiJson(uuid, structuredClone(await load(uuid))), definitions, processors, options, context)
}

/** Only for structural release checks. The loader returns detached, already
 * parsed v2 assets from this one manifest. Never return an executable graph
 * from this path, nor reuse a permission decision on the next root/request. */
export async function preflightParsedEntry(
  rootUuid: string,
  releaseShapes: Set<string>,
  load: (uuid: string) => Promise<ApiJson>,
  definitions: Readonly<Record<string, BlockDefinition>>,
  processors: ReadonlySet<string>,
  options: OrchestrationHandlerOptions,
  context: ExecutionContext,
): Promise<Iterable<string>> {
  const resolve = options.resolveCapabilities
  const grants = new Map<string, ReturnType<NonNullable<typeof resolve>>>()
  const scoped = { ...options, resolveCapabilities: resolve && ((module: string, ctx: ExecutionContext) => {
    if (ctx !== context) return resolve(module, ctx)
    if (!grants.has(module)) grants.set(module, resolve(module, ctx))
    return grants.get(module)!
  }) }
  const checked = await compileGraph(await load(rootUuid), load, definitions, processors, scoped, context, releaseShapes)
  return checked.apis.keys()
}

async function compileGraph(
  root: ApiJson,
  load: (uuid: string) => Promise<ApiJson>,
  definitions: Readonly<Record<string, BlockDefinition>>,
  processors: ReadonlySet<string>,
  options: OrchestrationHandlerOptions,
  context: ExecutionContext,
  checkedShapes: Set<string> = new Set(),
  releaseDigests?: Map<string, string>,
): Promise<CompiledExecution> {
  const apis = new Map<string, ApiJson>()
  // Component schemas are reused by many nodes. Cache only within this compile
  // so subsequent calls still observe a replaced or modified host definition.
  const inputContracts = new Map<z.ZodTypeAny, z.ZodTypeAny>()
  const maxDepth = options.limits?.maxDepth ?? 16
  const maxSteps = options.limits?.maxSteps ?? 10_000
  let totalNodes = 0
  const routingRoots = new Set<string>()
  const readScopeRoots: { uuid: string, grant: ReadScopeGrant }[] = []
  const writeScopeRoots: { uuid: string, grant: WriteScopeGrant }[] = []
  const scopeResolverRoots = new Set<string>()
  async function visit(api: ApiJson, stack: string[], inTransaction = false, datasource?: string, rlsActive = false) {
    assertExecutionActive(context)
    if (stack.includes(api.uuid)) throw mokelayError('FRAGMENT_CYCLE', `Fragment 依赖存在循环：${[...stack, api.uuid].join(' → ')}`, 400)
    if (stack.length >= maxDepth) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', 'Fragment 调用深度超过限制。', 400)
    if (api.schemaVersion !== 2) throw mokelayError('API_JSON_INVALID_SCHEMA', 'DSL v2 只能调用已升级的 v2 Fragment。', 400)
    const firstVisit = !apis.has(api.uuid)
    if (firstVisit) {
      totalNodes += api.blocks.length
      if (totalNodes > maxSteps) throw mokelayError('RUNTIME_LIMIT_EXCEEDED', '配置节点总量超过限制。', 400)
      apis.set(api.uuid, api)
    }
    const transaction = api.fragment ? api.transaction : undefined
    if (transaction) {
      const grant = options.resolveCapabilities?.(api.module!, context)?.datasources[transaction.datasource]
      if (!grant || (transaction.rls === false && grant.rls !== false)) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '事务数据源或关闭 RLS 未获宿主授权。', 403)
    }
    if (transaction && datasource && transaction.datasource !== datasource) throw mokelayError('BLOCK_INVALID_DATASOURCE', '嵌套 Fragment 必须使用相同事务数据源。', 400)
    if (transaction?.mode === 'root' && inTransaction) throw mokelayError('TRANSACTION_PARENT_FORBIDDEN', '独立事务 Fragment 不能加入已有父事务。', 400)
    if (transaction?.mode === 'savepoint' && !inTransaction) throw mokelayError('TRANSACTION_REQUIRED', 'SAVEPOINT 必须位于已有事务内。', 400)
    if (transaction && !inTransaction) rlsActive = transaction.rls ?? true
    if (transaction && inTransaction && (transaction.rls ?? true) !== rlsActive) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '嵌套 Fragment 不能改变父事务的 RLS 边界。', 403)
    inTransaction ||= Boolean(transaction)
    datasource ??= transaction?.datasource
    // Graph shape, expressions and template references are intrinsic to the
    // pinned definition. Every incoming edge still checks depth, cycles,
    // transaction/RLS, capabilities, arguments and scope proofs below.
    const needsShape = !checkedShapes.has(api.uuid)
    if (needsShape) {
      if (api.inputSchema) compileJsonContract(api.inputSchema)
      if (api.resultSchema) compileJsonContract(api.resultSchema)
      const map = new Map(api.blocks.map(block => [block.uuid, block]))
      const visited = new Set<string>()
      function graph(uuid: string, path: Set<string>) {
        if (path.has(uuid)) throw mokelayError('API_JSON_INVALID_FLOW', `流程存在循环：${uuid}`, 400)
        if (visited.has(uuid)) return
        const block = map.get(uuid)!
        const next = 'nodes' in block ? block.nodes.map(n => n.nextBlock) : [block.nextBlock, ...('errorNextBlock' in block ? [block.errorNextBlock] : [])]
        for (const target of next) if (target) graph(target, new Set([...path, uuid]))
        visited.add(uuid)
      }
      for (const uuid of map.keys()) graph(uuid, new Set())
      visitValues(api, value => {
        if (['range_merge','tree_inspect','tree_reindex','tree_patch'].includes(String(value.processor))) {
          try {
            const args = collectionParamArguments(value.param)
            if (args.length > 1 || value.processor !== 'range_merge' && args.length !== 1) throw new Error('需要单个静态配置。')
            if (value.processor === 'range_merge') validateRangeMergeOptions(args[0], true, options.limits?.maxItems)
            else if (value.processor === 'tree_inspect' || value.processor === 'tree_reindex') prepareTreeInspection(args[0], options.limits?.maxItems)
            else prepareTreePatch(args[0], options.limits?.maxItems)
          } catch(error) { throw mokelayError('PROCESSOR_INVALID_CONFIG', (error as Error).message, 400) }
        }
        if (['crdt_merge','crdt_diff'].includes(String(value.processor)) && collectionParamArguments(value.param).length) {
          throw mokelayError('PROCESSOR_INVALID_CONFIG','协作增量及差异处理器不接受参数。',400)
        }
        if (value.processor==='time_availability' && collectionParamArguments(value.param).length) {
          throw mokelayError('PROCESSOR_INVALID_CONFIG','time_availability 不接受参数。',400)
        }
        if (value.processor==='array_histogram' && collectionParamArguments(value.param).length) {
          throw mokelayError('PROCESSOR_INVALID_CONFIG','array_histogram 不接受参数。',400)
        }
        let collection: ReturnType<typeof collectionArguments> | undefined
        if (['array_unique','array_map','array_sort','array_filter','array_flatten'].includes(String(value.processor))) {
          try { collection = collectionArguments(value.processor as BoundedCollectionProcessor, collectionParamArguments(value.param), options.limits?.maxItems, true) }
          catch (error) { throw mokelayError('PROCESSOR_INVALID_CONFIG', (error as Error).message, 400) }
        }
        if (value.processor === 'time_range') {
          try { validateTimeRangeOptions(Array.isArray(value.param) && value.param.length === 1 ? value.param[0] : value.param, true) }
          catch { throw mokelayError('PROCESSOR_INVALID_CONFIG', 'time_range 区间配置无效。', 400) }
        }
        if (value.processor === 'recurrence_expand') {
          try { validateRecurrenceOptions(Array.isArray(value.param) && value.param.length === 1 ? value.param[0] : value.param, true) }
          catch { throw mokelayError('PROCESSOR_INVALID_CONFIG', 'recurrence_expand 循环配置或资源预算无效。', 400) }
        }
        if (value.processor === 'datetime_normalize') {
          try { validateDatetimeOptions(Array.isArray(value.param) && value.param.length <= 1 ? value.param[0] : value.param, true) }
          catch { throw mokelayError('PROCESSOR_INVALID_CONFIG', 'datetime_normalize 时间窗口或IANA时区配置无效。', 400) }
        }
        if (value.processor === 'integer_add') {
          try { validateIntegerAddArgument(Array.isArray(value.param) && value.param.length === 1 ? value.param[0] : value.param, true) }
          catch { throw mokelayError('PROCESSOR_INVALID_CONFIG', 'integer_add 加数或int64配置无效。', 400) }
        }
        if (value.processor === 'array_slice') {
          try { validateArrayWindowArgs(value.param, true) }
          catch { throw mokelayError('PROCESSOR_INVALID_CONFIG', 'array_slice 需要非负起始索引和1至1000的静态数量。', 400) }
        }
        if (value.processor === 'csv_parse') {
          try { validateCsvOptions(Array.isArray(value.param) && value.param.length === 1 ? value.param[0] : value.param) }
          catch { throw mokelayError('PROCESSOR_INVALID_CONFIG', 'csv_parse 需要静态资源预算及有效列名白名单。', 400) }
        }
        if (value.processor === 'schema_check') compileJsonContract(Array.isArray(value.param) && value.param.length === 1 ? value.param[0] : value.param)
        if (value.processor === 'array_filter') compileJsonContract(collection!.argument)
        if (value.processor === 'array_map') {
          try { prepareArrayProjection(collection!.argument, input => calculateTemplateSchema.safeParse(input).success) }
          catch { throw mokelayError('PROCESSOR_INVALID_CONFIG', 'array_map 投影配置无效。', 400) }
        }
        if (value.processor === 'text_match' || value.processor === 'array_join') {
          try {
            const param = Array.isArray(value.param) && value.param.length === 1 ? value.param[0] : value.param
            if (value.processor === 'text_match') validateTextMatchOptions(param, input => calculateTemplateSchema.safeParse(input).success)
            else validateArrayJoinOptions(Array.isArray(param) && param.length === 0 ? undefined : param)
          } catch { throw mokelayError('PROCESSOR_INVALID_CONFIG', `${value.processor} 文本配置或资源预算无效。`, 400) }
        }
        if (value.processor === 'object_merge') {
          try { validateObjectMergeArguments(value.param) }
          catch { throw mokelayError('PROCESSOR_INVALID_CONFIG', 'object_merge 不接受参数。', 400) }
        }
        if (typeof value.processor === 'string' && !processors.has(value.processor)) throw mokelayError('PROCESSOR_UNSUPPORTED', `未知 Processor：${value.processor}`, 400)
        if (Array.isArray(value.processors)) for (const processor of value.processors) {
          if (processor === 'tree_inspect' || processor === 'tree_reindex' || processor === 'tree_patch' || processor === 'text_match' || processor === 'time_range' || processor === 'recurrence_expand' || processor === 'integer_add' || processor === 'schema_check' || processor === 'array_filter' || processor === 'array_map' || processor === 'csv_parse' || processor === 'array_slice') throw mokelayError('PROCESSOR_INVALID_CONFIG', `${processor} 必须声明参数。`, 400)
          if (typeof processor === 'string' && !processors.has(processor)) throw mokelayError('PROCESSOR_UNSUPPORTED', `未知 Processor：${processor}`, 400)
        }
        if (typeof value.template !== 'string') return
        for (const match of value.template.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
          const expression = match[1]
          if (/(?:^|[.\['"])(?:__proto__|prototype|constructor)(?:$|[.\]'"\s])/.test(expression)) throw mokelayError('TEMPLATE_PATH_INVALID', '模板禁止访问原型。', 400)
          const blockRef = /^blocks(?:\.([\w$-]+)|\[['"]([^'"]+)['"]\])\.(inputs|outputs)(?:\.([\w$-]+)|\[['"]([^'"]+)['"]\])?/.exec(expression)
          if (!blockRef) continue
          const target = map.get(blockRef[1] ?? blockRef[2])
          if (!target || !('functionName' in target)) throw mokelayError('TEMPLATE_VARIABLE_NOT_FOUND', `模板引用不存在的 Block：${expression}`, 400)
          const output = blockRef[4] ?? blockRef[5]
          if (blockRef[3] === 'outputs' && output) {
            const allowed = 'nodes' in target ? ['results'] : definitions[target.functionName]?.allowedOutputs
            if (!allowed?.includes(output)) throw mokelayError('BLOCK_UNSUPPORTED_OUTPUT', `模板引用不支持的输出：${expression}`, 400)
          }
        }
      })
    }
    for (const block of api.blocks) {
      if (!('functionName' in block)) continue
      if ('nodes' in block) {
        if (needsShape) validateController(block)
        if (block.functionName === 'for_each_controller'
          && Number(block.inputs.maxItems ?? options.limits?.maxItems ?? 100) > (options.limits?.maxItems ?? 100)) {
          throw mokelayError('CONTROLLER_INVALID_INPUTS', 'maxItems 超过宿主集合预算。', 400)
        }
      }
      else {
        const definition = definitions[block.functionName]
        if (!definition) throw mokelayError('BLOCK_UNSUPPORTED_FUNCTION', `未知 Block：${block.functionName}`, 400)
        if (needsShape) {
          if (['read','list','page','count','aggregate','update','delete','assertUnique'].includes(block.functionName) && block.inputs.conditions !== undefined && !preflightConditions(block.inputs.conditions)) {
            throw mokelayError('API_JSON_INVALID_SCHEMA', `Block ${block.uuid} conditions 不符合查询契约。`, 400)
          }
          if (definition.inputSchema) {
            let inputContract = inputContracts.get(definition.inputSchema)
            if (!inputContract) { inputContract = templateInputSchema(definition.inputSchema); inputContracts.set(definition.inputSchema, inputContract) }
            if (!inputContract.safeParse(block.inputs).success) throw mokelayError('API_JSON_INVALID_SCHEMA', `Block ${block.uuid} 输入不符合组件契约。`, 400)
          }
          const inputIssue = definition.preflightInputs?.(block.inputs)
          if (inputIssue) throw mokelayError('API_JSON_INVALID_SCHEMA', `Block ${block.uuid}：${inputIssue}`, 400)
          for (const output of block.outputs ?? []) if (!definition.allowedOutputs.includes(typeof output === 'string' ? output : output.key)) {
            throw mokelayError('BLOCK_UNSUPPORTED_OUTPUT', `不支持的输出：${block.uuid}`, 400)
          }
        }
        if (block.functionName === 'assert') {
          const code = block.inputs.code
          const errors = options.resolveCapabilities?.(api.module!, context)?.errors ?? {}
          if (typeof code !== 'string' || (!mokelayErrorCodes.includes(code as never) && !Object.hasOwn(errors, code))) {
            throw mokelayError('API_JSON_INVALID_SCHEMA', 'assert 错误码必须为已注册的字面量。', 400)
          }
          const deferred = (value: unknown) => calculateTemplateSchema.safeParse(value).success
          if (typeof block.inputs.condition !== 'boolean' && !deferred(block.inputs.condition)) {
            throw mokelayError('API_JSON_INVALID_SCHEMA', 'assert 需要布尔条件或有效模板。', 400)
          }
          if (!Object.hasOwn(errors, code)) {
            const { message, statusCode = 400 } = block.inputs
            if ((!deferred(message) && (typeof message !== 'string' || !message.trim()))
              || (!deferred(statusCode) && (typeof statusCode !== 'number' || !Number.isInteger(statusCode) || statusCode < 400 || statusCode > 599))) {
              throw mokelayError('API_JSON_INVALID_SCHEMA', '框架 assert 需要消息和有效错误状态码。', 400)
            }
          }
          if (Object.hasOwn(errors, code) && errors[code].detailsSchema) compileJsonContract(errors[code].detailsSchema)
        }
        assertBlockCapability(api, block.functionName, definition, block.inputs, options, context)
        if (definition.requiresDatasource && (!inTransaction || block.inputs.datasource !== datasource)) {
          throw mokelayError('TRANSACTION_REQUIRED', 'v2 数据库组件必须使用所属 Fragment 的共享事务。', 400)
        }
        if (definition.requiresDatasource && !rlsActive && options.resolveCapabilities?.(api.module!, context)?.datasources[String(block.inputs.datasource)]?.rls !== false) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '此模块需要 RLS 事务。', 403)
        if (inTransaction && ['external', 'http'].includes(blockEffect(block.functionName, definition, block.inputs))) {
          throw mokelayError('TRANSACTION_SIDE_EFFECT_FORBIDDEN', `事务中禁止执行 ${block.functionName} 的外部副作用。`, 400)
        }
      }
      if (block.functionName === 'executeFragment' || block.functionName === 'for_each_controller') {
        const uuid = block.inputs.fragmentUuid
        if (typeof uuid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uuid)) throw mokelayError('FRAGMENT_TARGET_INVALID', 'Fragment 引用必须为字面量。', 400)
        const child = apis.get(uuid) ?? await load(uuid)
        if (!child.fragment) throw mokelayError('FRAGMENT_TARGET_INVALID', `${uuid} 不是 Fragment。`, 400)
        const policy = options.resolveCapabilities?.(api.module!, context)
        if (!policy || (!policy.modules.includes(child.module!) && !(
          block.functionName === 'executeFragment' && !block.inputs.routing && !block.inputs.readScope && !block.inputs.writeScope
          && policy.additionalFragmentCalls?.some(grant => grant.callerUuid === api.uuid && grant.blockUuid === block.uuid
            && grant.module === child.module && grant.fragmentUuid === child.uuid)
        ))) throw mokelayError('RUNTIME_CAPABILITY_DENIED', `模块 ${api.module} 不可调用 ${child.module}。`, 403)
        if (block.functionName === 'executeFragment' && block.inputs.routing) {
          const routing = block.inputs.routing as { fragmentUuid: string, params: Record<string, unknown> }
          if (!policy.routingFragments?.includes(routing.fragmentUuid)) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '路由 Fragment 未获宿主授权。', 403)
          const route = apis.get(routing.fragmentUuid) ?? await load(routing.fragmentUuid)
          if (!route.fragment || route.module !== api.module) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '路由必须为本模块的 Fragment。', 403)
          const names = new Set(route.params.map(param => typeof param === 'string' ? param : param.key))
          if (Object.keys(routing.params).some(key => !names.has(key)) || route.params.some(param => typeof param === 'string' && !Object.hasOwn(routing.params, param))) throw mokelayError('FRAGMENT_PARAMETER_MISSING', '路由参数与契约不符。', 400)
          routingRoots.add(route.uuid)
          await visit(route, [...stack, api.uuid, child.uuid], inTransaction, datasource, rlsActive)
        }
        if (block.functionName === 'executeFragment' && (block.inputs.readScope || block.inputs.writeScope)) {
          const scope = (block.inputs.readScope ?? block.inputs.writeScope) as { fragmentUuid: string, params: Record<string, unknown> }
          const grant = block.inputs.readScope ? policy.readScopes?.[scope.fragmentUuid] : policy.writeScopes?.[scope.fragmentUuid]
          if (!inTransaction || !rlsActive || block.inputs.routing || (block.inputs.readScope && block.inputs.writeScope)
              || !grant?.fragments.includes(child.uuid)) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '对象范围需要互斥配置、共享 RLS 事务及宿主批准的解析器和目标。', 403)
          if (block.inputs.writeScope && (grant as WriteScopeGrant).partition !== undefined && (grant as WriteScopeGrant).partition !== 'tenant') {
            throw mokelayError('RUNTIME_CAPABILITY_DENIED', '宿主对象写入分区类型无效。', 403)
          }
          const resolver = apis.get(scope.fragmentUuid) ?? await load(scope.fragmentUuid)
          if (!resolver.fragment || resolver.module !== api.module) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '对象范围解析器必须属于调用模块。', 403)
          const names = new Set(resolver.params.map(param => typeof param === 'string' ? param : param.key))
          if (Object.keys(scope.params).some(key => !names.has(key)) || resolver.params.some(param => typeof param === 'string' && !Object.hasOwn(scope.params, param))) throw mokelayError('FRAGMENT_PARAMETER_MISSING', '对象范围参数与契约不符。', 400)
          scopeResolverRoots.add(resolver.uuid)
          if (block.inputs.readScope) readScopeRoots.push({ uuid: child.uuid, grant })
          else writeScopeRoots.push({ uuid: child.uuid, grant: grant as WriteScopeGrant })
          await visit(resolver, [...stack, api.uuid, child.uuid], inTransaction, datasource, rlsActive)
        }
        const params = block.inputs.params ?? {}
        if (!params || Array.isArray(params) || typeof params !== 'object') throw mokelayError('FRAGMENT_PARAMETER_MISSING', 'Fragment params 必须为对象。', 400)
        const names = new Set(child.params.map(param => typeof param === 'string' ? param : param.key))
        for (const key of Object.keys(params)) if (!names.has(key)) throw mokelayError('FRAGMENT_PARAMETER_UNDECLARED', `Fragment 未声明参数：${key}`, 400)
        for (const param of child.params) if (typeof param === 'string' && !Object.hasOwn(params, param)) throw mokelayError('FRAGMENT_PARAMETER_MISSING', `Fragment 缺少参数：${param}`, 400)
        await visit(child, [...stack, api.uuid], inTransaction, datasource, rlsActive)
      }
    }
    checkedShapes.add(api.uuid)
  }
  await visit(root, [])
  function checkReadOnly(uuid: string, seen = new Set<string>(), grant?: ReadScopeGrant, proof = false) {
    if (seen.has(uuid)) return
    seen.add(uuid)
    for (const block of apis.get(uuid)!.blocks) {
      if (!('functionName' in block)) continue
      if (block.functionName === 'executeFragment' || block.functionName === 'for_each_controller') {
        if (block.inputs.routing || block.inputs.readScope || block.inputs.writeScope) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '路由解析不能嵌套路由切换。', 403)
        if (grant && block.functionName === 'executeFragment') assertReadScopeCapability(block.functionName, definitions[block.functionName], block.inputs, grant)
        checkReadOnly(String(block.inputs.fragmentUuid), seen, grant, proof)
      } else if (!('nodes' in block) && !['pure', 'read'].includes(blockEffect(block.functionName, definitions[block.functionName], block.inputs))) {
        throw mokelayError('RUNTIME_CAPABILITY_DENIED', '路由解析只能读取数据和执行纯计算。', 403)
      }
      if (proof && block.inputs.lock) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '对象范围证明只能无锁读取；业务锁须由调用者按顺序取得。', 403)
      if (grant && !('nodes' in block) && block.functionName !== 'executeFragment') assertReadScopeCapability(block.functionName, definitions[block.functionName], block.inputs, grant)
    }
  }
  for (const uuid of routingRoots) checkReadOnly(uuid)
  for (const uuid of scopeResolverRoots) checkReadOnly(uuid, new Set(), undefined, true)
  for (const { uuid, grant } of readScopeRoots) checkReadOnly(uuid, new Set(), grant)
  function checkWrites(uuid: string, grant: WriteScopeGrant, seen = new Set<string>()) {
    if (seen.has(uuid)) return
    seen.add(uuid)
    for (const block of apis.get(uuid)!.blocks) {
      if (!('functionName' in block)) continue
      if (!('nodes' in block)) assertWriteScopeCapability(block.functionName, definitions[block.functionName], block.inputs, grant)
      if (block.functionName === 'executeFragment' || block.functionName === 'for_each_controller') {
        if (block.inputs.routing || block.inputs.readScope || block.inputs.writeScope) throw mokelayError('RUNTIME_CAPABILITY_DENIED', '对象写入范围不能嵌套范围切换。', 403)
        checkWrites(String(block.inputs.fragmentUuid), grant, seen)
      }
    }
  }
  for (const { uuid, grant } of writeScopeRoots) checkWrites(uuid, grant)
  // Only the source digest is stable across invocations. Even on a cache
  // hit, visit every edge and enforce all current grants, scopes and limits.
  let digest = releaseDigests?.get(root.uuid)
  if (!digest) {
    digest = createHash('sha256').update(JSON.stringify([...apis].sort(([a], [b]) => a.localeCompare(b)))).digest('hex')
    releaseDigests?.set(root.uuid, digest)
  }
  return { apis, digest }
}
