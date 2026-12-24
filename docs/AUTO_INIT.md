# 自动初始化（Provider Auto-Init）

目标：**用户打开某个 Provider 的开关，就等于同意使用它**。会话首次真正使用该 Provider 时，
Hub 在后台自动完成它的初始化（建索引、生成项目配置、构建图谱、追加 `.gitignore`），并在之后
按需刷新。用户不需要自己去终端跑 `codegraph init`、`serena project index`、`graphify update`
或 `sidegraph-init`。

系统级工具（`codegraph` CLI、`uv`、`graphify` 引擎）缺失时是唯一默认需要确认的事：问题里
给出**确切的安装命令**，由用户选择「让 Agent 安装」还是「我自己安装」（也可以跳过或记住
「总是让 Agent 自动安装」）。提问通过 DSH 原生 `ctx.userQuestions.ask({ agent, signal,
questions })` 发起，与 `ask_user_question` 使用同一套界面与回答结构。

## 1. 原则

- **开关即授权**：Provider 自身的初始化步骤自动执行，不额外询问。
- **缺工具先问，并给出命令**：问题包含安装命令、影响说明与四个选项：
  `让 Agent 安装` / `我自己安装` / `总是让 Agent 自动安装` / `跳过`。
  - 选「让 Agent 安装」：Agent 执行固定的安装命令（不经 shell 拼接，参数写死），完成后继续。
  - 选「我自己安装」：不执行任何命令；卡片进入 `needs-install`，显示安装命令与
    「我已安装，重新检查」按钮；用户安装完点它即重新检测。
  - 选「总是让 Agent 自动安装」：本次由 Agent 安装，并把同意写入插件配置 `installConsent`
    （volatile dict，通过 `settings.update` 持久化；写入失败时至少在本进程内记住）。
  - 选「跳过」：状态 `skipped`，不启动依赖它的 MCP；随时可在卡片上重试。
  - 自由文本回答不会被执行（只允许固定的安装命令）；按「我自己安装」处理并把文字记入日志。
  - 没有可用的提问服务 / 没有 live root agent / 提问失败：不阻塞，降级为 `needs-install`
    并展示安装命令（用户自行安装后点重新检查）。
- **异步、不阻塞回合**：初始化在后台进行，写入卡片状态；需要索引/图谱的 Provider（CodeGraph、
  Sidegraph）要等初始化 `ready` 后才注册其 MCP 实例；Serena 的 MCP 立即启动，索引在后台预热。
- **单飞 + 幂等**：按 `provider + 规范化项目根`（Windows 忽略大小写）去重，同一项目只跑一个
  任务；并发的会话/激活共用同一个 Promise；`ready` 结果在 `refreshMs`（默认 10 分钟）内复用，
  超时后在下一次激活时后台刷新。
- **不写宿主 hooks**：Sidegraph 一律 `--no-hooks --no-settings`（不写 git hooks、不写
  `.claude/settings.json`、没有交互式提示）；CodeGraph `init -y` 只建 `.codegraph/`；
  Serena 由上游自己生成 `.serena/`。
- **失败降级**：失败不终止会话；卡片显示错误、命令、日志（≤2 KB）与重试按钮；失败 / 跳过 /
  `needs-install` 不会在后续激活时自动重试（避免反复弹问），只在用户点重试时重跑。
- **取消**：关闭 Provider 时中止该 Provider 运行中的任务（子进程按进程树结束）并清空状态；
  重新开启后在下次激活时重新开始。会话关闭不取消已启动的任务。
- **只跑固定命令**：所有命令与参数来自内置定义；输出截断后只保存在内存状态里，不写入仓库。

## 2. 各 Provider 的初始化

### CodeGraph（全局策略，索引按项目）

- 触发：开启后会话首次进入模型回合；根 = 会话 cwd 向上最近的 `.git`，没有则 cwd。
- 缺少 `codegraph` CLI：提问并展示 `npm install -g @colbymchenry/codegraph@1.6.7`；选 Agent 安装
  则执行它，并在安装后必要时追加 `npm prefix -g` 所在 bin 目录到本次任务的 PATH；安装后仍找不到
  命令 → `failed` 并提示重开 DSH。
- 步骤：`<root>/.codegraph` 不存在 → `codegraph init -y <root>`（非交互，只建索引，不装 hooks）；
  已存在 → `codegraph sync <root>`（增量刷新）。
- 就绪：`.codegraph/` 存在；之后才注册全局 MCP（`codegraph serve --mcp`）。
- 超时：init 5 分钟、sync 3 分钟、安装 10 分钟。

### Serena（项目级，不门控）

- 触发：开启后会话首次进入项目根（`projectRoot: serena` → 最近的 `.serena/project.yml` 或 `.git`）。
- 缺 `uv`/`uvx`：提问并展示官方安装命令（Windows `powershell -ExecutionPolicy ByPass -c "irm
  https://astral.sh/uv/install.ps1 | iex"`；其它平台 `curl -LsSf https://astral.sh/uv/install.sh | sh`），
  选 Agent 安装则执行，并把 `~/.local/bin` 等候选目录加入 PATH。
- 步骤：`uvx --from serena-agent==2.1.0 --python 3.13 serena project index .`。实测该命令在项目
  未配置时会**自动创建** `.serena/project.yml`、`project.local.yml`、`.gitignore`、`memories/`，
  并完成符号索引（MCP 启动同样会生成配置，两条路径都幂等）。
- 就绪：`.serena/project.yml` 存在。MCP 实例不等索引（`gated: false`）。
- 降级：索引失败或超时但 `.serena/project.yml` 已存在 → `ready` 并附提示「索引未完成，MCP 仍可用」；
  连配置都没有 → `failed`，可重试。超时 5 分钟。

### Sidegraph（项目级，门控）

- 触发：开启后会话首次进入项目根（`projectRoot: git`）。
- 步骤（全部幂等）：
  1. 缺 `graphify` 命令：提问并展示 `uv tool install "graphifyy==0.9.90"`。用户选 Agent 安装时，
     若 `uv/uvx` 也缺失则先走 uv 的安装提问；安装后用 `uv tool dir --bin` 找到 uv 的 bin 目录，
     加入本次运行时的 PATH（并记在 bootstrap 服务的共享目录里，**后续刷新/重试仍然找得到**，
     即便它不在 DSH 进程继承的 PATH 上）。安装后用 `ctx.which('graphify')` 重新确认。
  2. `graphify update .`（cwd = 项目根，env `GRAPHIFY_NO_AUTO_REFRESH=1`，超时 10 分钟）。
     若失败但已有 `graphify-out/graph.json` → 继续并带提示；否则 `failed`。
  3. 在根 `.gitignore` 追加 `graphify-out/`（已存在等价行/注释则不加；保留原内容与无换行结尾）。
  4. `.sidegraph` 不存在时运行
     `uvx --from sidegraph==0.41.0 --python 3.13 sidegraph-init --no-hooks --no-settings`
     （`--no-hooks` 不装 git hooks；`--no-settings` 不写 `.claude/settings.json` 且不出现交互提示；
     在真实 git 仓库的探针里，该命令还会写 `.ignore` 让搜索跳过 `.sidegraph/`，并记录 git config
     `sidegraph.graphRefresh=false`）。
  5. 验证 `.sidegraph/` 与 `graphify-out/graph.json` 都存在 → `ready`，随后才注册项目 MCP
     （`sidegraph-mcp`）；否则 `failed`。
- 超时：graphify update 10 分钟、sidegraph-init 5 分钟、安装 10 分钟。
- 领域命名（domain naming）仍不在自动初始化范围内（内容决策，后续由用户在会话中用
  `sidegraph-name-domains` 触发）。

### Context Mode（会话级）

无需初始化：MCP 进程首次启动时自动创建项目数据库；journal 在首个用户提示写入；索引按需生成。
不变。

## 3. 实现位置

宿主侧运行时位于 workspace SDK 包 `packages/sdk`（`@morning-start/dsh-context-enhance-sdk`）；
根 `index.js` 只负责 DSH Host 接线与 `Config`（`ctx.userQuestions`、`installConsent`），
`client.js` 是设置页。下表路径相对仓库根。

| 位置 | 作用 |
|---|---|
| `packages/sdk/src/bootstrap/shell.js` | PATH 查找（`whichSync`，支持额外目录与 Windows PATHEXT）、`createExec`（固定 argv、Windows `.cmd` 包装、进程树超时/中止、输出截断、stdin 关闭） |
| `packages/sdk/src/bootstrap/questions.js` | `buildInstallQuestion` / `askInstallChoice`：构造原生问题（含命令代码块与四个选项），把 label 映射为动作；无服务/失败时返回 `manual` |
| `packages/sdk/src/lifecycle/contract.js` | `defineToolLifecycle`：每个工具只实现自己有的阶段（`machine?` / `project?` 可选分组），加载时校验 |
| `packages/sdk/src/lifecycle/tools/*.js` | CodeGraph / Serena / Sidegraph 的 `project.probe` + `project.setup` 实现（Context Mode 只声明机器前置）；共用步骤在 `shared.js`，`REFRESH_MS` / `GRAPHIFY_VERSION` / `ensureGitignoreEntry` 从这里再导出 |
| `packages/sdk/src/lifecycle/service.js` | `/enhance` 后端的项目初始化服务：只挑已开启且有 `project` 阶段的工具、按 Provider 解析 root、init/status/retry/cancel |
| `packages/sdk/src/commands.js` | `/enhance init|status|retry|cancel|help` 的注册、解析与文本摘要（`ctx.inject(['commands'])` 可选注册） |
| `packages/sdk/src/bootstrap/definitions.js` | 兼容再导出（旧名字指向同一批 lifecycle 对象） |
| `packages/sdk/src/bootstrap/runner.js` | 单飞状态机、步骤日志、提问包装与「总是允许」、共享 bin 目录、`ensure/view/roots/retryProvider/cancel/shutdown` |
| `packages/sdk/src/bootstrap/index.js` | 导出入口 |
| `packages/sdk/src/scopes/global.js` | CodeGraph：门控（ready 后才 `startInstance`）、`primaryAgent`、关闭时 `cancelBootstrap`；根解析改用 `scopes/root.js` 的 `providerRootFor` |
| `packages/sdk/src/scopes/root.js` | 策略与初始化的共用根解析：全局用 git 根、项目按 `projectRoot` 标记、会话用 cwd |
| `packages/sdk/src/scopes/project.js` | 项目实例拆成 `ensureInstanceFor`（不注册）与 `startInstance`（门控后注册）；`ensureBootstrapFor` 在每次绑定时触发；`view` 对未启动实例报 `waiting`；关闭时取消 |
| `packages/sdk/src/hub.js` | 新选项 `bootstrap`；`host.ensureBootstrap/cancelBootstrap/bootstrapView`；`state.providers[].bootstrap`；`retry()` 先重跑非 ready 的初始化再走策略重试；`shutdown()` 释放 |
| `packages/sdk/src/catalog.js` | 校验 `provider.json` 的 `bootstrap` 必须是已知定义之一 |
| `providers/*/provider.json` | CodeGraph / Serena / Sidegraph 增加 `bootstrap` 字段与更新后的前置说明；Context Mode 不变 |
| `index.js` | 创建 bootstrap 服务（`ctx.userQuestions`、`installConsent` 读写），Config 新增 `installConsent`（volatile dict），传入 `createHub` |
| `client.js` | 卡片初始化状态行（中英）、需安装提示、命令代码块、日志 `<details>`、重试按钮文案（`重试初始化` / `我已安装，重新检查`）、初始化进行中时轮询刷新；页首说明更新 |

`state.providers[].bootstrap` 结构（仅启用时非 null）：

```json
{
  "state": "checking | asking | running | ready | failed | needs-install | skipped",
  "step": "正在建立 CodeGraph 索引…",
  "message": "失败原因或降级提示",
  "command": "需要用户执行或已执行的命令（可见时）",
  "root": "<项目根>",
  "log": "最近 ≤2000 字符的步骤日志",
  "updatedAt": 1234567890
}
```

多个项目根时聚合优先级：`asking` > `failed` > `needs-install` > `running` > `checking` >
`skipped` > `ready`。

## 4. 状态机

```
idle ──首次激活──> checking ──无需操作/成功──> running ──成功──> ready
                        │                        │
                        ├─缺工具──> asking ──让 Agent 安装──> running
                        │              ├─我自己安装──> needs-install ──「重新检查」──> checking
                        │              ├─总是让 Agent 安装（记住）──> running
                        │              └─跳过──> skipped ──「重试初始化」──> checking
                        └─失败/超时──> failed ──「重试初始化」──> checking
```

- 同一 `provider + root` 同时只有一个任务；后续 `ensure()` 复用同一个 Promise。
- `ready` 且 `now - finishedAt < refreshMs`（默认 10 分钟）时直接复用；超过后下一次 `ensure()`
  启动一个刷新任务（CodeGraph → `sync`；Serena → 再索引；Sidegraph → `graphify update`，
  store 已存在不重建）。刷新失败状态为 `failed`，但已经运行中的 MCP 实例不被停止。
- `retryProvider(providerId, agent?)` 只重跑 `failed / needs-install / skipped` 的任务，使用记录里
  最近一次会话的 agent 提问（缺省时用策略给出的 `primaryAgent`；没有 agent 时无提问降级）。
- 关闭 Provider：`cancel(providerId)` 中止并删除该 Provider 的所有记录，卡片不再显示；
  重新开启后下一次激活重新开始。

## 5. 失败与提问示例（实际文案）

- Sidegraph 缺 Graphify：
  - 标题：`Sidegraph 需要 Graphify 引擎`
  - 问题：`Sidegraph 需要 Graphify 引擎来构建代码图谱，但本机 PATH 中没有找到 graphify。是否让 Agent 安装？`
  - 详情：作用说明 + 代码块 `uv tool install "graphifyy==0.9.90"`
  - 选项：`让 Agent 安装` / `我自己安装` / `总是让 Agent 自动安装` / `跳过`（各带一句说明）
- 缺 uv：标题 `uv 工具运行器安装授权`，问题含 `Serena 需要 uv 工具运行器…`，详情为官方安装命令。
- 缺 CodeGraph CLI：标题 `CodeGraph 命令行工具安装授权`，命令
  `npm install -g @colbymchenry/codegraph@1.6.7`。
- 失败卡片：`初始化失败：<原因>` + `请在终端执行` + 命令 + `查看初始化日志` + `重试初始化`。
- `needs-install` 卡片：`需要先安装` + 提示 + 命令 + `我已安装，重新检查` + 日志。

## 6. 测试与验收

- 单测 `test/bootstrap.test.mjs`（17 个）覆盖：
  - 问题标签→动作映射、自由文本不可执行、无提问服务降级 manual；
  - Sidegraph：缺 graphify 提问→Agent 安装→graphify update（带 `GRAPHIFY_NO_AUTO_REFRESH=1`）→
    `sidegraph-init --no-hooks --no-settings`→ready；自行安装不执行命令且 `needs-install` 带命令、
    工具出现后重试不再提问；跳过不重问；「总是允许」跨项目记住；缺 uv 时先问 uv、先装 uv；
    无提问服务时仍展示命令；**Agent 安装的 uv bin 目录跨任务记住**（刷新不再重问）；
  - CodeGraph：init / 已索引则 sync / 缺 CLI 先问再 npm 安装 / 自行安装 / 失败不自动重试而重试成功；
  - Serena：`project index` 生成 `project.yml`、不门控、缺 uv 先问、索引失败但已有配置时降级 ready；
  - Runner：单飞、10 分钟刷新窗口、取消、关闭、刷新失败保留 MCP、默认 `refreshMs`；
  - `ensureGitignoreEntry` 幂等；`createExec` 真实进程退出码 / 超时 / 中止 / 命令不存在。
- Hub 集成（`test/hub.test.mjs` 中 3 个）：门控的项目实例在 ready 前不注册并呈 `waiting`、
  `state.bootstrap` 完整、MCP 失败重试不重跑 ready 的初始化、关闭清状态并取消；全局 CodeGraph
  等 `.codegraph` 建好后才注册 MCP、debounce 内不重跑；缺工具时卡片得到 `needs-install` 与命令。
- 全量：`npm test` 48 项通过；`node scripts/check.mjs` 通过。
- 沙盒真实验收（`enhance`，项目 `projB`，真实模型回合 + 设置页）：
  1. 设置页开启 CodeGraph / Serena / Sidegraph。
  2. 在会话里发一条消息：CodeGraph 自动 `codegraph init -y <root>`（`.codegraph/` 生成，MCP 1 个工具）；
     Serena 自动 `serena project index .`（`.serena/project.yml` 等生成，MCP 22 个工具）。
  3. Sidegraph 弹出原生问题卡片，显示安装命令与四个选项；选择「让 Agent 安装」并提交后，
     Agent 成功执行 `uv tool install "graphifyy==0.9.90"`（输出 "Installed 2 executables: graphify, graphify-mcp"）。
  4. 该项目当时没有任何受支持的源码文件：`graphify update .` 以退出码 1 失败（"No code files
     found - nothing to rebuild."），卡片显示 `初始化失败：…`、命令 `graphify update .`、日志与
     「重试初始化」按钮——失败路径符合预期。
  5. 加入两个 JS 源文件、修正「uv bin 目录跨任务丢失」的问题并重启沙盒后再次发消息：
     CodeGraph 走 `sync`（"Synced 2 changed files"）、Serena 索引完成、Sidegraph
     `graphify update .` 生成 `graphify-out/graph.json`、`sidegraph-init --no-hooks --no-settings`
     生成 `.sidegraph/`、`.gitignore` 含 `graphify-out/`；三者卡片都显示「初始化完成」，
     MCP 分别连接 1 / 22 / 27 个工具。未生成 `.claude/`、`.mcp.json`。
- 不回归：原有 28 个单测、`scripts/check.mjs`、发布流程检查全部通过。

## 7. 已知边界 / 后续

- 提问文案目前为中文（界面其余文案中英双语）；如需英文提问可在 `questions.js` 按宿主语言选择。
- 刷新调度是"下一次激活时检查是否超过 10 分钟"，不是后台定时器；没有会话活动时不会主动刷新。
- 「总是允许」持久化依赖宿主的 `settings.update`；宿主没有设置服务时只在当前进程内生效。
- `refreshMs`、各步骤超时与 Graphify 版本是内置常量，暂未做成设置项。
- 仅支持内置定义（`provider.json` 的 `bootstrap` 必须是 `codegraph | serena | sidegraph`）；
  自定义 Provider 若需初始化，要在 `definitions.js` 增加一个定义并登记 id。
