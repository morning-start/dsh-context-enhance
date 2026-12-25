# @morning-start/dsh-context-enhance-sdk

Context Enhance 的 SDK：**独立可用的半（kit）+ 明确的接入半（integration）+ 宿主运行时（runtime）**。
完整分层、端口、契约与验收见仓库根 [docs/SDK.md](../../docs/SDK.md)。

本包是 pnpm workspace 里的库包（`packages/sdk`），根 bundle 以 `workspace:^` 依赖它（打包时解析为
`^<本包版本>`）；两包由各自的 tag（`sdk-v*` / `plugin-v*`）独立发布。
源码为纯 ESM JavaScript，无构建步骤。

## 入口

| 子路径 | 层 | 内容 |
|---|---|---|
| `@morning-start/dsh-context-enhance-sdk/kit` | 独立半 | 契约、端口、基础设施、可复用流程；**不依赖 DSH / CE 运行时 / 第三方包**，普通 Node 可直接运行 |
| `./contracts` | 独立半 | `defineToolLifecycle`、`defineHostTool`、端口校验、`LIFECYCLE_OUTCOME_STATES`、`HOST_TOOL_STATES` |
| `./integration` | 接入半 | `defineProviderPack`、`connectProvider`、`registerProviderOn`、`createContextEnhanceService` |
| `./dsh` | 适配 | `createStorageDomainKv`、`createUserQuestioner`（DSH 服务 → kit 端口） |
| `./testing` | 测试 | `createFakePorts`、`createQueueQuestioner`、`createMemoryKv`、`createFileKv`、`checkProviderPack`、`assertProviderPackConformance` |
| `./contracts/closed-set.json` | 闭集 | 由单一源头生成的机器可校验契约面（错误码、状态、install actions） |
| `./runtime` | 宿主运行时 | hub、scopes、lifecycle service、bootstrap、http、commands、catalog、skills（工具管线由宿主注入） |
| `.`（根） | 稳定兼容面 | 历史导出 + integration 辅助；根 bundle 只从这里 import |

历史子路径（`./catalog`、`./hub`、`./http`、`./commands`、`./lifecycle`、`./bootstrap`、`./scopes`、`./skills`、`./frontmatter`、`./taxonomy`、`./errors` 等）继续可用。

## 两个目标

1. **第三方插件快速接入 CE**：写一份 `defineProviderPack({ id, manifest, lifecycle, runtime })`，通过
   `connectProvider(ctx, pack)` 或 `ctx.inject(['contextEnhance'], ce => ce.registerProvider(pack))` 接入。
   `runtime.kind: 'managed'` 由 CE 管 MCP/skills；`'external'` 保留自己的运行时，只用 CE 的 setup/状态与
   `ensureReady` / `setupStatus`。需要机器前提的 pack 可用 `hostTools` 自带 `defineHostTool` 定义，
   与 `lifecycle.machine.requires` 对齐；宿主已有的同名定义优先。
2. **不接 CE 也能用**：只 import `./kit`，用 `defineToolLifecycle` + `createSetupFlow({ definitions, exec, which, questioner, ... })`
   跑同一份生命周期；存储用 `createMemoryKv` / `createFileKv`；安装授权用可覆盖文案的 `askInstallChoice`。

## 内置实现与产品内容

- 根 `index.js` 把每个 catalog provider 包成 `defineProviderPack` 后经 `hub.registerProvider` 注册，与第三方
  pack 走同一条公开路径（吃自己的狗粮）。
- 内置生命周期与主机工具定义（CodeGraph / Serena / Sidegraph / Context Mode 及 uv / graphify /
  codegraph-cli 等）以及 DSH 工具管线适配器位于**根 bundle 的 `builtin/`**，由根 `index.js` 通过
  `createEnhanceHost({ lifecycleOf, definitions, toolDefinitions, pipelines, runHook })` 注入；SDK 包里没有内置配方。
- 根目录：`index.js`（DSH Host 入口 + Config Schema + `ctx.provide('contextEnhance', ...)`）、
  `client.js`（设置页）、`providers/`（清单与技能）、`locale/`、`scripts/check.mjs`。

## 测试

```sh
cd packages/sdk
pnpm test                          # node --test test/*.test.mjs（127 项）
pnpm check:closed-set              # 校验 contracts/closed-set.json（pnpm closed-set 重新生成）
node examples/standalone-plugin/demo.mjs
node scripts/conformance.mjs examples/provider-pack/managed.mjs
node scripts/conformance.mjs examples/provider-pack/external.mjs
node scripts/conformance.mjs examples/provider-pack/tool-dependency.mjs --run
```

独立示例见 [examples/standalone-plugin](examples/standalone-plugin/README.md)，pack 示例见
`examples/provider-pack/`（含自带机器前提的 `tool-dependency.mjs`）。`--run` 会通过独立的 setup flow
真跑 pack 的公开契约（临时项目根 + fake ports），仍不加载 DSH 宿主。

## 版本

与根包各自独立发版：本包由 `sdk-v*` 触发先发，根包由 `plugin-v*` 触发并依赖当时已发布的 SDK
版本。契约变化随 SDK semver 发布，不维护第三套契约版本常量；
机器可校验面用 `scripts/closed-set.mjs --write/--check` 生成的 `contracts/closed-set.json` 对账。
发布时先发本包（`sdk-v*`），再发根包（`plugin-v*`）；见 [docs/RELEASE.md](../../docs/RELEASE.md)。
