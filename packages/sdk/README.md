# @morning-start/dsh-context-enhance-sdk

宿主侧 Provider 运行时，供根 bundle [`@morning-start/dsh-context-enhance`](../../README.md) 使用：
它把数据驱动的 Provider 目录变成可按加载策略启停的 MCP 实例、技能与工具管线，并负责
Provider 的自动初始化。

本包是 pnpm workspace 里的库包（`packages/sdk`），根包以 `workspace:^` 依赖它，二者版本
保持一致。纯 ESM JavaScript，无构建步骤，无运行时第三方依赖；`node --test test/*.test.mjs`
运行 67 项单测（使用内存假宿主，不启动 DSH）。

## 入口

| 子路径 | 内容 |
|---|---|
| `@morning-start/dsh-context-enhance-sdk` | 全部导出（下列内容的合集） |
| `./catalog` | `loadCatalog(rootDir)`：读取 `providers/*/provider.json` 与 `SKILL.md`，校验 manifest 并返回 `{ providers, problems }` |
| `./hub` | `createHub({ ctx, config, providers, … })`、`ROW_ID`、`HubError`、`LIMIT_SPECS`：生命周期事件路由、加载策略装配、状态合并、DSH 工具管线路由 |
| `./scopes` | `defaultScopeDefinitions` / `resolveScope`：`global`（CodeGraph）、`project`（Serena / Sidegraph）、`session`（Context Mode）三种加载策略 |
| `./pipelines` | 工具管线适配器注册表；内置 Context Mode 适配器（大读取拒绝、大结果索引替换、压缩后恢复） |
| `./bootstrap` | 自动初始化执行器：`createBootstrap`（按 `provider + 项目根` 单飞、`retry` / `refresh` 选项、按根取消）、`bootstrapDefinitions`（codegraph / serena / sidegraph）、`INSTALL_CHOICES` 与 `askInstallChoice`（原生安装授权问题） |
| `./lifecycle` / `./lifecycle/contract` / `./lifecycle/tools` | 项目初始化服务 `createLifecycleService`（ledger + probe 判定、并发池）；工具生命周期契约 `defineToolLifecycle` 与主机工具契约 `defineHostTool`；内置工具实现 `toolLifecycles` / `toolLifecycleOf` |
| `./lifecycle/machine` / `./lifecycle/machine/manager` | `hostToolDefinitions` / `hostToolOf`；`createHostToolManager`（按 key 单飞、串行车道、waiter 取消、PATH overlay） |
| `./commands` | `/enhance init|status|retry|cancel|help` 的人命令：`createEnhanceCommand`、`parseEnhanceCommand`、`registerCommands(ctx, hub)` |
| `./http` | `registerHttpApi(ctx, hub)`、`handleApiRequest(req, res, hub)`：`/api/context-enhance/*` 路由实现 |
| `./skills` | `buildSkillRegistration(provider, skill, serverName)`：把 `SKILL.md` 变成 DSH 技能注册项 |
| `./frontmatter` | `parseFrontmatter(text)`：轻量 front matter 解析 |
| `./taxonomy` / `./errors` | 类别与风险标签、`HubError` |

## 与根包的分工

- 根包（仓库根目录）：`index.js`（DSH Host 入口 + `Config` Schema）、`client.js`（设置页）、
  `providers/`（内置 Provider 清单与技能）、`locale/`、`scripts/check.mjs`。
- 本包：上述运行时实现与单元测试（`test/`）。根包 `index.js` 只做：

  ```js
  import { loadCatalog, createHub, ROW_ID, registerHttpApi, createBootstrap, registerCommands } from '@morning-start/dsh-context-enhance-sdk'
  ```

  根包把 `ctx.get('userQuestions')` / `installConsent` 接到 `createBootstrap`，调用
  `registerHttpApi(ctx, hub)` 与 `registerCommands(ctx, hub)`（后者通过可选 `ctx.inject(['commands'])`
  注册 `/enhance`，没有命令面的宿主自动跳过）。

## 版本

与根包锁步发布（同一 `version`）。发布时先发本包，再发根包；见
[docs/RELEASE.md](../../docs/RELEASE.md)。
