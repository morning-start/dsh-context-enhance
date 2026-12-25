# SDK

`@morning-start/dsh-context-enhance-sdk` 是 Context Enhance 的 SDK，有两个目标：

- **目标 A：第三方插件快速接入 Context Enhance**（可选）。装了 CE 的插件只加一小段注册代码，就能出现在状态页、参与项目初始化、被调度。
- **目标 B：不接 Context Enhance 也能用**。开发者只依赖 SDK 的独立半（`kit`），用自己的宿主、存储与端口，在普通 Node 进程里跑同一份生命周期与基础流程。

一句话：**SDK = 可执行的契约 + 可独立运行的基础流程 + 明确边界的宿主接入面；内置实现与产品策略留在外面，并且是它的第一个用户。**

## 这一类实现（provider pack）

SDK 面向的是「**上下文增强的 provider pack**」这一类实现：每个 pack 声明一个工具如何
（可选）准备机器前提、如何（可选）初始化项目、以及运行时（MCP 服务 + 技能）由谁托管，
并通过同一套就绪/状态契约被宿主或独立流程驱动。它不是 DSH 事件接口的包装，也不是当前
四个内置 Provider 的通用封装。

| 这类实现的共性 | 契约里的答案 |
|---|---|
| 共同要什么数据 | `manifest` 元数据；`lifecycle`（`machine.requires` / `project.probe` / `project.setup` / `gated` / `refreshMs` / `revision` / `pins`）；`runtime`（`kind` / `scope` / `mcp` / `skills`）；可选的 `hostTools`（包自带的机器前提定义）；可选的 `presentation` |
| 共同经历哪些阶段 | 机器前提（probe → 授权 → install → 复验）→ 项目 `probe` →（缺时）`setup` → 就绪门控 → 刷新 / 重试 / 取消 → `shutdown` |
| 每步产出什么 | lifecycle outcome 闭集 `ready` / `failed` / `needs-install` / `skipped`；`provider` 记录投影；结构化的 findings / events；`gate.settled` |
| 状态归谁管 | setup flow 管内存任务（单飞、取消、日志、gate）；ledger 管 `revision` / `pins` / 是否已就绪的持久记录；host tool manager 管机器工具的单飞、串行安装车道、PATH overlay；pack 只实现自己的 probe / setup / install / afterInstall |
| 怎么与外面交互 | 端口：`exec`、`which`、`questioner`、`consentOf`、`rememberConsent`、KV、`now`、`warn`、`onEvent`；宿主服务面：`registerProvider` / `ensureReady` / `setupStatus` / `state` |
| 怎么算合格 | `checkProviderPack` 静态校验 + `runProviderPackConformance` 用独立流程真跑一遍 + 每种形态一份公开示例 + boundary / wiring / closed-set 门禁 |

### 用未来实现样本检验契约

1. **远程 HTTP MCP、无项目初始化**：`runtime.kind: 'managed'`、`scope: 'global'`、不给 `lifecycle`
   → 现有契约直接接受（managed 允许无 lifecycle，global 允许非 stdio）。
2. **只带技能的 external pack**：`runtime.kind: 'external'`，保留自己的运行时，只借 CE 的
   `ensureReady` / `setupStatus`，`lifecycle` 可选 → 现有契约直接接受。
3. **自带机器前提的项目级第三方 pack**：`lifecycle.machine.requires` + 包内 `hostTools`
   （`defineHostTool`）+ 项目 `setup` → 不需要改宿主或 SDK，独立流程与 CE 宿主走同一条解析
   路径；公开示例见 `examples/provider-pack/tool-dependency.mjs`。

**实现形态的显式边界**：这一类的生命周期是「幂等一次性配方」——`project.probe` 只读检查、
`project.setup` 产出终态；**没有对象式 `createSession` 形态**，因为 setup 阶段本身没有跨步
状态，跨步/持久状态由 flow 任务、host tool manager 与 ledger 持有。若未来出现需要跨步状态
的实现（例如可续跑的多步修复会话），应以新增的可选对象形态扩展，而不是改现有 `run` 契约。

## 依赖方向

```
第三方插件 ──(可选)──> integration ──> runtime（宿主运行时的实现，由 CE 根包装配）
     └──────────────> kit（独立半：只依赖 Node 内建模块）
内置 Provider ──走同一条公开契约（defineProviderPack -> registerProvider）──> CE
根 bundle（index.js / providers / client.js）──> SDK 的 runtime + integration
```

铁律：

- `kit` 不 import `runtime`、`integration`、`dsh`、`builtin`、DSH/Cordis、第三方包，也不读 env / 路径 / 起单例。由 `packages/sdk/test/boundary.test.mjs` 检查，不靠自觉。
- `integration` 只 import `kit`（和 Node 内建模块）。
- `dsh/` 只做 DSH 事实的适配，不 import 运行时的 hub/scopes/service。
- 只有宿主组合根（根 `index.js`）接触 `ctx`、DSH 包与服务注册。

## 入口（package exports）

| 子路径 | 层 | 内容 |
|---|---|---|
| `@morning-start/dsh-context-enhance-sdk/kit` | 独立半 | 契约、端口、基础设施、可复用流程、测试辅助；零 peer/第三方依赖 |
| `.../contracts` | 独立半 | 只有 `defineToolLifecycle` / `defineHostTool` / 端口校验 / `LIFECYCLE_OUTCOME_STATES` / `HOST_TOOL_STATES` |
| `.../integration` | 接入半 | `defineProviderPack`、`connectProvider`、`registerProviderOn`、`createContextEnhanceService` |
| `.../dsh` | 适配 | `createStorageDomainKv`、`createUserQuestioner`（DSH 服务 → kit 端口） |
| `.../testing` | 测试 | `createFakePorts`、`createQueueQuestioner`、`createMemoryKv`、`createFileKv`、pack conformance（`checkProviderPack` / `assertProviderPackConformance`） |
| `.../runtime` | 宿主运行时 | hub、scopes、lifecycle service、bootstrap、http、commands、catalog、skills（工具管线适配器由宿主注入） |
| `...`（根） | 稳定兼容面 | 历史导出 + integration 服务辅助；根 bundle 只从这里 import |

历史子路径（`./hub`、`./catalog`、`./lifecycle`、`./bootstrap` 等）仍然可用，指向 `src/` 下的运行时模块。

## 分层与文件归属

| 层 | 回答什么 | 位置 |
|---|---|---|
| 契约 | 数据长什么样、什么叫合法 | `packages/sdk/src/kit/contracts/lifecycle.js`、`host-tool.js`、`ports.js` |
| 端口 | 核心与宿主之间只认什么 | 契约 `ports.js` 的说明：`exec`、`which`、`questioner`、`consentOf`、`rememberConsent`、KV store、`now`、`warn`；默认实现是内存/no-op |
| 基础设施 | 纯机械件 | `kit/infra/shell.js`（exec/which/formatCommand）、`kv.js`（memory/file KV）、`root.js`（`rootKey`）、`questions.js`（安装授权问题，可覆盖文案） |
| 流程 | 多步、单飞、有顺序/失败隔离 | `kit/flows/setup-flow.js`（`createSetupFlow`）、`host-tools.js`（`createHostToolManager`）、`ledger.js`（`createSetupLedger`，只认 KV 端口） |
| 编排/生命周期（运行时） | 状态、并发、取消、宿主事件 | `src/lifecycle/service.js`、`src/lifecycle/ledger.js`（DSH 适配包装）、`src/bootstrap/runner.js`（薄包装）、`src/hub.js`、`src/scopes/` |
| 共享契约 | 错误码、limits、闭集生成、组合根 | `src/errors.js`（`ErrorCodes` / `ErrorStatus` / `HubError` / `toFailure`）、`src/limits.js`（`LIMIT_SPECS` / `limitsOf` / `validateLimits`）、`src/names.js`（`buildClosedSet`）、`src/host.js`（`createEnhanceHost`） |
| 接入 | 握手、注册、就绪/状态句柄 | `src/integration/provider-pack.js`、`src/integration/connect.js` |
| DSH 适配 | 把 DSH 服务变成 kit 端口 | `src/dsh/storage-domain.js` → KV；`src/dsh/user-questions.js` → questioner |
| 内置参考包 | 官方 Provider 的配方/主机工具/DSH 工具管线（产品内容，**不在 SDK 包内**） | 仓库根 `builtin/tools/*`、`builtin/machine/*`、`builtin/pipelines/*`；根包 `providers/*/provider.json` 是数据面 |
| 根 bundle 产品装配 | DSH Host 入口、设置页、Provider 清单、locale、脚本 | 仓库根 `index.js`、`client.js`、`providers/`、`locale/`、`scripts/` |

### 不进 SDK 的东西

- 第三方 Provider 的 MCP 实现、算法、模板、UI 文案、商店规则。
- 某个产品的默认开关、默认启用集合、宿主事件的绑定方式（`hub.start()` 里的 `ctx.on(...)` 是运行时装配，不是 kit 流程）。
- 内置生命周期、主机工具定义与 DSH 工具管线适配器位于根 bundle 的 `builtin/`；SDK 源码里搜不到内置 Provider 名称或配方（由 `boundary.test.mjs` 守住）。根包通过 `createEnhanceHost({ lifecycleOf, definitions, toolDefinitions, pipelines, runHook })` 注入它们，并通过公开的 `defineProviderPack -> registerProvider` 路径把它们包装成 Provider，第三方走同一条路。

## 独立半（kit）怎么用

### 声明 lifecycle

```js
import { defineToolLifecycle } from '@morning-start/dsh-context-enhance-sdk/kit'

export const lifecycle = defineToolLifecycle({
  id: 'my-tool',
  title: 'My Tool',
  project: {
    gated: true,
    revision: 1,
    pins: { 'my-tool': '1.2.3' },
    probe({ root }) { /* sync -> boolean | { ok, detail? } */ },
    async setup(ctx) {
      // ctx: { root, subject, provider, signal, step, log, exec, which, exists, ask,
      //        requireTool, addPath, consent, remember, formatCommand, now }
      return { state: 'ready' | 'failed' | 'needs-install' | 'skipped', message?, command? }
    },
  },
})
```

可选的 `machine: { requires: ['my-cli'] }` 会被 setup flow 交给主机工具管理器（未提供 `tools` 时由 `toolDefinitions` 创建）。

### 用 setup flow 跑起来（不需要 CE）

```js
import { createSetupFlow, createExec } from '@morning-start/dsh-context-enhance-sdk/kit'

const flow = createSetupFlow({
  definitions: { 'my-tool': lifecycle },
  exec: createExec().exec,        // 或自己的 exec 端口
  which: myWhich,                  // 可选
  questioner: myQuestioner,        // 可选；缺失时安装授权降级为 manual
  consentOf, rememberConsent,      // 可选
  now, warn,                       // 可选
})

const gate = flow.ensure({ id: 'my-tool', lifecycle }, projectRoot, agent)
await gate.settled                 // 'ready' | 'failed' | 'needs-install' | 'skipped' | 'cancelled'
```

同一 subject + root 单飞；`refreshMs` 到期或显式 `refresh: true` 才重跑；`retry` 只重启终态任务；`cancel(id, root)` 按项目取消。`view(id)` / `roots(id)` 给状态展示。

### 就绪记录（ledger）

```js
import { createSetupLedger, createMemoryKv, createFileKv } from '@morning-start/dsh-context-enhance-sdk/kit'

const ledger = createSetupLedger({ store: createFileKv('./.ce-state.json') })
await ledger.open()
await ledger.put('my-tool', root, { state: 'ready', definitionRevision: '1', pins: { 'my-tool': '1.2.3' } })
```

DSH 侧用 `createStorageDomainKv({ storage, spec })`（`.../dsh`）把 `storageDomain` 表接成同一个 KV 端口；打不开时自动降级为内存并返回 `memory`。

### 主机工具（安装前授权）

```js
import { createHostToolManager, defineHostTool } from '@morning-start/dsh-context-enhance-sdk/kit'

const manager = createHostToolManager({
  definitions: {
    'my-cli': defineHostTool({
      id: 'my-cli', title: 'My CLI',
      probe: ctx => ctx.which('my-cli') !== undefined,
      command: () => 'npm i -g my-cli',
      question: () => ({ header: 'My CLI', question: '安装 My CLI？' }),
      async install(ctx) { await ctx.exec('npm', ['i', '-g', 'my-cli']) },
    }),
  },
  questioner, // ({ agent, signal, ...question, command }) => Promise<{ action: 'agent'|'manual'|'skip', remember?, custom? }>
})
await manager.acquire('my-cli', { agent })
```

单飞、串行安装车道、waiter 引用计数、取消、PATH overlay 都在 flow 里；定义只实现自己的 probe/question/install。

## 接入半（integration）

### 1）声明 Provider Pack

```js
import { defineToolLifecycle } from '@morning-start/dsh-context-enhance-sdk/kit'
import { defineHostTool } from '@morning-start/dsh-context-enhance-sdk/kit'
import { defineProviderPack } from '@morning-start/dsh-context-enhance-sdk/integration'

const pack = defineProviderPack({
  id: 'my-tool',
  manifest: { name: 'My Tool', description: '...', category: 'augment', risks: [], requirements: '...' },
  lifecycle, // 和独立用法同一份
  hostTools: { // 可选：包自带的机器前提定义
    'my-cli': defineHostTool({ id: 'my-cli', title: 'My CLI', managed: false, probe: ctx => ctx.which('my-cli') !== undefined }),
  },
  runtime: {
    kind: 'managed',          // CE 管 MCP/skills
    scope: 'project',         // global | project | session
    mcp: { transport: 'stdio', command: 'my-tool-mcp', args: ['serve'] },
    skills: [],               // 或 manifest.skills
  },
})
```

- `managed`：CE 负责开关、技能注册、MCP 按 scope 的单例/隔离/懒启动/回收；等价于内置 Provider 路径。
- `external`：插件保留自己的 MCP/skills，只把「机器前置 + 项目初始化」交给 CE；CE 在状态里列出它，并提供 `ensureReady` / `setupStatus` 句柄。

校验在 `defineProviderPack` 完成（id 形状、manifest.id 一致、runtime.kind、scope、managed 必须声明 MCP、hostTools 的 key 与定义 id 一致）。产物是冻结对象，带内部标记：`isProviderPack` / `isToolLifecycle` / `isHostTool` 识别的是 brand，不再靠 `isFrozen` / `hasProject` 之类的形状猜测。

`hostTools` 是机器前提定义（`defineHostTool` 产物，也接受 raw spec）。`lifecycle.machine.requires` 里的 key 若由包自带，写进 `hostTools` 即可在宿主与 standalone 两条路径生效：setup flow 把当前 subject 的 `hostTools` 交给工具管理器，**宿主已有的同名定义优先**（宿主拥有共享工具的安装器），包只补缺。

### 2）接入运行中的 CE

CE 根入口通过 `ctx.provide('contextEnhance', service)` 暴露服务（`ctx` 没有 `provide` 的旧宿主自动跳过）：

```js
import { connectProvider } from '@morning-start/dsh-context-enhance-sdk/integration'

// CE 在就注册；CE 不在就用同一份 lifecycle 跑本地 kit flow
const handle = connectProvider(ctx, pack)
const gate = handle.ensureReady(projectRoot, agent)
const finalState = await gate.settled
```

也可以显式声明「CE 可能晚挂载」：

```js
import { registerProviderOn } from '@morning-start/dsh-context-enhance-sdk/integration'

ctx.effect(() => registerProviderOn(ctx, pack), 'my-plugin: context-enhance')
```

服务契约（`createContextEnhanceService({ hub, version })`）：

| 成员 | 说明 |
|---|---|
| `registerProvider(pack)` | 返回幂等注销函数；重复 id 抛错 |
| `unregisterProvider(id)` | 取消任务、移除注册；scope 策略下一轮 reconcile 释放实例 |
| `ensureReady(providerId, root, agent)` | 返回 `{ state, settled, gated, ... }` gate；无项目阶段时立即 `ready` |
| `setupStatus(providerId, root)` | 只读状态快照 |
| `state()` | 与设置页/HTTP 同一份状态投影 |
| `hub` / `version` | 兼容入口与版本 |

`connectProvider(ctx, pack, { mode: 'auto' | 'host' | 'standalone', ports })`：
- `auto`：服务存在则注册（`kind: 'host'`）；否则 `kind: 'standalone'`，用 kit flow 跑 lifecycle。
- `host`：服务不存在直接抛错。
- `standalone`：强制本地流程。
- standalone 的 `ensureReady` / `setupStatus` / `dispose` 都来自本地 flow；`ports` 全部可注入。

### 3）官方实现吃自己的狗粮

根 `index.js` 不再把 provider 清单直接塞给 hub 内部，而是对每个 catalog provider 做：

```js
const lifecycle = toolLifecycleOf(provider)
hub.registerProvider(defineProviderPack({
  id: provider.id,
  manifest: provider,
  lifecycle,
  runtime: { kind: 'managed', scope: provider.scope, mcp: provider.mcp },
}))
```

因此内置 Provider 与第三方 pack 走同一条 `defineProviderPack -> registerProvider` 路径，scope 策略、setup 服务、状态页看到的是同一份 provider 记录。

## 运行时的兼容包装

- `src/host.js`：`createEnhanceHost({ ctx, config, catalog, createScope, setupDomain, version, lifecycleOf, definitions, toolDefinitions, pipelines, runHook })` 是组合根：consent 持久化（Config + settings.update）、bootstrap、hub、catalog → `defineProviderPack` 注册、`contextEnhance` 服务一次接好；根 `index.js` 只剩 DSH 的 Config Schema / `createScope` / `defineDomain` / 启动与服务暴露，并负责注入根 `builtin/` 的定义、管线与 hook runner。
- `src/bootstrap/runner.js`：`createBootstrap({ definitions, toolDefinitions, getUserQuestions, questioner, ... })` → 接收 bundle 注入的定义与 DSH questioner 后调用 `createSetupFlow`。
- `src/lifecycle/machine/manager.js`：`createHostToolManager` → 注入 DSH questioner 后调用 kit manager；主机工具定义由调用方传入。
- `src/bootstrap/questions.js`：`askInstallChoice` → DSH `userQuestions` 适配为 kit questioner。
- `src/lifecycle/ledger.js`：`createSetupLedger({ storage, spec })` → `createStorageDomainKv` + kit ledger，`storageMode()` 仍返回 `'domain' | 'memory'`。
- `src/lifecycle/contract.js`、`src/bootstrap/shell.js`：直接 re-export kit 实现。
- `createBootstrap` / `createHostToolManager` / `createLifecycleService` 的默认产品定义不再由 SDK 提供；根 bundle 通过 `createEnhanceHost({ lifecycleOf, definitions, toolDefinitions, pipelines, runHook })` 注入 `builtin/` 的定义，第三方 pack 则通过 `provider.lifecycle` 携带自己的生命周期。`createHub({ pipelines, runHook })` 接受注入的管线适配器；未提供 hook runner 时按空输出处理（不加载任何内置实现）。

## 测试与验收

```sh
cd packages/sdk
pnpm test                         # node --test test/*.test.mjs（当前 127 项）
pnpm check:closed-set             # 校验 contracts/closed-set.json 未漂移（pnpm closed-set 重新生成）
node examples/standalone-plugin/demo.mjs
node scripts/conformance.mjs examples/provider-pack/managed.mjs
node scripts/conformance.mjs examples/provider-pack/external.mjs
node scripts/conformance.mjs examples/provider-pack/tool-dependency.mjs --run
```

`checkProviderPack(pack)` 是静态集（形状、投影、managed/external 约束、`machine.requires` 与包内 `hostTools` 的覆盖关系）。`runProviderPackConformance(pack, { ports, toolDefinitions, root })` 在其上再真跑一遍公开契约：有项目阶段的 pack 通过 `createStandaloneHandle` → kit setup flow、fake ports 与临时项目根执行到终态（`ready` / `needs-install` / `skipped` 通过，`failed` / 抛错 / 非法状态失败）；包自带 `hostTools` 由 kit manager 探一遍；并断言进程里没有 DSH 宿主（`globalThis.__DSH_BOOT__` 不存在）。CLI 的 `--run` 走同一条路径，模块可额外导出 `toolDefinitions` 充当宿主提供的工具定义。

现有测试守住：

- `boundary.test.mjs`：kit 只 import Node 内建与 kit 内部模块，且不出现宿主 token（`storageDomain`、`mcpManager`、`@deepseek-ai/`、`userQuestions` 等）；integration 只 import kit；dsh 只 import 自己与 kit；SDK `src/` 不出现内置 Provider 名称/配方（`codegraph`、`serena`、`sidegraph`、`graphify`、`context-mode`）。
- `wiring.test.mjs`：每个生产文件都能从 package exports / 示例 / 脚本 / 测试可达；`src/builtin`、`src/algorithms`、`src/pipelines` 不存在；源码不出现 `CONTRACT_VERSION` / `*_API_VERSION` / `apiVersion` / `stateVersion` 等第三套契约版本。
- `kit.test.mjs`：独立 lifecycle、通用 setup flow（任意 subject id / `definitionOf`）、memory/file KV ledger、通用 host tool manager、可覆盖文案的授权问题。
- `integration.test.mjs`：pack 校验与转换（含 brand 识别与冻结 raw spec 归一化）、`hostTools` 校验/投影与包内机器前提在宿主流程里的解析、managed pack 注册/注销/状态、external pack 的 `ensureReady`/`setupStatus`、`connectProvider` 两条路径、DSH 适配器。
- `contracts.test.mjs`：limits 单一来源与校验、错误码/状态/失败归一化、`createEnhanceHost` 组合根、结构化事件（`setup/*`、`tool/*`、`ledger/written`，事件不带用户文案）、`closed-set.json` 与单一源头一致、CLI `--check` 通过。
- `conformance.test.mjs`：managed / external / 自带机器前提三种第三方示例 pack、全部内置 pack 走同一套 `checkProviderPack` 并全部通过；`runProviderPackConformance` 对示例真跑并覆盖抛错/失败终态；非法 pack 返回结构化 findings；`scripts/conformance.mjs` 可对示例直接运行（含 `--run`）。
- `standalone.test.mjs`：示例插件在普通 Node + fake ports 下跑通并产出 ready；示例 import 图只含 Node 内建与 kit/testing，且未加载 DSH/Cordis 宿主（`globalThis.__DSH_BOOT__` 不存在）。
- 旧测试（93 项）保持全绿：`bootstrap` / `host-tools` / `ledger` / `lifecycle` / `hub` / `http` / `commands` / `catalog` / `frontmatter`。

## 版本与兼容

- **只有两个版本**：SDK 包版本与根 bundle（产品）包版本；二者由各自的 tag（`sdk-v*` / `plugin-v*`）独立发布，
  根包依赖当时已发布的 SDK 版本（`^<SDK 版本>`）。发布顺序与流程见 [RELEASE.md](RELEASE.md)。
- 契约变化随 **SDK semver** 发布：破坏性变更 → major，新增 → minor；兼容策略写进本文档。**不维护** `CONTRACT_VERSION` / `PACK_API_VERSION` / `INTEGRATION_API_VERSION` / `HUB_API_VERSION` / `STATE_VERSION` 这类第三套契约版本号，状态/服务对象也不带 `apiVersion` / `stateVersion` 字段。
- 机器可校验的公开面由单一源头生成：[`contracts/closed-set.json`](../packages/sdk/contracts/closed-set.json) 汇总错误码+默认 HTTP status、lifecycle outcome、host tool states 与 install actions；源头在 `errors.js` / `kit/contracts/lifecycle.js` / `kit/contracts/host-tool.js` / `kit/infra/questions.js`，经 `scripts/closed-set.mjs --write` 生成、`--check` 对账，生成物不得手改。

## 共享契约速查

- **错误码**：`ErrorCodes` 列全部稳定 code，`ErrorStatus` 给默认 HTTP status；`new HubError(code, message)` 自动取默认 status；HTTP 用 `toFailure(error)` 归一化（只有 `HubError` 保留 code/status，普通 `Error` 一律 `INTERNAL`）。
- **limits**：`LIMIT_SPECS` 同时驱动根 `Config` 的 min/max/default、`hub.state().limits` 与 `setLimits` 校验；`limitsOf(config)` 处理 volatile ref / 纯值。
- **状态**：`hub.state()` 的字段形状随 SDK semver 演进，不另带状态版本字段。
- **闭集**：`buildClosedSet()` 从单一源头生成 `contracts/closed-set.json`；`pnpm check:closed-set` 与 `contracts.test.mjs` 守住漂移。
- **事件**：kit 的 `createSetupFlow` / `createHostToolManager` / `createSetupLedger` 接受可选 `onEvent(event)`，事件是纯结构（`type`、`id`/`key`、`root`、`state`、`mode` 等），不带用户可读文案，监听器抛错不影响流程；默认 no-op。
- **组合根**：`createEnhanceHost` 在 SDK 里装配 consent / bootstrap / hub / 内置 pack / `contextEnhance` 服务；根 `index.js` 只保留 DSH 特定部分。

## 已知边界 / 下一步

- 设置页/HTTP/`/enhance` 的状态投影尚未抽成独立纯函数；运行时先保持历史形状（形状变化随 SDK semver 发布）。
- kit 层的若干用户可读文案（setup-flow / host-tools 的失败与等待提示）目前仍是中文默认串；下一步可抽成可覆盖的 copy 表并统一附 reason 码（当前结构化事件已不带文案）。
- setup 生命周期目前只有 `run` 形态；对象式跨步会话形态的边界与扩展方式见上文「这一类实现」。
- 只声明 `machine.requires`、没有 project 阶段的 lifecycle（例如 `context-mode`）目前只在状态里报告 `requires`，不会在激活时驱动 host tool 安装；把它纳入 setup 目标需要单独的阶段设计。
- Agent 工具（如有）应只做参数解析与调用 `hub.initProject*`，不再往 service 加逻辑。
