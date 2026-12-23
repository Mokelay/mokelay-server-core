import { isIP } from 'node:net'
import { randomUUID } from 'node:crypto'
import type { H3Event } from 'h3'
import { mokelayError } from './mokelay-error.js'

export type Principal = Readonly<{
  tenantId: string
  memberId?: string
  memberPublicId?: string
  accountId?: string
  accountPublicId?: string
  tenantPublicId?: string
  sessionId?: string
  sessionPublicId?: string
  sessionGeneration?: string
  credentialKind?: 'cookie' | 'bearer' | 'realtime'
  sessionFamilyId?: string
  realtimeProtocol?: string
  clientKind?: 'web' | 'ios' | 'android'
  deviceId?: string
  devicePublicId?: string
  accessTokenId?: string
  nativeClientId?: string | null
  authVersion?: string
  authLevel?: 'single' | 'mfa' | 'admin_mfa'
}>

/** A service has no implicit account, browser or tenant authority. */
export type ServiceIdentity = Readonly<{
  id: string
  authentication: 'mtls'
  binding: string
  providers: readonly string[]
  provider?: string
}>

/** Verified workforce proof; business roles are resolved by the owning DSL. */
export type StaffIdentity = Readonly<{
  issuer: string
  subject: string
  sessionId: string
  tokenId: string
  authTime: string
  mfaAt: string
  expiresAt: string
  scopes: readonly string[]
}>

export type ModuleErrorDefinition = Readonly<{ message: string, statusCode: number, detailsSchema?: Record<string, unknown> }>

/** Narrow read-only grant; the resolver and target are pinned by the host. */
export type ReadScopeGrant = Readonly<{
  fragments: readonly string[]
  blocks: readonly string[]
  datasources: Readonly<Record<string, Readonly<{ read: readonly string[], functions?: readonly string[] }>>>
}>

/** Explicit host grant for transactional owner writes without changing the actor. */
export type WriteScopeGrant = Readonly<{
  /** Host-only opt-in: a proof may select the caller's whole tenant partition. */
  partition?: 'tenant'
  fragments: readonly string[]
  blocks: readonly string[]
  datasources: Readonly<Record<string, Readonly<{
    read: readonly string[]
    write: readonly string[]
    /** Further narrows write for the named tables, in addition to the module grant. */
    writeBlocksByTable?: Readonly<Record<string, readonly string[]>>
    functions?: readonly string[]
    writeFunctions?: readonly string[]
  }>>>
}>

export type CapabilityPolicy = Readonly<{
  /** Reviewed assets that may carry full binary snapshots or large result
   * pages across an internal call. HTTP request validation is unaffected. */
  largeJsonContracts?: readonly string[]
  /** Public module errors approved by the host; DSL cannot invent public error codes. */
  errors?: Readonly<Record<string, ModuleErrorDefinition>>
  blocks: readonly string[]
  /** Modules this module is permitted to call, including itself. */
  modules: readonly string[]
  /** Allow one reviewed executeFragment edge without delegating its entire
   * target module. The caller module is the owner of this policy. Routing,
   * iteration and object scopes require their ordinary independent grants. */
  additionalFragmentCalls?: readonly Readonly<{
    callerUuid: string
    blockUuid: string
    module: string
    fragmentUuid: string
  }>[]
  /** Host-approved, read-only Fragments resolving a pre-auth, workforce or mTLS service RLS partition. */
  routingFragments?: readonly string[]
  readScopes?: Readonly<Record<string, ReadScopeGrant>>
  writeScopes?: Readonly<Record<string, WriteScopeGrant>>
  datasources: Readonly<Record<string, Readonly<{
    read: readonly string[]
    write: readonly string[]
    /** Only these mutation Blocks may write a listed table. An empty list
     * denies all mutations. Unlisted tables, reads and locks retain their grants. */
    writeBlocksByTable?: Readonly<Record<string, readonly string[]>>
    /** Approved read-only functions. */
    functions?: readonly string[]
    /** Approved database write primitives; never permitted in routing resolvers. */
    writeFunctions?: readonly string[]
    /** Defaults to true. Only hosts may permit a datasource without tenant RLS. */
    rls?: boolean
  }>>>
}>

/** Constructed by the host, never deserialized from DSL or client parameters. */
export type ExecutionContext = Readonly<{
  traceId: string
  entrypoint: 'http' | 'websocket' | 'worker' | 'internal'
  principal?: Principal
  /** Authenticated by the host TLS adapter; never accepted from request parameters. */
  service?: ServiceIdentity
  staff?: StaffIdentity
  /** Host-selected raw protocol binding; this is not authenticated identity. */
  protocol?: Readonly<{ binding: string }>
  /** Independently authenticated maintenance process; never an HTTP identity. */
  operator?: Readonly<{ id: string, policy: string }>
  /** Host-verified browser binding, distinct from an authenticated account. */
  browser?: Readonly<{ id: string, publicId: string }>
  /** Transport-verified peer address. Forwarded client headers are not accepted here. */
  requestSource?: Readonly<{ ip: string }>
  releaseId?: string
  deadline?: number
  signal?: AbortSignal
  /** Host-created lease evidence; never accepted from a request or job payload. */
  job?: Readonly<{ publicId: string, kind: string, owner: string, token: string, attempt: number, workerRole?: string, phase?: 'identity' | 'reserve' | 'prepare' | 'commit' }>
  /** Explicit privileged bootstrap scopes; no client-controlled GUCs. */
  databaseScope?: Readonly<{ authFlow?: 'pre_auth' | 'catalog_admin', worker?: boolean, service?: 'mtls', staff?: 'workforce', operator?: 'jobs', routingTenantId?: string, subject?: Readonly<{ tenantId: string, memberId?: string, partition?: 'tenant' }> }>
}>

export type ExecutionLimits = {
  maxPasswordHashes?: number
  maxSteps?: number
  maxDepth?: number
  maxItems?: number
  timeoutMs?: number
}

export function createExecutionContext(input: Partial<ExecutionContext> = {}): ExecutionContext {
  const requestedDeadline = input.deadline ?? Date.now() + 30_000
  const deadline = input.staff ? Math.min(requestedDeadline, Date.parse(input.staff.expiresAt), Date.parse(input.staff.mfaAt) + 300_000) : requestedDeadline
  if (!Number.isFinite(deadline)) throw mokelayError('RUNTIME_CONTEXT_INVALID', 'deadline 必须是有效时间。', 400)
  if (input.principal && !/^[1-9]\d*$/.test(input.principal.tenantId)) {
    throw mokelayError('RUNTIME_CONTEXT_INVALID', 'tenantId 必须为正整数文本。', 400)
  }
  const principal = input.principal
  if (principal?.credentialKind === 'realtime') {
    const positive = (value?: string) => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
    const uuid = (value?: string) => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
    if (input.entrypoint !== 'websocket' || input.browser || input.staff || input.service || input.job || input.operator || input.protocol
        || input.databaseScope?.authFlow || input.databaseScope?.worker || input.databaseScope?.routingTenantId
        || input.databaseScope?.operator || input.databaseScope?.staff || input.databaseScope?.service || principal.accessTokenId
        || ![principal.tenantId, principal.memberId, principal.accountId, principal.sessionId, principal.authVersion,
          principal.deviceId, principal.sessionGeneration].every(positive)
        || ![principal.sessionFamilyId, principal.devicePublicId, principal.sessionPublicId].every(uuid)
        || typeof principal.realtimeProtocol !== 'string' || !/^[a-zA-Z0-9_.-]{1,100}$/.test(principal.realtimeProtocol)
        || (principal.clientKind === 'web' ? principal.nativeClientId != null
          : !['ios','android'].includes(principal.clientKind ?? '') || typeof principal.nativeClientId !== 'string'
            || !principal.nativeClientId || principal.nativeClientId.length > 100)) {
      throw mokelayError('RUNTIME_CONTEXT_INVALID', '实时身份必须由 WebSocket 宿主绑定当前会话、设备和协议。', 403)
    }
  } else if (principal?.sessionFamilyId !== undefined || principal?.realtimeProtocol !== undefined) {
    throw mokelayError('RUNTIME_CONTEXT_INVALID', '实时绑定不能混用其他凭据。', 403)
  }
  if (input.databaseScope?.routingTenantId && (!/^[1-9]\d*$/.test(input.databaseScope.routingTenantId) || (input.databaseScope.authFlow !== 'pre_auth' && input.databaseScope.staff !== 'workforce' && !(input.databaseScope.service === 'mtls' && input.service?.authentication === 'mtls')))) {
    throw mokelayError('RUNTIME_CONTEXT_INVALID', '租户路由仅用于宿主验证的预认证、工作人员或双向 TLS 服务分区。', 400)
  }
  if (input.databaseScope?.subject && (!input.principal?.memberId || input.service || input.staff || input.job || input.operator
      || input.databaseScope.authFlow || input.databaseScope.worker || input.databaseScope.routingTenantId
      || input.databaseScope.service || input.databaseScope.staff || input.databaseScope.operator
      || !/^[1-9]\d*$/.test(input.databaseScope.subject.tenantId)
      || (input.databaseScope.subject.partition === 'tenant'
        ? Object.keys(input.databaseScope.subject).sort().join(',') !== 'partition,tenantId' || input.databaseScope.subject.tenantId !== input.principal.tenantId
        : Object.keys(input.databaseScope.subject).sort().join(',') !== 'memberId,tenantId' || !/^[1-9]\d*$/.test(input.databaseScope.subject.memberId ?? '')))) {
    throw mokelayError('RUNTIME_CONTEXT_INVALID', '对象范围必须保留已认证调用者并使用有效内部身份。', 403)
  }
  if (input.browser && (!/^[1-9]\d*$/.test(input.browser.id) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.browser.publicId))) {
    throw mokelayError('RUNTIME_CONTEXT_INVALID', '浏览器上下文无效。', 400)
  }
  if (input.service) {
    const identifier = /^[a-z][a-z0-9_.-]{0,99}$/
    const service = input.service
    if (service.authentication !== 'mtls' || !identifier.test(service.id) || !identifier.test(service.binding)
      || !Array.isArray(service.providers) || service.providers.length > 128
      || service.providers.some(provider => typeof provider !== 'string' || !identifier.test(provider))
      || new Set(service.providers).size !== service.providers.length
      || (service.provider !== undefined && !service.providers.includes(service.provider))
      || input.principal || input.browser || input.staff || input.job || input.databaseScope?.authFlow || input.databaseScope?.staff
      || input.databaseScope?.worker
      || input.databaseScope?.service !== 'mtls') {
      throw mokelayError('RUNTIME_CONTEXT_INVALID', '服务身份不能混用账号、浏览器或 Worker 权限。', 400)
    }
  }
  if (input.staff) {
    const staff = input.staff
    const identifier = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 255 && !/[\u0000-\u0020\u007f]/.test(value)
    const times = [staff.authTime, staff.mfaAt, staff.expiresAt].map(value => typeof value === 'string' ? Date.parse(value) : NaN)
    if (!identifier(staff.issuer) || !staff.issuer.startsWith('https://') || !identifier(staff.subject)
      || !identifier(staff.sessionId) || !identifier(staff.tokenId) || times.some(value => !Number.isFinite(value))
      || times[0]! > times[1]! || times[1]! >= times[2]!
      || !Array.isArray(staff.scopes) || !staff.scopes.length || staff.scopes.length > 32
      || staff.scopes.some(value => typeof value !== 'string' || !/^[a-z][a-z0-9_.:-]{0,99}$/.test(value))
      || new Set(staff.scopes).size !== staff.scopes.length || input.databaseScope?.staff !== 'workforce'
      || input.principal || input.browser || input.service || input.job || input.databaseScope?.worker
      || input.databaseScope?.service || input.databaseScope?.authFlow) {
      throw mokelayError('RUNTIME_CONTEXT_INVALID', '工作人员身份必须来自独立宿主验证，不能混用账号、浏览器、服务或 Worker 权限。', 400)
    }
  } else if (input.databaseScope?.staff) {
    throw mokelayError('RUNTIME_CONTEXT_INVALID', '工作人员范围缺少可信身份。', 400)
  }
  if (input.protocol && (input.entrypoint !== 'http' || !/^[a-z][a-z0-9_.-]{0,99}$/.test(input.protocol.binding) || input.staff || input.service || input.job || input.databaseScope?.worker)) throw mokelayError('RUNTIME_CONTEXT_INVALID', '协议入口不能混用工作人员、服务或任务身份。', 400)
  if (input.operator) {
    if (input.entrypoint !== 'internal' || input.databaseScope?.operator !== 'jobs'
      || !/^[A-Za-z_][A-Za-z0-9_$.-]{0,62}$/.test(input.operator.id) || !/^[a-z][a-z0-9_.-]{0,99}$/.test(input.operator.policy)
      || input.principal || input.browser || input.service || input.staff || input.protocol || input.job
      || input.databaseScope?.authFlow || input.databaseScope?.worker || input.databaseScope?.service || input.databaseScope?.staff || input.databaseScope?.routingTenantId) {
      throw mokelayError('RUNTIME_CONTEXT_INVALID', '维护身份仅可用于宿主验证的独立内部入口。', 400)
    }
  } else if (input.databaseScope?.operator) throw mokelayError('RUNTIME_CONTEXT_INVALID', '维护范围缺少可信身份。', 400)
  if (input.requestSource && !isIP(input.requestSource.ip)) throw mokelayError('RUNTIME_CONTEXT_INVALID', '请求来源地址无效。', 400)
  if (input.job?.workerRole && (input.entrypoint !== 'worker' || !input.databaseScope?.worker || !/^[a-z][a-z0-9_-]{0,63}$/.test(input.job.workerRole))) throw mokelayError('RUNTIME_CONTEXT_INVALID', '任务角色必须来自 Worker 宿主。', 400)
  return Object.freeze({
    ...input, traceId: input.traceId ?? randomUUID(), entrypoint: input.entrypoint ?? 'internal', deadline,
    principal: input.principal ? Object.freeze({ ...input.principal }) : undefined,
    service: input.service ? Object.freeze({ ...input.service, providers: Object.freeze([...input.service.providers]) }) : undefined,
    staff: input.staff ? Object.freeze({ ...input.staff, scopes: Object.freeze([...input.staff.scopes]) }) : undefined,
    operator: input.operator ? Object.freeze({ ...input.operator }) : undefined,
    protocol: input.protocol ? Object.freeze({ ...input.protocol }) : undefined,
    requestSource: input.requestSource ? Object.freeze({ ...input.requestSource }) : undefined,
    browser: input.browser ? Object.freeze({ ...input.browser }) : undefined,
    databaseScope: input.databaseScope ? Object.freeze({ ...input.databaseScope, ...(input.databaseScope.subject ? { subject: Object.freeze({ ...input.databaseScope.subject }) } : {}) }) : undefined,
    job: input.job ? Object.freeze({ ...input.job }) : undefined,
  })
}

export function assertExecutionActive(context: ExecutionContext) {
  if (context.staff && (Date.now() >= Date.parse(context.staff.expiresAt) || Date.now() >= Date.parse(context.staff.mfaAt) + 300_000)) throw mokelayError('RUNTIME_CONTEXT_INVALID', '工作人员身份或新鲜 MFA 已到期。', 401)
  if (context.signal?.aborted) throw mokelayError('RUNTIME_CANCELLED', '执行已取消。', 499)
  if (context.deadline !== undefined && Date.now() >= context.deadline) {
    throw mokelayError('RUNTIME_DEADLINE_EXCEEDED', '执行超过时间预算。', 504)
  }
}

export function requireHttpEvent(event: H3Event | undefined): H3Event {
  if (!event) throw mokelayError('RUNTIME_TRANSPORT_REQUIRED', '此组件需要 HTTP 传输上下文或宿主适配器。', 400)
  return event
}
