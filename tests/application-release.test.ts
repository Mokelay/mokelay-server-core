import { describe, expect, it, vi } from 'vitest'
import { assetDigest, loadApplicationRelease, applicationReleaseSchema, type ApplicationRelease } from '../src/utils/application-release.js'

const policy = () => ({ blocks: ['executeFragment', 'assert'], modules: ['auth'], datasources: { Lark: { read: [], write: [] } } })

it('pins a typed Job receipt contract and rejects missing or optional selection paths before execution', async () => {
  const f = fixture()
  f.manifest.http = []
  f.manifest.assets = []
  const put = (path: string, value: unknown, kind: 'fragment' | 'job' | 'contract', uuid?: string) => {
    f.files[path] = JSON.stringify(value)
    f.manifest.assets = f.manifest.assets.filter(asset => asset.path !== path)
    f.manifest.assets.push({ path, kind, module: 'auth', sha256: assetDigest(f.files[path]!), ...(uuid ? { uuid } : {}) })
  }
  const result = { type: 'object', required: ['status'], additionalProperties: false, properties: { status: { enum: ['clean', 'rejected'] } } }
  const fragment = { schemaVersion: 2, module: 'auth', fragment: true, params: ['payload'],
    blocks: [{ uuid: 'starter', nextBlock: null }], response: { result: { status: 'clean' } },
    resultSchema: { type: 'object', required: ['result'], additionalProperties: false, properties: { result } } }
  put('apis/fragment/commit.json', { ...fragment, uuid: 'auth__commit', params: ['payload','prepared'], transaction: { datasource: 'Lark', retries: 0 } }, 'fragment', 'auth__commit')
  put('apis/fragment/prepare.json', { ...fragment, uuid: 'auth__prepare' }, 'fragment', 'auth__prepare')
  put('contracts/payload.json', { type: 'object', required: ['version'], additionalProperties: false, properties: { version: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' } } }, 'contract')
  const job = { schemaVersion: 1, module: 'auth', kind: 'auth.receipt', fragmentUuid: 'auth__commit', prepareFragmentUuid: 'auth__prepare',
    inputContract: 'contracts/payload.json', trigger: 'command', retry: { maxAttempts: 2 }, lease: { seconds: 60, renewSeconds: 20 },
    receipt: { valuePath: 'prepared.result', contract: 'contracts/result.json', resourceVersionPath: 'payload.version' } }
  put('jobs/receipt.json', job, 'job')
  await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow('回执缺少')
  put('contracts/result.json', result, 'contract')
  const snapshot = await loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })
  expect(snapshot.jobDefinitions()[0]!.receipt).toEqual(job.receipt)
  f.files['contracts/result.json'] = '{}'
  expect(snapshot.readContract(job.receipt.contract)).toEqual(result)
  put('contracts/result.json', result, 'contract')
  for (const valuePath of ['prepared.unknown', 'payload.unknown']) {
    put('jobs/receipt.json', { ...job, receipt: { ...job.receipt, valuePath } }, 'job')
    await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow('必填对象字段')
  }
  put('jobs/receipt.json', job, 'job')
  put('apis/fragment/prepare.json', { ...fragment, uuid: 'auth__prepare', resultSchema: { ...fragment.resultSchema, required: [] } }, 'fragment', 'auth__prepare')
  await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow('必填对象字段')
  put('apis/fragment/prepare.json', { ...fragment, uuid: 'auth__prepare', resultSchema: undefined }, 'fragment', 'auth__prepare')
  await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow('来源结果契约')
})
function fixture() {
  const files: Record<string, string> = {
    'apis/entry.json': JSON.stringify({ schemaVersion: 2, uuid: 'entry', module: 'auth', method: 'GET',
      blocks: [{ uuid: 'starter', nextBlock: 'call' }, { uuid: 'call', functionName: 'executeFragment',
        inputs: { fragmentUuid: 'auth__read', params: {} }, outputs: ['result'], nextBlock: null }],
      response: { value: { template: '{{blocks.call.outputs.result.value}}' } } }),
    'apis/fragment/auth__read.json': JSON.stringify({ schemaVersion: 2, uuid: 'auth__read', module: 'auth',
      fragment: true, params: [], blocks: [{ uuid: 'starter', nextBlock: null }], response: { value: 42 } }),
  }
  const manifest: ApplicationRelease = { schemaVersion: 1, application: 'sample', releaseId: 'v1', status: 'published',
    assets: Object.entries(files).map(([path, value]) => ({ path, sha256: assetDigest(value), module: 'auth',
      kind: path.includes('/fragment/') ? 'fragment' : 'endpoint', uuid: path.includes('/fragment/') ? 'auth__read' : 'entry' })),
    http: [{ uuid: 'entry', module: 'auth', method: 'GET', path: '/api/sample/entry', auth: 'public', transport: 'json',
      origin: { method: 'GET', path: '/original', operationId: 'read' } }],
  }
  const read = vi.fn(async (path: string) => files[path]!)
  return { manifest, files, read }
}

describe('immutable application releases', () => {
  it('pins all dependencies and returns detached copies', async () => {
    const f = fixture()
    const snapshot = await loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })
    f.files['apis/fragment/auth__read.json'] = '{}'
    const loaded = await snapshot.loadApiJson('auth__read')
    loaded.module = 'attacker'
    snapshot.manifest.http.length = 0
    expect((await snapshot.loadApiJson('auth__read')).module).toBe('auth')
    expect(snapshot.manifest.http).toHaveLength(1)
    expect(f.read).toHaveBeenCalledTimes(2)
    await expect(snapshot.loadApiJson('not_in_release')).rejects.toMatchObject({ data: { code: 'APPLICATION_RELEASE_INVALID' } })
  })

  it.each(['draft', 'withdrawn'] as const)('rejects %s before reading assets', async status => {
    const f = fixture(); f.manifest.status = status
    await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow()
    expect(f.read).not.toHaveBeenCalled()
  })

  it('rejects a stale object even if its JSON remains valid', async () => {
    const f = fixture(); f.files['apis/fragment/auth__read.json'] = f.files['apis/fragment/auth__read.json']!.replace('42', '43')
    await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow('摘要')
  })

  it('does not allow a manifest to authorize itself', async () => {
    const f = fixture()
    await expect(loadApplicationRelease(f.manifest, f.read, {})).rejects.toThrow('宿主')
    await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: () => ({ ...policy(), blocks: [] }) })).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
  })

  it('rejects missing dependencies, mismatched owners and duplicate routes', async () => {
    const f = fixture(); f.manifest.assets.pop()
    await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow('依赖')
    const g = fixture(); g.manifest.assets[0]!.module = 'other'
    await expect(loadApplicationRelease(g.manifest, g.read, { resolveCapabilities: policy })).rejects.toThrow('不一致')
    const h = fixture(); h.manifest.http.push(h.manifest.http[0]!)
    await expect(loadApplicationRelease(h.manifest, h.read, { resolveCapabilities: policy })).rejects.toThrow('重复')
  })

  it('does not expose a fragment as an HTTP endpoint', async () => {
    const f = fixture(); f.manifest.http[0]!.uuid = 'auth__read'
    await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow('HTTP')
  })

  it('preflights job-only handlers and refuses missing contracts', async () => {
    const f = fixture()
    f.manifest.http = []; f.manifest.assets.shift()
    const job = { schemaVersion: 1, module: 'auth', kind: 'auth.test', fragmentUuid: 'auth__read',
      inputContract: 'contracts/payload.json', trigger: 'command', retry: { maxAttempts: 5 }, lease: { seconds: 60, renewSeconds: 20 } }
    f.files['jobs/auth.test.json'] = JSON.stringify(job)
    f.manifest.assets.push({ path: 'jobs/auth.test.json', sha256: assetDigest(f.files['jobs/auth.test.json']!), module: 'auth', kind: 'job' })
    await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow('契约')
    f.files['contracts/payload.json'] = '{"type":"object"}'
    f.manifest.assets.push({ path: 'contracts/payload.json', sha256: assetDigest(f.files['contracts/payload.json']!), module: 'auth', kind: 'contract' })
    await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow('事务')
    const fragment = JSON.parse(f.files['apis/fragment/auth__read.json']!)
    fragment.transaction = { datasource: 'Lark', isolationLevel: 'read committed', retries: 0 }
    f.files['apis/fragment/auth__read.json'] = JSON.stringify(fragment)
    f.manifest.assets[0]!.sha256 = assetDigest(f.files['apis/fragment/auth__read.json']!)
    const snapshot = await loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })
    expect(snapshot.jobDefinitions()[0]!.kind).toBe('auth.test')
  })
})

 it('preflights internal-only roots without adding public routes', async () => {
   const f = fixture()
   f.manifest.http = []
   f.manifest.assets = f.manifest.assets.filter(asset => asset.kind === 'fragment')
   f.manifest.internal = [{ name: 'auth.identity', module: 'auth', fragmentUuid: 'auth__read' }]
   const snapshot = await loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })
   expect(snapshot.manifest.http).toEqual([])
   expect((await snapshot.loadApiJson('auth__read')).fragment).toBe(true)
   f.manifest.internal.push(f.manifest.internal[0]!)
   await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow('内部入口名称重复')
 })

// A deferred account credential is not a trusted identity. Only a browser-bound
// entry may opt in; ordinary session and public routes cannot weaken their auth.
it('allows deferred account-cookie handling only on browser-bound entries', async () => {
  for (const auth of ['public', 'session', 'service'] as const) {
    const f = fixture(); f.manifest.http[0]!.auth = auth; f.manifest.http[0]!.accountContext = 'deferred'
    await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow()
    expect(f.read).not.toHaveBeenCalled()
  }
  const f = fixture(); f.manifest.http[0]!.auth = 'browser'; f.manifest.http[0]!.accountContext = 'deferred'
  const release = await loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })
  expect(release.manifest.http[0]!.accountContext).toBe('deferred')
})

it('preflights secure cookie templates while requiring exactly one expiry mechanism', async () => {
  for (const expiration of [{ maxAge: 60 }, { expires: { template: '{{request.header.deadline}}' } }]) {
    const f = fixture(), path = 'apis/entry.json'
    const entry = JSON.parse(f.files[path]!)
    entry.request = { header: ['secret', 'deadline'], query: [], body: [] }
    entry.blocks = [{ uuid: 'starter', nextBlock: 'cookie' }, { uuid: 'cookie', functionName: 'setCookie',
      inputs: { name: '__Host-test', value: { template: '{{request.header.secret}}' }, ...expiration }, outputs: [], nextBlock: null }]
    entry.response = { set: true }
    f.files[path] = JSON.stringify(entry); f.manifest.assets = [{ ...f.manifest.assets[0]!, sha256: assetDigest(f.files[path]!) }]
    const resolveCapabilities = () => ({ ...policy(), blocks: ['setCookie'] })
    await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities })).resolves.toBeDefined()
    for (const invalid of [{}, { maxAge: 60, expires: '2026-12-31T00:00:00Z' }]) {
      entry.blocks[1].inputs = { name: '__Host-test', value: { template: '{{request.header.secret}}' }, ...invalid }
      f.files[path] = JSON.stringify(entry); f.manifest.assets[0]!.sha256 = assetDigest(f.files[path]!)
      await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities })).rejects.toMatchObject({ data: { code: 'API_JSON_INVALID_SCHEMA' } })
    }
  }
})

it('requires explicit nonduplicate session credential kinds while preserving existing cookie releases',()=>{
 const f=fixture(),entry=f.manifest.http[0]!
 entry.auth='session'
 expect(applicationReleaseSchema.parse(f.manifest).http[0]!.credentialKinds).toBeUndefined()
 entry.credentialKinds=['bearer'];expect(applicationReleaseSchema.parse(f.manifest).http[0]!.credentialKinds).toEqual(['bearer'])
 entry.credentialKinds=['cookie','bearer'];expect(applicationReleaseSchema.safeParse(f.manifest).success).toBe(true)
 entry.credentialKinds=['bearer','bearer'];expect(applicationReleaseSchema.safeParse(f.manifest).success).toBe(false)
 entry.credentialKinds=['bearer'];entry.auth='public';expect(applicationReleaseSchema.safeParse(f.manifest).success).toBe(false)
 entry.auth='browser';expect(applicationReleaseSchema.safeParse(f.manifest).success).toBe(false)
})

it('preflights an explicit fenced reservation with its host phase and rejects nontransactional or external reservation effects', async () => {
  const f = fixture()
  const commit = JSON.parse(f.files['apis/fragment/auth__read.json']!)
  commit.transaction = { datasource: 'Lark', retries: 0 }
  f.files['apis/fragment/auth__read.json'] = JSON.stringify(commit)
  f.manifest.assets[1]!.sha256 = assetDigest(f.files['apis/fragment/auth__read.json']!)
  const reserve = { ...commit, uuid: 'auth__reserve' }
  const prepare = { ...commit, uuid: 'auth__prepare', transaction: undefined }
  const add = (path: string, value: unknown, kind: 'fragment' | 'contract' | 'job', uuid?: string) => {
    f.files[path] = JSON.stringify(value)
    f.manifest.assets.push({ path, kind, module: 'auth', sha256: assetDigest(f.files[path]!), ...(uuid ? { uuid } : {}) })
  }
  const replace = (path: string, value: unknown) => {
    f.files[path] = JSON.stringify(value)
    f.manifest.assets.find(asset => asset.path === path)!.sha256 = assetDigest(f.files[path]!)
  }
  add('apis/fragment/auth__reserve.json', reserve, 'fragment', reserve.uuid)
  add('apis/fragment/auth__prepare.json', prepare, 'fragment', prepare.uuid)
  add('contracts/payload.json', { type: 'object' }, 'contract')
  add('jobs/auth.test.json', { schemaVersion: 1, module: 'auth', kind: 'auth.test', fragmentUuid: commit.uuid,
    reserveFragmentUuid: reserve.uuid, prepareFragmentUuid: prepare.uuid, inputContract: 'contracts/payload.json',
    trigger: 'command', retry: { maxAttempts: 5 }, lease: { seconds: 60, renewSeconds: 20 } }, 'job')
  const phases: string[] = []
  const options = { resolveCapabilities: (_module: string, context: import('../src/utils/execution-context.js').ExecutionContext) => {
    if (context.job?.phase) phases.push(context.job.phase)
    return { ...policy(), blocks: [...policy().blocks, 'httpRequest'] }
  } }
  expect((await loadApplicationRelease(f.manifest, f.read, options)).jobDefinitions()[0]!.reserveFragmentUuid).toBe(reserve.uuid)
  // An executable node makes the host's reservation policy observable in preflight.
  replace('apis/fragment/auth__reserve.json', { ...reserve, blocks: [{ uuid: 'starter', nextBlock: 'guard' },
    { uuid: 'guard', functionName: 'assert', inputs: { condition: true, code: 'BLOCK_UNIQUE_CONFLICT', message: 'reserved' }, nextBlock: null }] })
  await loadApplicationRelease(f.manifest, f.read, options)
  expect(phases).toContain('reserve')
  replace('apis/fragment/auth__reserve.json', { ...reserve, transaction: undefined })
  await expect(loadApplicationRelease(f.manifest, f.read, options)).rejects.toThrow('预留')
  replace('apis/fragment/auth__reserve.json', { ...reserve, blocks: [{ uuid: 'starter', nextBlock: 'network' },
    { uuid: 'network', functionName: 'httpRequest', inputs: { targetRef: 'approved' }, outputs: ['data'], nextBlock: null }] })
  await expect(loadApplicationRelease(f.manifest, f.read, options)).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
})


it('preflights service dependency closures under the service capability policy before admitting a release', async () => {
  const f = fixture(); f.manifest.http[0]!.auth = 'service'; f.manifest.http[0]!.servicePolicy = 'sample.receipt'
  const observed: string[] = []
  const options = { resolveCapabilities: (module: string, context: import('../src/utils/execution-context.js').ExecutionContext) => {
    if (context.service) {
      observed.push(module)
      expect(context).toMatchObject({ entrypoint: 'http', databaseScope: { service: 'mtls' }, service: { binding: 'sample.receipt', providers: [] } })
      expect(context.principal).toBeUndefined(); expect(context.browser).toBeUndefined()
    }
    return { ...policy(), blocks: context.service ? [] : policy().blocks }
  } }
  await expect(loadApplicationRelease(f.manifest, f.read, options)).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
  expect(observed).toContain('auth')
})

it('preflights raw protocol dependencies with their host binding and no browser or account',async()=>{
 const f=fixture(),entry=f.manifest.http[0]!
 entry.transport='protocol';entry.protocolPolicy='sample.callback'
 let observed=false
 await expect(loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:(_module,context)=>{
  if(context.protocol){observed=true;expect(context).toMatchObject({entrypoint:'http',protocol:{binding:'sample.callback'},databaseScope:{authFlow:'pre_auth'}});expect(context.browser).toBeUndefined();expect(context.principal).toBeUndefined()}
  return{...policy(),blocks:context.protocol?[]:policy().blocks}
 }})).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
 expect(observed).toBe(true)
 delete entry.protocolPolicy;expect(applicationReleaseSchema.safeParse(f.manifest).success).toBe(false)
 entry.transport='json';entry.protocolPolicy='sample.callback';expect(applicationReleaseSchema.safeParse(f.manifest).success).toBe(false)
})

it('preflights session protocols under each registered credential without bootstrap privileges',async()=>{
 const f=fixture(),entry=f.manifest.http[0]!
 entry.transport='protocol';entry.protocolPolicy='sample.download';entry.auth='session';entry.credentialKinds=['cookie','bearer']
 const observed=new Set<string>()
 await loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:(_module,context)=>{
  if(context.protocol){
   expect(context.entrypoint).toBe('http');expect(context.databaseScope).toBeUndefined()
   expect(context.principal).toMatchObject({tenantId:'1',memberId:'2',accountId:'3'})
   const kind=context.principal!.credentialKind!;observed.add(kind)
   if(kind==='cookie')expect(context.browser).toBeDefined();else expect(context.browser).toBeUndefined()
  }
  return policy()
 }})
 expect([...observed].sort()).toEqual(['bearer','cookie'])
 await expect(loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:(_module,context)=>({...policy(),blocks:context.principal?.credentialKind==='bearer'?[]:policy().blocks})})).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}})
})

it('preflights every scheduled job phase under its host role and rejects nonempty scan contracts',async()=>{
  const f=fixture(); f.manifest.http=[]; f.manifest.assets.shift()
  const fragment=JSON.parse(f.files['apis/fragment/auth__read.json']!);fragment.transaction={datasource:'Lark',retries:0}
  f.files['apis/fragment/auth__read.json']=JSON.stringify(fragment);f.manifest.assets[0]!.sha256=assetDigest(f.files['apis/fragment/auth__read.json']!)
  const definition={schemaVersion:1,module:'auth',kind:'auth.retention',workerRole:'maintenance',fragmentUuid:'auth__read',inputContract:'contracts/scan.json',trigger:'scan',schedule:{intervalSeconds:60},retry:{maxAttempts:5},lease:{seconds:60,renewSeconds:20}}
  function add(path:string,kind:'job'|'contract',value:unknown){f.files[path]=JSON.stringify(value);f.manifest.assets=f.manifest.assets.filter(a=>a.path!==path);f.manifest.assets.push({path,kind,module:'auth',sha256:assetDigest(f.files[path]!)})}
  add('jobs/scan.json','job',definition);add('contracts/scan.json','contract',{type:'object',required:['secret']})
  await expect(loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:policy})).rejects.toThrow('空对象')
  add('contracts/scan.json','contract',{type:'object',additionalProperties:false})
  const contexts:unknown[]=[]
  await loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:(_module,context)=>{contexts.push(context.job);expect(context.entrypoint).toBe('worker');expect(context.databaseScope?.worker).toBe(true);return policy()}})
  expect(contexts).toContainEqual(expect.objectContaining({kind:'auth.retention',workerRole:'maintenance',phase:'commit'}))
  add('jobs/scan.json','job',{...definition,trigger:'command'})
  await expect(loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:policy})).rejects.toThrow()
})

it('preflights an operator-only root with host identity and rejects unsafe transaction policies', async () => {
 const f = fixture(), path = 'apis/fragment/auth__read.json'
 f.manifest.http = []; f.manifest.assets = f.manifest.assets.filter(asset => asset.kind === 'fragment')
 f.manifest.internal = [{ name: 'jobs.retry', module: 'auth', fragmentUuid: 'auth__read', operatorPolicy: 'jobs.retry' }]
 const fragment = JSON.parse(f.files[path]!)
 fragment.response = { actor: { template: '{{operator.id}}' } }
 const update = (transaction?: unknown) => { f.files[path] = JSON.stringify({ ...fragment, transaction }); f.manifest.assets[0]!.sha256 = assetDigest(f.files[path]!) }
 for (const transaction of [undefined, { datasource: 'Lark', rls: false }, { datasource: 'Lark', retries: 1 }, { datasource: 'Lark', isolationLevel: 'serializable' }, { datasource: 'Lark', mode: 'savepoint' }]) {
  update(transaction)
  await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })).rejects.toThrow()
 }
 update({ datasource: 'Lark', isolationLevel: 'read committed', retries: 0 })
 const snapshot = await loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })
 expect(snapshot.manifest.http).toEqual([])
 expect(snapshot.manifest.internal?.[0]?.operatorPolicy).toBe('jobs.retry')
})

it('preflights read-only Worker identity independently and rejects writes, providers and aliased phases', async () => {
  const f = fixture()
  const commit = { ...JSON.parse(f.files['apis/fragment/auth__read.json']!), transaction: { datasource: 'Lark', retries: 0 } }
  const identity = { ...commit, uuid: 'auth__job_identity', response: { principal: null } }
  const put = (path: string, value: unknown, kind: 'fragment' | 'contract' | 'job', uuid?: string) => {
    f.files[path] = JSON.stringify(value)
    const asset = { path, kind, module: 'auth', sha256: assetDigest(f.files[path]!), ...(uuid ? { uuid } : {}) }
    const old = f.manifest.assets.findIndex(item => item.path === path)
    if (old < 0) f.manifest.assets.push(asset); else f.manifest.assets[old] = asset
  }
  put('apis/fragment/auth__read.json', commit, 'fragment', commit.uuid)
  put('apis/fragment/auth__job_identity.json', identity, 'fragment', identity.uuid)
  put('contracts/payload.json', { type: 'object' }, 'contract')
  const job = { schemaVersion: 1, module: 'auth', kind: 'auth.test', fragmentUuid: commit.uuid,
    identityFragmentUuid: identity.uuid, inputContract: 'contracts/payload.json', trigger: 'command',
    retry: { maxAttempts: 5 }, lease: { seconds: 60, renewSeconds: 20 } }
  put('jobs/auth.test.json', job, 'job')
  const options = { resolveCapabilities: () => ({ ...policy(), blocks: ['create', 'httpRequest', ...policy().blocks], datasources: { Lark: { read: ['example'], write: ['example'] } } }) }
  expect((await loadApplicationRelease(f.manifest, f.read, options)).jobDefinitions()[0]!.identityFragmentUuid).toBe(identity.uuid)
  for (const block of [
    { functionName: 'create', inputs: { datasource: 'Lark', table: 'example', idField: 'id', fields: { name: 'not permitted' } } },
    { functionName: 'httpRequest', inputs: { targetRef: 'approved' } },
  ]) {
    put('apis/fragment/auth__job_identity.json', { ...identity, blocks: [{ uuid: 'starter', nextBlock: 'effect' }, { uuid: 'effect', ...block, nextBlock: null }] }, 'fragment', identity.uuid)
    await expect(loadApplicationRelease(f.manifest, f.read, options)).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
  }
  put('apis/fragment/auth__job_identity.json', { ...identity, transaction: undefined }, 'fragment', identity.uuid)
  await expect(loadApplicationRelease(f.manifest, f.read, options)).rejects.toThrow('身份')
  put('apis/fragment/auth__job_identity.json', identity, 'fragment', identity.uuid)
  put('jobs/auth.test.json', { ...job, identityFragmentUuid: commit.uuid }, 'job')
  await expect(loadApplicationRelease(f.manifest, f.read, options)).rejects.toThrow()
})

it('requires host-pinned tenant routing and restricts its resolver to reads and its commit to transactional effects',async()=>{
 const f=fixture(),commit={...JSON.parse(f.files['apis/fragment/auth__read.json']!),transaction:{datasource:'Lark',retries:0}},routing={...commit,uuid:'auth__tenant_route',response:{tenantId:'2',scope:{resourceId:'7'}}};
 const put=(path:string,value:unknown,kind:'fragment'|'contract'|'job',uuid?:string)=>{f.files[path]=JSON.stringify(value);const asset={path,kind,module:'auth',sha256:assetDigest(f.files[path]!),...(uuid?{uuid}:{})};const at=f.manifest.assets.findIndex(item=>item.path===path);if(at<0)f.manifest.assets.push(asset);else f.manifest.assets[at]=asset};
 put('apis/fragment/auth__read.json',commit,'fragment',commit.uuid);put('apis/fragment/auth__tenant_route.json',routing,'fragment',routing.uuid);put('contracts/payload.json',{type:'object'},'contract');
 const job={schemaVersion:1,module:'auth',kind:'auth.peer',fragmentUuid:commit.uuid,tenantRouting:{policy:'auth.peer',fragmentUuid:routing.uuid},inputContract:'contracts/payload.json',trigger:'command',retry:{maxAttempts:5},lease:{seconds:60,renewSeconds:20}};
 put('jobs/auth.peer.json',job,'job');
 const options={resolveCapabilities:()=>({...policy(),blocks:[...policy().blocks,'create','httpRequest'],datasources:{Lark:{read:['example'],write:['example']}}})};
 await expect(loadApplicationRelease(f.manifest,f.read,options)).rejects.toThrow('宿主授权');
 for(const patch of [{kind:'auth.other'},{module:'other'},{fragmentUuid:'auth__other'},{commandFragmentUuid:'auth__other'}])await expect(loadApplicationRelease(f.manifest,f.read,{...options,workerTenantPolicies:{'auth.peer':{kind:job.kind,module:job.module,fragmentUuid:routing.uuid,commandFragmentUuid:commit.uuid,...patch}}})).rejects.toThrow('宿主授权');
 const approved={...options,workerTenantPolicies:{'auth.peer':{kind:job.kind,module:job.module,fragmentUuid:routing.uuid,commandFragmentUuid:commit.uuid}}};
 expect((await loadApplicationRelease(f.manifest,f.read,approved)).jobDefinitions()[0]!.tenantRouting).toEqual(job.tenantRouting);
 put('apis/fragment/auth__tenant_route.json',{...routing,blocks:[{uuid:'starter',nextBlock:'write'},{uuid:'write',functionName:'create',inputs:{datasource:'Lark',table:'example',idField:'id',fields:{id:1}},nextBlock:null}]},'fragment',routing.uuid);
 await expect(loadApplicationRelease(f.manifest,f.read,approved)).rejects.toMatchObject({data:{code:'RUNTIME_CAPABILITY_DENIED'}});
 put('apis/fragment/auth__tenant_route.json',routing,'fragment',routing.uuid);
 put('apis/fragment/auth__read.json',{...commit,blocks:[{uuid:'starter',nextBlock:'network'},{uuid:'network',functionName:'httpRequest',inputs:{targetRef:'approved'},nextBlock:null}]},'fragment',commit.uuid);
 await expect(loadApplicationRelease(f.manifest,f.read,approved)).rejects.toMatchObject({data:{code:'TRANSACTION_SIDE_EFFECT_FORBIDDEN'}});
 for(const patch of [{identityFragmentUuid:routing.uuid},{prepareFragmentUuid:routing.uuid},{reserveFragmentUuid:routing.uuid}]){put('jobs/auth.peer.json',{...job,...patch},'job');await expect(loadApplicationRelease(f.manifest,f.read,approved)).rejects.toThrow('Job 配置无效')}
})

it('reuses the pinned policy per preflight root but never across releases or authorization changes', async () => {
  const f=fixture()
  const resolve=vi.fn(policy)
  await loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:resolve})
  expect(resolve).toHaveBeenCalledTimes(1)
  resolve.mockImplementation(()=>({...policy(),modules:[]}))
  await expect(loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:resolve})).rejects.toThrow('不可调用')
  expect(resolve).toHaveBeenCalledTimes(2)
})

it('rejects an over-deep path even if a shallower path already validated the shared child',async()=>{
  const f=fixture()
  const entry=JSON.parse(f.files['apis/entry.json']!)
  entry.blocks[1].nextBlock='deep'
  entry.blocks.push({uuid:'deep',functionName:'executeFragment',inputs:{fragmentUuid:'auth__middle',params:{}},outputs:['result'],nextBlock:null})
  f.files['apis/entry.json']=JSON.stringify(entry)
  f.manifest.assets[0]!.sha256=assetDigest(f.files['apis/entry.json']!)
  const path='apis/fragment/auth__middle.json'
  f.files[path]=JSON.stringify({schemaVersion:2,module:'auth',uuid:'auth__middle',fragment:true,params:[],
    blocks:[entry.blocks[0],{...entry.blocks[1],nextBlock:null}],response:entry.response})
  f.manifest.assets.push({path,uuid:'auth__middle',module:'auth',kind:'fragment',sha256:assetDigest(f.files[path]!)})
  await expect(loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:policy,limits:{maxDepth:2}})).rejects.toThrow('深度')
  await expect(loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:policy,limits:{maxDepth:3}})).resolves.toBeTruthy()
})

it('preflights per-table write permissions before publication and rechecks a pinned release', async () => {
  const { executeFragmentCommand } = await import('../src/utils/orchestration.js')
  const { createExecutionContext } = await import('../src/utils/execution-context.js')
  const f = fixture()
  const file = 'apis/fragment/auth__read.json'
  const child = JSON.parse(f.files[file]!)
  child.transaction = { datasource: 'Lark' }
  child.blocks = [{ uuid: 'starter', nextBlock: 'remove' }, { uuid: 'remove', functionName: 'delete', nextBlock: null,
    inputs: { datasource: 'Lark', table: 'audit.events', conditions: [{ group: false, fieldName: 'id', conditionType: 'EQ', fieldValue: '1' }] } }]
  f.files[file] = JSON.stringify(child)
  f.manifest.assets.find(a => a.path === file)!.sha256 = assetDigest(f.files[file]!)
  const writeBlocksByTable = { 'audit.events': ['create'] }
  const resolveCapabilities = () => ({
    blocks: ['executeFragment', 'delete'], modules: ['auth'], datasources: { Lark: { read: [], write: ['audit.events'], writeBlocksByTable } },
  })
  const denied = { data: { code: 'RUNTIME_CAPABILITY_DENIED' } }
  await expect(loadApplicationRelease(f.manifest, f.read, { resolveCapabilities })).rejects.toMatchObject(denied)
  writeBlocksByTable['audit.events'] = ['delete']
  const release = await loadApplicationRelease(f.manifest, f.read, { resolveCapabilities })
  writeBlocksByTable['audit.events'] = []
  const executeTransaction = vi.fn()
  await expect(executeFragmentCommand({ fragmentUuid: 'auth__read', params: {} },
    { context: createExecutionContext(), resolveCapabilities, loadApiJson: release.loadApiJson, executeTransaction })).rejects.toMatchObject(denied)
  expect(executeTransaction).not.toHaveBeenCalled()
})

it('reuses only release-owned shapes, checks each capability again and refuses caller edits', async () => {
  const { compileExecution } = await import('../src/utils/orchestration-compiler.js')
  const { createExecutionContext } = await import('../src/utils/execution-context.js')
  const { blockDefinitions } = await import('../src/utils/blocks/index.js')
  const { processorExecutors } = await import('../src/utils/processors/index.js')
  const { hasValidatedReleaseShapes } = await import('../src/utils/application-release.js')
  const f = fixture()
  const release = await loadApplicationRelease(f.manifest,f.read,{resolveCapabilities:policy})
  const entry = await release.loadApiJson('entry')
  const processors = new Set(Object.keys(processorExecutors))
  const load = release.loadApiJson
  expect(hasValidatedReleaseShapes(load,blockDefinitions,processors,undefined)).toBe(true)
  expect(hasValidatedReleaseShapes(load,blockDefinitions,processors,4)).toBe(false)
  expect(hasValidatedReleaseShapes(async id=>load(id),blockDefinitions,processors,undefined)).toBe(false)
  expect(hasValidatedReleaseShapes(load,blockDefinitions,new Set(),undefined)).toBe(false)
  expect(hasValidatedReleaseShapes(load,{...blockDefinitions,executeFragment:{
    ...blockDefinitions.executeFragment!,allowedOutputs:[]}},processors,undefined)).toBe(false)
  expect(hasValidatedReleaseShapes(load,{...blockDefinitions,executeFragment:{
    ...blockDefinitions.executeFragment!,executor:vi.fn()}},processors,undefined)).toBe(false)
  const context = createExecutionContext({entrypoint:'http'})
  const run = (resolveCapabilities: typeof policy, maxSteps = 20) =>
    compileExecution(entry,load,blockDefinitions,processors,{resolveCapabilities,limits:{maxSteps}},context)
  const compiled = await run(policy)
  expect(compiled.apis.size).toBe(2)
  compiled.apis.get('auth__read')!.module = 'changed'
  expect((await run(policy)).apis.get('auth__read')!.module).toBe('auth')
  await expect(run(()=>({...policy(),modules:[]}))).rejects.toThrow()
  await expect(run(policy,1)).rejects.toThrow('节点总量')
  entry.response = {value:{template:'{{blocks.unknown.outputs.missing}}'}}
  await expect(run(policy)).rejects.toThrow('不存在')
})

it('shares only immutable runtime definitions and a per-root digest within one verified release', async () => {
  const { compileExecution, compileRuntimeExecution } = await import('../src/utils/orchestration-compiler.js')
  const { createExecutionContext } = await import('../src/utils/execution-context.js')
  const { blockDefinitions } = await import('../src/utils/blocks/index.js')
  const { processorExecutors } = await import('../src/utils/processors/index.js')
  const f = fixture()
  const options = { resolveCapabilities: policy }
  const { loadApiJson: load } = await loadApplicationRelease(f.manifest, f.read, options)
  const entry = await load('entry')
  const context = createExecutionContext({ entrypoint: 'http' })
  const processors = new Set(Object.keys(processorExecutors))
  const run = (loader = load, definitions = blockDefinitions) =>
    compileRuntimeExecution(entry, loader, definitions, processors, options, context)
  const first = await run()
  const leaf = first.apis.get('auth__read')!
  const root = first.apis.get('entry')!
  expect(Object.isFrozen(entry)).toBe(false)
  expect(Object.isFrozen(root.blocks)).toBe(true)
  expect(Object.isFrozen(root.blocks[1])).toBe(true)
  expect(Reflect.set(leaf.response!, 'value', 0)).toBe(false)
  expect(first.digest).toBe(assetDigest(JSON.stringify([...first.apis].sort(([a], [b]) => a.localeCompare(b)))))
  first.apis.clear()
  const next = await run()
  expect(next.apis).not.toBe(first.apis)
  expect(next.apis.get('auth__read')).toBe(leaf)
  expect(next.apis.get('entry')).toBe(root)
  expect(next.digest).toBe(first.digest)
  const child = await compileRuntimeExecution(await load('auth__read'), load, blockDefinitions, processors, options, context)
  expect(child.apis.get('auth__read')).toBe(leaf)
  expect(child.digest).not.toBe(first.digest)

  const editable = await compileExecution(entry, load, blockDefinitions, processors, options, context)
  expect(editable.digest).toBe(first.digest)
  expect(Reflect.set(editable.apis.get('auth__read')!.response!, 'value', 7)).toBe(true)
  expect((await load('auth__read')).response).toEqual({ value: 42 })
  expect((await run()).apis.get('auth__read')!.response).toEqual({ value: 42 })
  for (const other of [
    await run(async uuid => load(uuid)),
    await run(load, { ...blockDefinitions }),
    await compileRuntimeExecution(entry, load, blockDefinitions, processors, { ...options, blockDefinitions: {} }, context),
    await compileRuntimeExecution(entry, load, blockDefinitions, processors, { ...options, limits: { maxItems: 4 } }, context),
  ]) {
    expect(other.apis.get('auth__read')).not.toBe(leaf)
    expect(Object.isFrozen(other.apis.get('auth__read'))).toBe(false)
  }
  const path = 'apis/fragment/auth__read.json'
  f.files[path] = f.files[path]!.replace('42', '84')
  f.manifest.assets.find(asset => asset.path === path)!.sha256 = assetDigest(f.files[path]!)
  const replacement = await loadApplicationRelease(f.manifest, f.read, options)
  const changed = await run(replacement.loadApiJson)
  expect(changed.apis.get('auth__read')!.response).toEqual({ value: 84 })
  expect(changed.digest).not.toBe(first.digest)
  expect((await run()).digest).toBe(first.digest)
  entry.response = { value: 'edited' }
  const edited = await run()
  expect(edited.digest).not.toBe(first.digest)
  expect(edited.apis.get('entry')!.response).toEqual({ value: 'edited' })
  entry.response = { value: { template: '{{blocks.unknown.outputs.missing}}' } }
  await expect(run()).rejects.toThrow('不存在')
})

it('rechecks actor, grants and budgets on repeated commands without recloning or serializing dependencies', async () => {
  const { executeFragmentCommand } = await import('../src/utils/orchestration.js')
  const { createExecutionContext } = await import('../src/utils/execution-context.js')
  const f = fixture()
  const path = 'apis/fragment/auth__read.json'
  const nested = 'apis/fragment/auth__nested.json'
  const leaf = JSON.parse(f.files[path]!)
  const entry = JSON.parse(f.files['apis/entry.json']!)
  entry.blocks[1].inputs.fragmentUuid = 'auth__nested'
  f.files[path] = JSON.stringify({ ...leaf, blocks: entry.blocks, response: entry.response })
  f.manifest.assets.find(asset => asset.path === path)!.sha256 = assetDigest(f.files[path]!)
  f.files[nested] = JSON.stringify({ ...leaf, uuid: 'auth__nested', response: { value: { template: '{{identity.memberId}}' } } })
  f.manifest.assets.push({ path: nested, uuid: 'auth__nested', module: 'auth', kind: 'fragment', sha256: assetDigest(f.files[nested]!) })
  const { loadApiJson } = await loadApplicationRelease(f.manifest, f.read, { resolveCapabilities: policy })
  const run = (memberId: string, resolveCapabilities = policy, limits = {}) =>
    executeFragmentCommand({ fragmentUuid: 'auth__read', params: {} }, {
      context: createExecutionContext({ entrypoint: 'websocket', principal: { tenantId: '1', memberId } }),
      loadApiJson, resolveCapabilities, limits,
    })
  const first = await run('2')
  expect(first.data).toEqual({ value: '2' })
  const clone = vi.spyOn(globalThis, 'structuredClone')
  const stringify = vi.spyOn(JSON, 'stringify')
  try {
    const next = await run('3')
    const clonedApis = clone.mock.calls.map(([api]) => (api as { uuid?: string } | undefined)?.uuid).filter(Boolean)
    const graphs = stringify.mock.calls.filter(([value]) => Array.isArray(value) && value[0]?.[0] === 'auth__nested')
    expect(clonedApis).toEqual(['auth__read'])
    expect(graphs).toHaveLength(0)
    expect(next.data).toEqual({ value: '3' })
    expect(next.configDigest).toBe(first.configDigest)
  } finally {
    clone.mockRestore()
    stringify.mockRestore()
  }
  await expect(run('3', () => ({ ...policy(), modules: [] }))).rejects.toMatchObject({ data: { code: 'RUNTIME_CAPABILITY_DENIED' } })
  await expect(run('3', policy, { maxDepth: 1 })).rejects.toThrow('深度')
  await expect(run('3', policy, { maxSteps: 1 })).rejects.toThrow('节点总量')
})

