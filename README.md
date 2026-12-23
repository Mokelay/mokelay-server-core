# mokelay-server-core

Core server utilities for Mokelay.

## Custom Blocks

宿主服务可以通过 `createMokelayOrchestrationHandler` 注册自己的 Block：

```ts
createMokelayOrchestrationHandler({
  blockDefinitions: {
    example: {
      executor: async ({ inputs }) => ({ value: inputs.value }),
      allowedOutputs: ['value'],
    },
  },
})
```

需要数据库连接的 Block 设置 `requiresDatasource: true`，并在 DSL 的 `inputs.datasource` 中声明数据源。自定义名称不能覆盖内置 Block。

## Terminal Responses

API JSON 支持旧版顶层 `response`，也支持按结束点配置的 `responses`：

```json
{
  "responses": {
    "success_block": { "ok": true },
    "false_node": { "ok": false }
  }
}
```

当流程结束在 `nextBlock: null` 时，普通 block 使用 block UUID，controller 分支使用 node UUID，`starter` 直接结束时使用 `starter`。运行时优先使用 `responses[terminalUuid]`，未配置时回退到顶层 `response`。

普通 Block（包括 `executeFragment`）可选配置 `errorNextBlock`。Block 执行失败时，未配置该字段会保持原有抛错行为；配置为另一个 Block UUID 时进入错误分支，配置为 `null` 时以当前 Block UUID 作为终点并选择对应的 `responses`。这适用于 OAuth callback 等必须把后续编排错误转换成重定向响应的流程。

## Fragments

复用编排使用 `fragment: true` 与 `params` 声明，不配置 HTTP `method/request`，也不能通过 HTTP 路由直接执行：

```json
{
  "uuid": "format_name",
  "fragment": true,
  "params": ["name"],
  "blocks": [{ "uuid": "starter", "nextBlock": null }],
  "response": { "name": { "template": "{{params.name}}" } }
}
```

普通 API 通过 `executeFragment` Block 调用；`fragmentUuid` 必须是字面量，`outputs` 固定为 `["result"]`。Fragment 只能访问自己的 `params`、`blocks` 与调用链共享的 `now`，V1 不支持 Fragment 嵌套。

Fragment 与调用方使用同一所有权域，内置和用户编排不能互相引用：

- 内置 API 位于 `server/assets/mokelay/apis/{uuid}.json`，只能引用 `server/assets/mokelay/apis/fragment/{uuid}.json`（Nitro 使用相同的 asset key 结构）。内置 Fragment 不查询数据库或 R2。
- 用户 API 来自 R2/数据库，只能引用 `apis` 表中 `status=published AND fragment=true` 的记录。用户 Fragment 不查询内置 assets 或 R2。
- 两个域即使存在相同 Fragment UUID，也会各自解析本域定义。HTTP 顶层加载只检查 `mokelay/apis/` 根目录，因此 `fragment/` 下的内置配置不能被独立访问。

普通 HTTP API 使用数据库中的已发布内容作为权威版本；撤回、删除、类型变化或数据库检查失败时拒绝执行旧 R2 对象。未配置 Mokelay 数据库的 R2-only 部署仍可直接读取 R2，但用户 Fragment 仍要求数据库中的已发布记录。宿主注入 `loadApiJson` 时，该 loader 继续同时负责顶层 API 与其 Fragment，方便测试及自定义嵌入；自定义 Block 不能绕过 `executeFragment` 直接调用 Fragment。

直接调用 `executeApiJson(event, rawApiJson, options)` 时，raw DSL 默认视为用户 API；执行内置 raw DSL 需要设置 `options.apiJsonSource: "system"`。`createMokelayOrchestrationHandler` 会根据顶层 API 的实际加载位置自动判定来源，不需要设置该选项。

## Publish

### DSL v2 runtime foundation

`schemaVersion: 2` 要求声明 `module`。v1 与未声明版本的旧配置继续使用兼容语义；调试授权、敏感字段脱敏、有效写条件、发布状态与环境变量白名单修复适用于所有版本。

- 依赖预检在业务节点执行前加载全部 Fragment，检查组件、Processor、输出引用、流程/调用循环、参数映射、分支类型、模块与表授权、事务数据源及副作用。一次调用使用该依赖快照，命令结果返回 `configDigest`。
- `ExecutionContext` 由宿主构造，包含 `principal`、`traceId`、入口类型、deadline 和 AbortSignal；客户端参数不能设置 `identity`。宿主负责真实认证、会话撤销和模块授权策略。v2 没有 `resolveCapabilities` 时拒绝执行 Block。
- v2 数据库节点必须在 Fragment 事务中；嵌套默认加入父事务。显式 `mode: "savepoint"` 需要父事务，失败回滚后才允许调用处进入错误分支。加入事务的普通失败继续抛出以回滚整体。
- v2 默认启用 PostgreSQL RLS 上下文；在同一连接通过事务局部 `set_config` 设置 tenant/member 等 GUC 与 SQL 超时。关闭 RLS 需要宿主数据源权限显式配置 `rls: false`。MySQL v1 行为保持兼容。
- `effect` 可声明 `pure/read/write/external/http`；自定义组件缺省按外部副作用处理。v2 事务中禁止外部/HTTP 副作用，包括可重试事务。可选 `inputSchema/outputSchema` 在节点执行时校验，`sensitiveInputs/sensitiveOutputs` 用于调试脱敏。
- `for_each_controller` 顺序调用一个静态 Fragment，每轮的 `iteration.item/index` 映射到独立 params，隔离 blocks。输入 `items/fragmentUuid/params/maxItems`，输出 `blocks.<uuid>.outputs.results`，分支为必选 `done` 与可选 `error`。默认每次最多 100 项，仍受总执行预算限制。
- 默认预算为 16 层调用、10,000 个节点/迭代、30 秒；通过宿主 `limits` 配置。期限检查不等于任意 JS 的抢占式 CPU 隔离。

非 HTTP 命令入口与 HTTP 共享 Fragment 内核：

```ts
import { createExecutionContext, executeFragmentCommand } from 'mokelay-server-core'

const result = await executeFragmentCommand({ fragmentUuid: 'describe_tenant', params: {} }, {
  context: createExecutionContext({ entrypoint: 'worker', principal: { tenantId: '42' } }),
  loadApiJson: async () => ({
    uuid: 'describe_tenant', schemaVersion: 2, module: 'tasks', fragment: true,
    params: [], blocks: [{ uuid: 'starter', nextBlock: null }],
    response: { tenant: { template: '{{identity.tenantId}}' } },
  }),
  resolveCapabilities: () => ({ blocks: [], modules: ['tasks'], datasources: {} }),
})
```

HTTP 宿主通过 `createExecutionContext(event)` 产生相同的可信上下文。不要把 request body/query 反序列化为 ExecutionContext。自定义事务 runner 必须履行同连接、提交/回滚和 `TransactionOptions.context/rls` 约定；真实默认 runner 的临时 PostgreSQL 测试命令：

```sh
RUN_DSL_POSTGRES_TESTS=1 npx vitest run tests/runtime-postgres.integration.test.ts
# 非默认安装位置可设置 DSL_TEST_PG_BIN 指向 PostgreSQL 16 的 bin 目录。
```

该测试创建独立临时 cluster、非 owner/NOBYPASSRLS 运行角色与模拟数据，结束后关闭并删除 cluster，不读取业务数据库配置。

### Migration notes and remaining work

- `__debug=1` 只有在宿主 `authorizeDebug(event)` 返回 `true` 时生效；生产默认关闭。字段名密码、密钥、令牌、认证信息及组件声明的敏感字段会脱敏，二进制只显示类型和大小。
- `env_value` 仅访问 `options.publicConfig` 的自身属性；所有用到的非敏感配置必须由宿主显式公开。它不再读取任意 `process.env`。
- `update/delete` 在可选条件过滤后没有有效 WHERE 会抛 `BLOCK_WRITE_UNSCOPED`。`cascadeDelete` 可加入当前事务。
- `upsert` 不再隐式写 `updated_at`，有需要的 DSL 必须显式提供。PostgreSQL 可配置互斥的 `conflictFields` 或 `conflictConstraint`、`conflictAction: update|doNothing`、`updateFields`；输出增加 `skipped`，跳过时 `uuid: null`。显式冲突目标和 doNothing 在 MySQL 上拒绝执行。
- 这是 v2 运行时基础。全量输入输出静态类型检查、应用发布清单与签名/回滚、应用身份适配、幂等持久化、Worker 租约、WSS 服务、存储/通知 Provider、完整组件目录与 497 项 Lark 业务 DSL 仍需后续实现。`executeFragmentCommand` 本身不提供 WSS 网络服务或 Worker 调度服务。

### Package release

```sh
npm run publish:npm
```

This checks npm auth, prompts `npm login` when needed, runs typecheck/build/test, bumps the patch version, and publishes to npm.

### 宿主浏览器上下文与模块错误

`ExecutionContext.browser` 是宿主验证后传入的 `{id, publicId}`，与账号 `principal` 分开。v2 模板可读取 `browser.id`、`browser.publicId` 和 `traceId`；请求参数不会覆盖这些值。敏感命令仍须在业务事务中重查凭证状态。`currentTime` 节点在执行时读取 UTC 时间，适合取得行锁后复验到期；`now` 保留请求开始时刻的兼容语义。

宿主可在 `CapabilityPolicy.errors` 注册模块错误的 `message`、`statusCode` 和可选 `detailsSchema`。v2 的 `assert.code` 必须是已注册的字面量；模块错误使用宿主消息，结构化详情必须通过契约。未授权的外部异常不会因带有同名 `data.code` 而成为公开业务错误。

应用发布清单可通过 `internal: [{name,module,fragmentUuid}]` 登记纯宿主调用入口。加载器预检其完整依赖与模块能力，内部 Fragment 不获得 HTTP 路由。
