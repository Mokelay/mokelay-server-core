import { assertJobReceiptPaths, jobReceiptSchema } from './job-receipt.js'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { blockDefinitions } from './blocks/index.js'
import { processorExecutors } from './processors/index.js'
import { blockEffect, preflightParsedEntry } from './orchestration-compiler.js'
import { createExecutionContext } from './execution-context.js'
import { compileJsonContract } from './json-contract.js'
import { mokelayError } from './mokelay-error.js'
import { parseApiJson, type ApiJson, type BlockDefinition, type OrchestrationHandlerOptions } from './orchestration-schema.js'

const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const moduleName = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const assetPath = z.string().regex(/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.json$/)
const auth = z.enum(['public', 'browser', 'session', 'service', 'staff'])
const asset = z.object({
  path: assetPath,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  kind: z.enum(['endpoint', 'fragment', 'websocket', 'job', 'contract']),
  uuid: identifier.optional(),
  module: moduleName,
}).strict()
export const applicationReleaseSchema = z.object({
  schemaVersion: z.literal(1),
  application: moduleName,
  releaseId: identifier,
  status: z.enum(['draft', 'published', 'withdrawn']),
  assets: z.array(asset).max(10000),
  /** Registered in-process roots. These never create HTTP routes. */
  internal: z.array(z.object({ name: z.string().regex(/^[a-z][a-z0-9_.-]{0,127}$/), module: moduleName, fragmentUuid: identifier, operatorPolicy: z.string().regex(/^[a-z][a-z0-9_.-]{0,99}$/).optional() }).strict()).max(1000).optional(),
  http: z.array(z.object({
    uuid: identifier, module: moduleName, method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
    path: z.string().startsWith('/').max(1024), auth,
    transport: z.enum(['json', 'protocol']),
    /** Host owns parsing, response format and exact redirect targets. */
    protocolPolicy: z.string().regex(/^[a-z][a-z0-9_.-]{0,99}$/).optional(),
    /** Names an independently host-approved TLS/signature policy. */
    servicePolicy: z.string().regex(/^[a-z][a-z0-9_.-]{0,99}$/).optional(),
    /** Names a host-registered workforce identity and live-revocation policy. */
    staffPolicy: z.string().regex(/^[a-z][a-z0-9_.-]{0,99}$/).optional(),
    /** Host adapters authenticate exactly one listed credential type. Omitted
     * session declarations retain Cookie semantics for existing releases. */
    credentialKinds: z.array(z.enum(['cookie', 'bearer'])).min(1).max(2)
      .refine(values => new Set(values).size === values.length, '凭据类型不能重复。').optional(),
    /** A browser credential-management endpoint may authenticate account cookies
     * in its DSL instead of promoting them to a current identity in the adapter. */
    accountContext: z.enum(['optional', 'deferred']).optional(),
    /** Adapter invokes only a separately registered internal routing root. */
    routing: z.object({ fragmentUuid: identifier, location: z.enum(['query', 'body']), parameter: identifier }).strict().optional(),
    errorMap: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,99}$/), z.string().regex(/^[A-Z][A-Z0-9_]{0,99}$/)).optional(),
    origin: z.object({ method: z.string(), path: z.string(), operationId: z.string() }).strict(),
  }).strict().refine(entry => (entry.transport === 'protocol') === (entry.protocolPolicy !== undefined), '协议入口必须登记宿主 protocolPolicy，JSON 入口不能声明它。')
    .refine(entry => (entry.auth === 'service') === (entry.servicePolicy !== undefined),
    '服务入口必须指定宿主批准的 servicePolicy，其他认证入口不能声明它。')
    .refine(entry => (entry.auth === 'staff') === (entry.staffPolicy !== undefined), '工作人员入口必须指定宿主批准的 staffPolicy。')
    .refine(entry => entry.accountContext === undefined || entry.auth === 'browser',
    'accountContext 仅用于浏览器认证入口；会话入口不能推迟身份验证。')
    .refine(entry => entry.credentialKinds === undefined || entry.auth === 'session', 'credentialKinds 仅用于会话认证入口。')).max(10000),
}).strict()
export type ApplicationRelease = z.infer<typeof applicationReleaseSchema>

export const websocketDefinitionSchema = z.object({
  schemaVersion: z.literal(1), module: moduleName,
  path: z.string().startsWith('/'), protocol: z.string().min(1),
  authenticateFragment: identifier,
  frames: z.array(z.object({
    type: z.string().min(1), direction: z.enum(['in', 'out', 'both']),
    contract: assetPath, fragmentUuid: identifier.optional(),
    persistent: z.boolean(),
  }).strict()).min(1),
  limits: z.object({ maxFrameBytes: z.number().int().positive(), maxBufferedBytes: z.number().int().positive(),
    authenticationTimeoutMs: z.number().int().positive() }).strict(),
}).strict()

export const jobDefinitionSchema = z.object({
  schemaVersion: z.literal(1), module: moduleName,
  kind: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/),
  fragmentUuid: identifier, inputContract: assetPath,
  /** Optional canonical domain-result receipt shared with another transport. */
  receipt: jobReceiptSchema.optional(),
  /** Resolve durable job authority read-only, repeated inside the final commit fence. */
  identityFragmentUuid: identifier.optional(),
  /** Read-only routing of a service-neutral, transaction-only child Job. */
  tenantRouting: z.object({ policy: z.string().regex(/^[a-z][a-z0-9_.-]{0,99}$/), fragmentUuid: identifier }).strict().optional(),
  /** Optional durable attempt reservation, fenced before external preparation. */
  reserveFragmentUuid: identifier.optional(),
  /** Network/CPU preparation executes outside the committing transaction. */
  prepareFragmentUuid: identifier.optional(),
  /** Optional result property containing {state:'success'|'retry', code?, delaySeconds?}. */
  outcomeField: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).optional(),
  trigger: z.enum(['event', 'command', 'scan']),
  /** Selects a separately host-approved process/database identity. */
  workerRole: moduleName.optional(),
  /** Persist one empty-payload scan per database-clock time bucket. */
  schedule: z.object({ intervalSeconds: z.number().int().min(1).max(86400) }).strict().optional(),
  retry: z.object({ maxAttempts: z.number().int().min(1).max(100), maxAgeSeconds: z.number().int().positive().optional() }).strict(),
  lease: z.object({ seconds: z.number().int().min(1).max(3600), renewSeconds: z.number().int().positive() }).strict(),
  budget: z.object({ timeoutMs: z.number().int().min(1).max(3600000),
    maxSteps: z.number().int().positive().max(100000), maxItems: z.number().int().positive().max(100000) }).strict()
    .default({ timeoutMs: 300000, maxSteps: 10000, maxItems: 1000 }),
}).strict().refine(v => v.lease.renewSeconds < v.lease.seconds, '续租间隔必须小于租约。')
  .refine(v => !v.receipt || Boolean(v.prepareFragmentUuid) || ![v.receipt.valuePath, v.receipt.resourceVersionPath].some(path => path?.split('.')[0] === 'prepared'), '准备结果回执必须登记准备 Fragment。')
  .refine(v => !v.tenantRouting || (!v.identityFragmentUuid && !v.prepareFragmentUuid && !v.reserveFragmentUuid
    && v.tenantRouting.fragmentUuid !== v.fragmentUuid), '租户路由仅用于独立、无账号身份和外部准备阶段的事务任务。')
  .refine(v => !v.identityFragmentUuid || ![v.fragmentUuid, v.prepareFragmentUuid, v.reserveFragmentUuid].includes(v.identityFragmentUuid),
    'Job 身份 Fragment 必须独立于其他执行阶段。')
  .refine(v => !v.schedule || v.trigger === 'scan', '周期调度仅用于 scan 任务。')
  .refine(v => !v.reserveFragmentUuid || Boolean(v.prepareFragmentUuid && v.reserveFragmentUuid !== v.prepareFragmentUuid && v.reserveFragmentUuid !== v.fragmentUuid),
    'Job 预留阶段需要独立的准备和提交 Fragment。')

export function assetDigest(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function invalid(message: string): never {
  throw mokelayError('APPLICATION_RELEASE_INVALID', message, 503)
}

/** A complete, detached snapshot. Runtime callers cannot mutate its cached definitions. */
export type ApplicationSnapshot = {
  readonly releaseId: string
  readonly digest: string
  readonly manifest: ApplicationRelease
  loadApiJson: (uuid: string) => Promise<ApiJson>
  readContract: (path: string) => unknown
  websocketDefinitions: () => z.infer<typeof websocketDefinitionSchema>[]
  jobDefinitions: () => z.infer<typeof jobDefinitionSchema>[]
}

// The marker is the exact loader function of a fully validated release. No
// property supplied by a DSL, request or custom loader can opt into this path.
type ReleaseLoader = ApplicationSnapshot['loadApiJson']
type ComponentShape = Pick<BlockDefinition,'inputSchema'|'preflightInputs'|'allowedOutputs'|'executor'|'effect'|'requiresDatasource'>
const validatedLoaders = new WeakMap<Function, {
  maxItems: number | undefined
  processors: string[]
  definitions: Array<[string,ComponentShape]>
}>()

export function hasValidatedReleaseShapes(load: (uuid: string) => Promise<unknown>,
  definitions: Readonly<Record<string, BlockDefinition>>, processors: ReadonlySet<string>,
  maxItems: number | undefined): load is ReleaseLoader {
  const shape = validatedLoaders.get(load)
  if (!shape || shape.maxItems !== maxItems || processors.size !== shape.processors.length ||
      shape.processors.some(name => !processors.has(name))) return false
  return shape.definitions.every(([name, previous]) => {
    const current = definitions[name]
    return !!current && current.inputSchema === previous.inputSchema && current.preflightInputs === previous.preflightInputs
      && current.executor === previous.executor && current.effect === previous.effect && current.requiresDatasource === previous.requiresDatasource
      && previous.allowedOutputs.length === current.allowedOutputs.length
      && previous.allowedOutputs.every((key,i) => key === current.allowedOutputs[i])
  })
}

/** The host supplies capability policy; a manifest never grants itself authority. */
export async function loadApplicationRelease(
  raw: unknown,
  readAsset: (path: string) => Promise<string | Uint8Array>,
  options: OrchestrationHandlerOptions,
): Promise<ApplicationSnapshot> {
  const parsed = applicationReleaseSchema.safeParse(raw)
  if (!parsed.success) invalid(`发布清单不符合规范：${parsed.error.issues[0]?.message}`)
  const manifest = parsed.data
  if (manifest.status !== 'published') invalid('发布未生效或已撤回。')
  if (!options.resolveCapabilities) invalid('宿主必须提供能力授权策略。')
  const paths = new Set<string>()
  const apis = new Map<string, ApiJson>()
  const contracts = new Map<string, unknown>()
  const sockets: z.infer<typeof websocketDefinitionSchema>[] = []
  const jobs: z.infer<typeof jobDefinitionSchema>[] = []
  let bytesRead = 0
  for (const entry of manifest.assets) {
    if (paths.has(entry.path) || entry.path.split('/').some(part => part === '..' || part === '.')) invalid('资产路径重复或无效。')
    paths.add(entry.path)
    const bytes = await readAsset(entry.path)
    bytesRead += Buffer.byteLength(bytes)
    if (bytesRead > 64 * 1024 * 1024) invalid('发布资产超过大小预算。')
    if (assetDigest(bytes) !== entry.sha256) invalid(`资产摘要不匹配：${entry.path}`)
    let value: unknown
    try { value = JSON.parse(typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8')) }
    catch { invalid(`资产不是有效 JSON：${entry.path}`) }
    if (entry.kind === 'endpoint' || entry.kind === 'fragment') {
      if (!entry.uuid || apis.has(entry.uuid)) invalid('API UUID 缺失或重复。')
      const api = parseApiJson(entry.uuid, value)
      if (api.schemaVersion !== 2 || api.module !== entry.module || Boolean(api.fragment) !== (entry.kind === 'fragment')) invalid('API 的版本、模块或类型与清单不一致。')
      apis.set(entry.uuid, api)
    } else if (entry.kind === 'contract') {
      compileJsonContract(value)
      contracts.set(entry.path, value)
    }
    else if (entry.kind === 'websocket') {
      const ws = websocketDefinitionSchema.safeParse(value)
      if (!ws.success || ws.data.module !== entry.module) invalid('WebSocket 配置无效。')
      sockets.push(ws.data)
    } else {
      const job = jobDefinitionSchema.safeParse(value)
      if (!job.success || job.data.module !== entry.module) invalid('Job 配置无效。')
      jobs.push(job.data)
    }
  }
  const routes = new Set<string>()
  const exposed = new Set<string>()
  for (const entry of manifest.http) {
    const api = apis.get(entry.uuid)
    if (!api || api.fragment || api.module !== entry.module || api.method !== entry.method) invalid('HTTP 入口与 API 配置不一致。')
    if (entry.transport === 'json' && (entry.path !== `/api/${manifest.application}/${entry.uuid}` || !['GET', 'POST'].includes(entry.method))) invalid('JSON 入口必须使用应用 UUID 地址及 GET/POST。')
    if (entry.routing && (entry.auth !== 'browser' || !manifest.internal?.some(root => root.fragmentUuid === entry.routing!.fragmentUuid && root.module === entry.module))) invalid('预认证路由必须指向本模块已登记的内部 Fragment。')
    const key = `${entry.method} ${entry.path}`
    if (routes.has(key) || exposed.has(entry.uuid)) invalid('HTTP 入口重复。')
    routes.add(key); exposed.add(entry.uuid)
  }
  for (const api of apis.values()) if (!api.fragment && !exposed.has(api.uuid)) invalid('Endpoint 缺少入口登记。')
  const requireFragment = (uuid: string, module: string) => {
    const api = apis.get(uuid)
    if (!api?.fragment || api.module !== module) invalid(`处理 Fragment 缺失或归属不匹配：${uuid}`)
    return api
  }
  const internalNames = new Set<string>()
  for (const entry of manifest.internal ?? []) {
    if (internalNames.has(entry.name)) invalid('内部入口名称重复。')
    internalNames.add(entry.name)
    if (entry.operatorPolicy) {
      const command = requireFragment(entry.fragmentUuid, entry.module)
      if (!command.transaction || command.transaction.mode === 'savepoint' || command.transaction.rls === false
        || (command.transaction.retries ?? 0) !== 0 || (command.transaction.isolationLevel ?? 'read committed') !== 'read committed') {
        invalid('维护入口必须使用启用 RLS、无自动重试的 READ COMMITTED 事务。')
      }
    }
    requireFragment(entry.fragmentUuid, entry.module)
  }
  const wsPaths = new Set<string>()
  for (const ws of sockets) {
    if (wsPaths.has(ws.path)) invalid('WebSocket 地址重复。')
    wsPaths.add(ws.path)
    requireFragment(ws.authenticateFragment, ws.module)
    const frames = new Set<string>()
    for (const frame of ws.frames) {
      if (frames.has(frame.type) || !contracts.has(frame.contract)) invalid('WS 帧重复或缺少契约。')
      frames.add(frame.type)
      if (frame.direction === 'out' && frame.fragmentUuid) invalid('出站帧不能登记入站处理器。')
      if (frame.direction !== 'out') {
        if (!frame.fragmentUuid) invalid('入站帧缺少处理器。')
        requireFragment(frame.fragmentUuid, ws.module)
      }
    }
  }
  const kinds = new Set<string>()
  for (const job of jobs) {
    if (kinds.has(job.kind) || !contracts.has(job.inputContract)) invalid('任务类型重复或缺少输入契约。')
    if (job.receipt && !contracts.has(job.receipt.contract)) invalid('任务回执缺少已发布的结果契约。')
    if (job.receipt) assertJobReceiptPaths(job.receipt, contracts.get(job.inputContract), job.prepareFragmentUuid ? requireFragment(job.prepareFragmentUuid, job.module).resultSchema : undefined)
    kinds.add(job.kind)
    if (job.schedule && !compileJsonContract(contracts.get(job.inputContract))({})) invalid('周期扫描任务必须接受空对象载荷。')
    const commit = requireFragment(job.fragmentUuid, job.module)
    if (job.tenantRouting) {
      const approved = options.workerTenantPolicies?.[job.tenantRouting.policy]
      if (!approved || approved.module !== job.module || approved.kind !== job.kind
        || approved.fragmentUuid !== job.tenantRouting.fragmentUuid || approved.commandFragmentUuid !== job.fragmentUuid) invalid('Job 租户路由缺少匹配的宿主授权。')
      const routing = requireFragment(job.tenantRouting.fragmentUuid, job.module)
      if (!routing.transaction || routing.transaction.mode === 'savepoint' || routing.transaction.rls === false
        || (routing.transaction.retries ?? 0) !== 0 || (routing.transaction.isolationLevel ?? 'read committed') !== 'read committed') {
        invalid('Job 租户路由必须使用启用 RLS、无自动重试的 READ COMMITTED 事务。')
      }
    }
    if (!commit.transaction || commit.transaction.mode === 'savepoint' || commit.transaction.rls === false
      || (commit.transaction.retries ?? 0) !== 0 || (commit.transaction.isolationLevel ?? 'read committed') !== 'read committed') {
      invalid('Job 提交 Fragment 必须使用启用 RLS、无自动重试的 READ COMMITTED 事务。')
    }
    if (job.prepareFragmentUuid) {
      if (requireFragment(job.prepareFragmentUuid, job.module).transaction) invalid('Job 准备 Fragment 不得声明外部调用事务。')
    }
    if (job.identityFragmentUuid) {
      const identity = requireFragment(job.identityFragmentUuid, job.module)
      if (!identity.transaction || identity.transaction.mode === 'savepoint' || identity.transaction.rls === false
        || (identity.transaction.retries ?? 0) !== 0 || (identity.transaction.isolationLevel ?? 'read committed') !== 'read committed') {
        invalid('Job 身份 Fragment 必须使用启用 RLS、无自动重试的 READ COMMITTED 事务。')
      }
    }
    if (job.reserveFragmentUuid) {
      const reserve = requireFragment(job.reserveFragmentUuid, job.module)
      if (!reserve.transaction || reserve.transaction.mode === 'savepoint' || reserve.transaction.rls === false
        || (reserve.transaction.retries ?? 0) !== 0 || (reserve.transaction.isolationLevel ?? 'read committed') !== 'read committed') {
        invalid('Job 预留 Fragment 必须使用启用 RLS、无自动重试的 READ COMMITTED 事务。')
      }
    }
  }
  const loadApiJson = async (uuid: string) => {
    const api = apis.get(uuid)
    if (!api) invalid(`发布没有登记依赖：${uuid}`)
    return structuredClone(api)
  }
  const definitions = { ...blockDefinitions, ...options.blockDefinitions }
  const context = createExecutionContext({ entrypoint: 'internal', releaseId: manifest.releaseId, deadline: Date.now() + 60_000 })
  const roots = new Set(manifest.http.map(entry => entry.uuid))
  for (const entry of manifest.internal ?? []) roots.add(entry.fragmentUuid)
  for (const job of jobs) { roots.add(job.fragmentUuid); if (job.tenantRouting) roots.add(job.tenantRouting.fragmentUuid); if (job.identityFragmentUuid) roots.add(job.identityFragmentUuid); if (job.prepareFragmentUuid) roots.add(job.prepareFragmentUuid); if (job.reserveFragmentUuid) roots.add(job.reserveFragmentUuid) }
  for (const ws of sockets) {
    roots.add(ws.authenticateFragment)
    for (const frame of ws.frames) if (frame.fragmentUuid) roots.add(frame.fragmentUuid)
  }
  if (!roots.size) invalid('发布必须包含可执行入口。')
  // Static shape checks can share work only inside one digest-checked
  // release with the same component definitions and collection budgets.
  // Each entry and phase still gets independent policy and scope validation.
  const releaseShapes = new Set<string>()
  const compiledApis = new Set<string>()
  for (const uuid of roots) {
    const operatorRoots = (manifest.internal ?? []).filter(root => root.fragmentUuid === uuid && root.operatorPolicy)
    const jobRoots = jobs.filter(job => [job.fragmentUuid, job.tenantRouting?.fragmentUuid, job.identityFragmentUuid, job.prepareFragmentUuid, job.reserveFragmentUuid].includes(uuid))
    const identifying = jobs.some(job => job.identityFragmentUuid === uuid || job.tenantRouting?.fragmentUuid === uuid)
    const routed = jobs.some(job => job.tenantRouting && job.fragmentUuid === uuid)
    const preparing = jobs.some(job => job.prepareFragmentUuid === uuid)
    const reservations = jobs.filter(job => job.reserveFragmentUuid === uuid)
    const protocolEntries = manifest.http.filter(entry => entry.uuid === uuid && entry.transport === 'protocol')
    const staffEntries = manifest.http.filter(entry => entry.uuid === uuid && entry.auth === 'staff')
    const serviceEntries = manifest.http.filter(entry => entry.uuid === uuid && entry.auth === 'service')
    if (reservations.length && (preparing || jobs.some(job => job.fragmentUuid === uuid))) invalid('Job 预留 Fragment 不能兼作准备或提交阶段。')
    if (identifying && (preparing || reservations.length || jobs.some(job => job.fragmentUuid === uuid))) invalid('Job 身份 Fragment 不能兼作其他执行阶段。')
    const rootOptions = identifying || preparing || reservations.length || routed ? { ...options, resolveCapabilities: (module: string, execution: typeof context) => {
      const policy = options.resolveCapabilities!(module, execution)
      return { ...policy,
        datasources: preparing || identifying ? Object.fromEntries(Object.entries(policy.datasources).map(([name, grant]) => [name, { ...grant, write: [], writeFunctions: [] }])) : policy.datasources,
        blocks: policy.blocks.filter(name => definitions[name] && !(identifying ? ['write', 'external', 'http'] : preparing ? ['write', 'http'] : ['external', 'http']).includes(blockEffect(name, definitions[name]!))) }
    } } : options
    const contexts = operatorRoots.length ? operatorRoots.map(root => createExecutionContext({ ...context, entrypoint: 'internal', databaseScope: { operator: 'jobs' }, operator: { id: 'preflight', policy: root.operatorPolicy! } })) : jobRoots.length ? jobRoots.map(job => createExecutionContext({ ...context, entrypoint: 'worker', databaseScope: { worker: true },
      job: { publicId: '00000000-0000-4000-8000-000000000001', token: '00000000-0000-4000-8000-000000000002', owner: 'preflight', kind: job.kind, workerRole: job.workerRole ?? 'default', attempt: 1,
        phase: job.identityFragmentUuid === uuid || job.tenantRouting?.fragmentUuid === uuid ? 'identity' : job.reserveFragmentUuid === uuid ? 'reserve' : job.prepareFragmentUuid === uuid ? 'prepare' : 'commit' } })) : serviceEntries.length ? serviceEntries.map(entry => createExecutionContext({ ...context, entrypoint: 'http', databaseScope: { service: 'mtls' },
      // Structural preflight only: these contexts are never executed or accepted as transport proofs.
      service: { id: 'preflight', authentication: 'mtls', binding: entry.servicePolicy!, providers: [] } })) : staffEntries.length ? staffEntries.map(() => createExecutionContext({ ...context, entrypoint: 'http', databaseScope: { staff: 'workforce' },
      staff: { issuer: 'https://preflight.invalid', subject: 'preflight', sessionId: 'preflight', tokenId: 'preflight', scopes: ['preflight'],
        authTime: new Date().toISOString(), mfaAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString() } })) : protocolEntries.length ? protocolEntries.flatMap(entry => entry.auth === 'session'
          // Structural identities model every registered session adapter. They
          // never execute or authorize a request, and carry no pre-auth scope.
          ? (entry.credentialKinds ?? ['cookie']).map(kind => createExecutionContext({ ...context, entrypoint: 'http', protocol: { binding: entry.protocolPolicy! },
            principal: { tenantId: '1', memberId: '2', accountId: '3', ...(kind === 'cookie' ? { sessionId: '5' } : {}), credentialKind: kind, clientKind: kind === 'cookie' ? 'web' : 'ios' },
            ...(kind === 'cookie' ? { browser: { id: '4', publicId: '00000000-0000-4000-8000-000000000004' } } : {}) }))
          : [createExecutionContext({ ...context, entrypoint: 'http', protocol: { binding: entry.protocolPolicy! }, databaseScope: { authFlow: 'pre_auth' } })]) : [context]
    for (const execution of contexts) {
      const checked = await preflightParsedEntry(uuid, releaseShapes, loadApiJson, definitions, new Set(Object.keys(processorExecutors)), rootOptions, execution)
      for (const id of checked) compiledApis.add(id)
    }
  }
  for (const uuid of apis.keys()) if (!compiledApis.has(uuid)) invalid(`发布包含不可达的配置：${uuid}`)
  // A custom component can carry mutable validation state. Only the built-in
  // registry qualifies for sharing immutable schema and template checks.
  if (!options.blockDefinitions && releaseShapes.size === apis.size) {
    validatedLoaders.set(loadApiJson, {
      maxItems: options.limits?.maxItems, processors: Object.keys(processorExecutors),
      definitions: Object.entries(definitions).map(([name, definition]) => [name, {
        inputSchema: definition.inputSchema, preflightInputs: definition.preflightInputs,
        executor: definition.executor, effect: definition.effect, requiresDatasource: definition.requiresDatasource,
        allowedOutputs: [...definition.allowedOutputs],
      }]),
    })
  }
  return Object.freeze({
    releaseId: manifest.releaseId, digest: assetDigest(JSON.stringify(manifest)),
    get manifest() { return structuredClone(manifest) }, loadApiJson,
    readContract: (path: string) => {
      if (!contracts.has(path)) invalid(`发布没有登记契约：${path}`)
      return structuredClone(contracts.get(path))
    },
    websocketDefinitions: () => structuredClone(sockets), jobDefinitions: () => structuredClone(jobs),
  })
}
