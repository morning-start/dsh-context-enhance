# @morning-start/dsh-context-enhance

> 仓库：[morning-start/dsh-context-enhance](https://github.com/morning-start/dsh-context-enhance)。
> 本地目录名可能仍叫 `dsh-context-lighten`；npm 包名、DSH 插件行 id、设置命名空间与设置页
> 接口为 `dsh-context-enhance` / `context-enhance`。

DeepSeek Harness（DSH）的**上下文能力 Provider 中心**。把 CodeGraph、Sidegraph、Serena 这类
"给会话补上下文"的项目和 Context Mode 这类"减少进入上下文窗口的输出"的项目做成可勾选的
Provider。每个 Provider 有一个**类别**（上下文增强 / 上下文节省 / …）和一种**加载策略**
（全局 / 项目级 / 会话级），卡片上的标签与加载说明由清单和策略一并提供：

| 标签 | 含义 | 内置示例 |
|---|---|---|
| **全局**（`scope: "global"`） | 全局只保留**一个** MCP 实例。**打开开关不启动进程**；启用后，当某个会话首次发起模型回合时才懒启动，所有会话共享；空闲 5 分钟后回收。适合一个进程就能服务任意仓库的工具（例如接受 `projectPath` 的 CodeGraph）。 | CodeGraph |
| **项目级**（`scope: "project"`） | 打开开关**不启动任何进程**；会话首次发起模型回合时按项目根启动，**每个项目根目录一个 MCP 进程**；同一项目的多个会话共享它，不同项目各有独立实例且互相看不到对方的工具与技能。 | Sidegraph、Serena |
| **会话级**（`scope: "session"`） | 打开开关不启动进程；每个 **live 会话**首次发起模型回合时启动自己的实例（cwd 为该会话工作目录），不同会话不共享；会话结束即停止。适合进程内有 session id 状态的 Provider。 | Context Mode |

- 设置页：**设置 → 上下文增强**（Settings → Context enhance）
- 配置持久化：当前 profile 的 Cordis patch（`enabled`）
- 全局与项目级实例在最后一个使用者释放后空闲 5 分钟自动回收；会话级实例随会话释放立即停止；Provider 关闭或插件卸载时立即全部停止

## 仓库布局（pnpm workspace）

本仓库是 pnpm workspace：根包是 DSH 插件 bundle，`packages/sdk` 是唯一的库包。

- `packages/sdk` — `@morning-start/dsh-context-enhance-sdk`：SDK 与宿主侧 Provider 运行时。
  `./kit` 是独立可用的契约/端口/流程（不依赖 DSH，可被第三方插件单独使用）；`./integration` 是
  `defineProviderPack` + `connectProvider` / `registerProviderOn` 接入面；`./dsh` 适配 DSH 服务；
  `./runtime` 是 Hub、加载策略、自动初始化、DSH 工具管线与设置页 HTTP API；内置 Provider 的
  生命周期与主机工具定义在根包 `builtin/`（产品内容，不在 SDK 里）。分层、端口与接入示例见
  [docs/SDK.md](docs/SDK.md)。根包通过 `workspace:^`
  依赖它；源码为纯 ESM JS（无构建步骤），子路径导出见
  [`packages/sdk/package.json`](packages/sdk/package.json)，单测在 `packages/sdk/test/`。
- 根目录 — `@morning-start/dsh-context-enhance`：DSH bundle，包含 `index.js`（Host 入口，
  经 `createEnhanceHost` 组装运行时并注册 HTTP API）、`client.js`（设置页）、`providers/`（内置
  Provider 清单与技能）、`builtin/`（内置生命周期与主机工具定义）、`locale/`、
  `scripts/check.mjs`（静态自检）。
- 发布：`@morning-start/dsh-context-enhance-sdk` 与根 bundle 都作为 npm 包发布；SDK 先发，
  根包以 `^版本` 依赖它。tag 发布时两者的 `version` 必须一致、等于 tag 去掉 `v`。
  详细发布说明见 [docs/RELEASE.md](docs/RELEASE.md)（若存在）。

## 功能

- **按 Provider 开关**：每张卡片一个开关，同时管理该项目的 MCP 服务与技能组。
- **原始仓库 / 官网入口**：卡片标题旁有一个外链图标，指向清单的 `homepage`，在新标签页打开；
  图标带本地化的 `aria-label` 与悬停提示。
- **类别 / 风险标签**：清单的 `category` 决定类别徽标（上下文增强 / 上下文节省 / 记忆 /
  护栏），`risks` 决定红色风险徽标（如「执行本机代码」）；标签中英双语由 Host 随状态返回。
- **标签随策略走**：范围徽标（全局 / 项目级 / 会话级）、等待与就绪状态文案都在策略的 `presentation`
  里（中英双语），随 `state.providers[].presentation` 返回；设置页只负责渲染，不再按
  `scope` 硬编码文案。项目级与会话级都不需要在设置页填目录。
- **懒加载**：打开开关只写配置并注册零成本的技能清单（全局技能 / 会话作用域技能），**不启动
  MCP 进程**。仅打开/恢复一个会话也不会启动；在会话首次发起模型回合
  （`agent/inbox/claimed`，`agent/pre-step` 兜底）时才按需启动，并在会话释放后空闲回收。
- **自动初始化**：打开开关即表示同意该 Provider 自动完成自身初始化。首次使用时 Hub 在后台
  建立索引 / 生成项目配置 / 构建图谱 / 追加 `.gitignore`，并按 10 分钟 debounce 刷新；需要索引
  或图谱的 Provider（CodeGraph、Sidegraph）等初始化 `ready` 后才注册 MCP，Serena 立即启动并在
  后台预热索引。缺少系统级工具（`codegraph` CLI、`uv`、Graphify 引擎）时通过 DSH 原生提问卡片
  **展示安装命令**，由用户选「让 Agent 安装」或「我自己安装」（可记住"总是让 Agent 安装"）；
  卡片显示初始化状态、需要执行的命令、日志与重试 / 我已安装重新检查。详见
  [docs/AUTO_INIT.md](docs/AUTO_INIT.md)。
- **一次性项目初始化（`/enhance`）**：会话里输入 `/enhance init`（可跟 Provider 名与
  `--refresh`）会初始化当前项目里所有已开启且支持项目初始化的功能，并汇总逐项结果；已就绪的
  跳过并标出「本次跳过」，失败 / 待装 / 跳过项会被显式重试。还有 `/enhance status|retry|cancel|help`。
  初始化完成后对发起会话走一次正常激活以预热 MCP。每个工具通过 `defineToolLifecycle` 只实现
  自己有的生命周期阶段（机器前置 / 项目阶段都可缺省，例如 Context Mode 没有项目阶段）；
  设计、边界与实测见 [docs/LIFECYCLE.md](docs/LIFECYCLE.md)（阶段 1）与
  [docs/LIFECYCLE-NEXT.md](docs/LIFECYCLE-NEXT.md)（阶段 2 与阶段 3 主体已实现：共享主机工具
   单飞、ledger 跨重启、并发池、`/api/context-enhance/init|cancel`）。
  双语问题/命令文本与 Agent 工具尚未做。
- **全局只保留一个**：任意会话的首次回合启动唯一全局实例，所有会话共享；按使用它的会话计数，
  最后一个使用者释放后 5 分钟停止（下次使用再启动）。技能保持注册到全局层，开销可忽略。
- **项目级按会话工作目录启动**：监听 `agent/created` / `agent/disposed`、`agent/inbox/claimed`，
  读取会话工作目录并解析项目根；首个模型回合才启动实例，同项目会话复用（引用计数）。
- **同一项目根只启动一个**：投影键是规范化 + 解析后的项目根（Windows 忽略大小写），并发的
  子代理、同项目的多个会话共享同一个 MCP 进程与连接。
- **会话级按会话隔离**：`scope: "session"` 为每个 live 会话启动独立实例，cwd 取会话工作目录；
  不同会话的实例名、技能与工具可见性都隔离，适合 Context Mode 这类会话状态在进程内的 Provider。
- **会话级隔离**：目标会话只看到自己项目的 MCP 工具（`mcp__<实例名>__*`）与技能；其它项目的
  工具通过 Agent 作用域的 `tools.restrict({ deny })` 隐藏，技能通过 Agent 作用域注册。
- **会话切换目录**：`agent/pre-step` 时重新解析项目根，必要时切换到该项目的实例（下一模型步
  生效）；会话级实例也会在 cwd 变化时重建。
- **状态可见**：未开启 / 等待会话工作目录 / 连接中 / 已连接（项目数、工具数）/ 重连中 / 失败；
  失败可点「重试连接」。
- **即时生效**：开关写入插件的 volatile Config，不重载插件；Host 收到
  `loader/volatile-update` 后对账。
- **目录数据驱动**：Provider 的范围、项目根解析方式、MCP 启动方式、技能目录都在
  `providers/<id>/provider.json`；见 [docs/PROVIDERS.md](docs/PROVIDERS.md)。
- **DSH 工具管线**：Provider 可用清单的 `toolPipeline` 挂接插件内置适配器，通过 DSH 原生的
  `tools/pre-execute`、`tools/post-execute`、`tools/result` 事件拦截与改写工具调用/结果。
  Context Mode 适配器会在整文件读取过大时拒绝并给出 `ctx_execute` 调用示例，并把大段文本结果
  索引后替换为 `ctx_search` 指针（见下文「Context Mode 集成范围」）。
- **加载策略可插拔**：全局 / 项目级 / 会话级分别位于 `packages/sdk/src/scopes/global.js` /
  `project.js` / `session.js`；新增一种加载方式只需新增一个策略模块并在
  `packages/sdk/src/scopes/index.js` 注册，Hub 与设置页都不用改。
- **中英双语**：插件元数据、设置页界面与 Provider 描述均有 `en` / `zh`。

## 内置 Provider

| Provider | 类别 | 范围 | MCP 启动方式（上游） | 技能 | 前置条件 |
|---|---|---|---|---|---|
| **CodeGraph** 1.6.7 | 上下文增强 | 全局 | `codegraph serve --mcp`（stdio） | 1 个：`codegraph-explore` | `codegraph` CLI（缺失时询问并展示 `npm i -g @colbymchenry/codegraph@1.6.7`，可由 Agent 安装）；首次使用自动 `codegraph init`，已有索引则 `sync` |
| **Serena** 2.1.0 | 上下文增强 | 项目级 | `uvx --from serena-agent==2.1.0 --python 3.13 serena start-mcp-server --context=ide --agent-interface tools --project-from-cwd …`（stdio，关闭 web dashboard） | 1 个：`serena` | `uv/uvx`（缺失时询问，可由 Agent 安装）与 Python 3.13；首次使用自动 `serena project index` 并生成 `.serena/project.yml` 等项目配置；部分语言需要对应运行时或语言服务器 |
| **Sidegraph** 0.41.0 | 上下文增强 | 项目级 | `uvx --from sidegraph==0.41.0 --python 3.13 sidegraph-mcp --repo-root`（stdio）；工具按需加载，先调用 `mcp__<server>__load_tools` | 14 个：`sidegraph-explain-why`、`sidegraph-record-decision` 等 | `uv/uvx`、git 与 Graphify 引擎（`graphifyy==0.9.90`，缺失时询问并展示安装命令，可由 Agent 安装）；首次使用自动 `graphify update .`、追加 `.gitignore`、`sidegraph-init --no-hooks --no-settings` |
| **Context Mode** 2.2.24 | 上下文节省 | 会话级 | `npx --yes context-mode@2.2.24 server --agent gemini`（stdio；DSH 工具管线适配） | 1 个原创使用技能：`context-mode-usage` | Node ≥ 24.15.0 与 `npx`；首次使用拉取 npm 包；`ctx_execute` 会在本机执行代码 |
| **DeepWiki** | 上下文增强 | 全局 | `https://mcp.deepwiki.com/mcp`（streamable-http） | 1 个使用技能：`deepwiki-usage` | 免费远程 MCP，无需凭据或本地安装；仅公开 GitHub 仓库，需要网络 |
| **Context7** | 上下文增强 | 全局 | `https://mcp.context7.com/mcp`（streamable-http） | 1 个使用技能：`context7-usage` | 免费托管 MCP，无需凭据或本地安装；API key 可选（更高限额）；需要网络 |
| **Semgrep** 1.190.0 | 护栏 | 项目级 | `uvx --from semgrep==1.190.0 --python 3.13 semgrep mcp`（stdio）；工具按需加载，先调用 `mcp__<server>__load_tools` | 1 个使用技能：`semgrep-scan` | `uv/uvx`；首次使用拉取固定版本 Semgrep；本地扫描无需账号，平台类工具需要宿主提供 `SEMGREP_APP_TOKEN` |
| **Context Engineering** | 上下文增强 | 纯技能 | 无 MCP / 无进程 | 1 个原创工作流技能：`context-engineering` | 只注册技能；不提供记忆写入、历史压缩或外部工具 |

清单与文案见 [providers/codegraph/provider.json](providers/codegraph/provider.json)、
[providers/serena/provider.json](providers/serena/provider.json)、
[providers/sidegraph/provider.json](providers/sidegraph/provider.json)、
[providers/context-mode/provider.json](providers/context-mode/provider.json)、
[providers/deepwiki/provider.json](providers/deepwiki/provider.json)、
[providers/context7/provider.json](providers/context7/provider.json)、
[providers/semgrep/provider.json](providers/semgrep/provider.json)、
[providers/context-engineering/provider.json](providers/context-engineering/provider.json)。

**关于"技能"来源**

- Sidegraph 上游自带 14 个技能，本插件原样内置（`providers/sidegraph/skills/`），注册时加
  `sidegraph-` 前缀并前置一段 DSH 运行说明（工具名映射为 `mcp__<server>__<tool>`，没有
  Claude Code / Codex hooks，`/sidegraph:<name>` 对应 DSH 技能 `sidegraph-<name>`）。
- CodeGraph 上游只提供 MCP 服务器说明（其安装器把它写进 `AGENTS.md`），没有面向终端用户的
  Skill 文件。本插件提供 `codegraph-explore` 技能：内容按上游 MCP 说明整理，调用实际注册的
  `mcp__<server>__codegraph_explore`，不包含自动索引行为。
- Serena 上游不提供 Claude Skill，而是通过 MCP 服务器说明和 `initial_instructions` 工具给出
  使用手册。本插件提供原创的 `serena` 技能：提醒模型先调用
  `mcp__<server>__initial_instructions` 并遵循手册，同时说明 DSH 的 `mcp__<server>__` 工具
  命名映射。没有搬运 Serena 的代码或手册原文。
- Context Mode 上游只带 `/ctx-doctor`、`/ctx-stats`、`/ctx-upgrade` 三个管理型 skill；本插件
  不搬运它们，而是提供原创的 `context-mode-usage`：说明何时调用 `ctx_execute` /
  `ctx_batch` / `ctx_index` / `ctx_search`，以及 Hub 自动拦截了哪两类情况。
- 因此这里的"技能"不是把 Claude Code 插件原封不动搬过来：普通 Provider 只绑定 MCP 工具 +
  技能文本；Context Mode 另有一个**随本插件发布的 DSH 工具管线适配器**，把上游的
  PreToolUse / PostToolUse 逻辑映射到 DSH 原生事件，不安装任何宿主的 hooks 文件 / slash
  命令 / 自动注入。

## 使用

1. 安装插件（见下文「安装与开发」），打开 **设置 → 上下文增强**。
2. 打开开关（**都不会立即启动进程**，只写入启用状态并准备技能）：
   - **CodeGraph（全局）**：状态为「已开启 · 会话使用时启动」。任意会话第一次发起模型回合时
     启动唯一全局实例（或复用已有同名 MCP）；此后所有会话共享。状态变为
     「MCP 已连接 · N 个工具」。
   - **Serena / Sidegraph（项目级）**：状态为「已开启 · 按会话项目根启动」。当某个会话发起
     模型回合时，按它的项目根启动一个 MCP 进程；状态变为
     「MCP 已连接 · N 个项目 · M 个工具」。
   - **Context Mode（会话级）**：状态为「已开启 · 按会话启动」。当某个会话发起模型回合时，
     为它启动独立的 `npx --yes context-mode@2.2.24 server --agent gemini` 进程；状态变为
     「MCP 已连接 · N 个会话 · M 个工具」。不同会话不会共享这个进程，`ctx_upgrade` /
     `ctx_doctor` 会被隐藏。
   - 仅打开/恢复会话、仅切换开关都不会启动；首个回合才启动。MCP 握手是异步的：技能在启动时
     同步注册，MCP 工具在连接完成后进入工具列表（通常下一次模型步骤 / 下一回合可见）。
     同时 Hub 开始后台**自动初始化**（见 [docs/AUTO_INIT.md](docs/AUTO_INIT.md)）：CodeGraph
     自动 `init`（已有索引则 `sync`）、Serena 自动生成 `.serena/` 并预热索引、Sidegraph 自动构建
     图谱并初始化 `.sidegraph/`。缺少 `codegraph` CLI / `uv` / `graphify` 时，会话里会出现原生
     提问卡片，列出安装命令与「让 Agent 安装 / 我自己安装 / 总是让 Agent 自动安装 / 跳过」；
     选择自己安装时卡片显示命令与「我已安装，重新检查」。初始化成功 / 失败 / 需要安装都显示在
     卡片状态行下方（含命令、日志与重试）。
3. **项目根如何确定**：从会话工作目录向上找——Serena 找最近的 `.serena/project.yml` 或 `.git`，
   Sidegraph 找最近的 `.git`；找不到就用会话工作目录本身。因此 `repo/` 与 `repo/pkg/` 的会话
   解析到同一个项目根，共享同一个实例。
4. **多个会话**：同一项目根的两个会话共享一个进程与连接；不同项目根各自一个进程，并且会话只
   能看见自己项目的工具与 14 / 1 个技能。子代理同样按 cwd 复用。Context Mode 例外：它是
   会话级，同一项目根的每个 DSH 会话也会各自启动一个实例。
5. **会话关闭**：最后一个使用该项目的会话释放后，实例保持 5 分钟热态供重开复用，随后自动卸载；
   下次使用再懒启动。全局实例同理（按使用它的会话计数）；会话级实例随该会话立即停止。
6. **切换目录**：会话中途切换工作目录后，下一次 `agent/pre-step` 会按新项目根重新绑定（会话级
   Provider 会用新 cwd 重建自己的实例）。
7. **关闭开关**：该 Provider 的实例、技能、工具过滤立即撤销（会话内的旧技能文本随历史保留，
   直到下一轮或压缩）。若 MCP 报错，修正后点「重试连接」，项目级 / 会话级会为所有在线会话
   重建实例。
8. **一次性初始化（`/enhance init`）**：在会话里运行 `/enhance init`，会把当前会话项目根下
   所有已开启且支持项目初始化的功能（CodeGraph / Serena / Sidegraph）初始化一次并汇总；
   已就绪的跳过（ledger 记录 + 产物 probe 双确认，重启后仍有效），`--refresh` 强制重跑。
   `/enhance status` 只读查看，`/enhance retry` 重试未就绪项，`/enhance cancel` 取消进行中的
   任务，`/enhance help` 列出用法。它只处理当前会话对应的项目根。设置页只保留 Provider 开关、
   连接状态与高级限制，不再展示项目初始化的列表与按钮；初始化通过会话里的 `/enhance` 命令或
   后台自动流程进行。Provider 卡片上的初始化摘要仍然保留。Context Mode 会显示「无需项目初始化」。

配置里只需要 `enabled`（一般由设置页保存，不需要手写）：

```yaml
- id: dsh-context-enhance
  name: '@morning-start/dsh-context-enhance'
  config:
    enabled:
      codegraph: true
      serena: true
      sidegraph: true
      context-mode: true
    readDenyBytes: 16384
    replaceTriggerBytes: 4096
    idleTtlMinutes: 5
```

后三项可省略（取默认值），一般由设置页「高级设置」保存：`readDenyBytes` / `replaceTriggerBytes`
（1024–1048576 / 256–1048576 字节）与 `idleTtlMinutes`（1–1440 分钟，作用于全局与项目级空闲回收）。

## Context Mode 集成范围

Context Mode 原生插件由 hooks + MCP server + 管理技能组成。本插件用 DSH 原生能力重做其中
与工具调用有关的部分：

- **启动**：`scope: "session"`，每个 live 会话在该 Provider 启用后的首次模型回合启动
  `npx --yes context-mode@2.2.24 server --agent claude-code`，`cwd` 为该会话的工作目录。
  上游没有 DSH 适配器，这里借用它的 Claude Code 适配：MCP 实例的 env 里写入
  `CLAUDE_PROJECT_DIR`（会话工作目录）与 `CLAUDE_CODE_SESSION_ID`（DSH 会话 id），
  让 MCP 工具与 hook 进程落到同一个项目数据库和同一批 journal 行。仍隐藏会改宿主配置的
  `ctx_doctor` / `ctx_upgrade`。
- **SessionStart 等价**：会话首次进入模型步骤时，通过上游 hook 协议取回
  `SessionStart(startup)` 的提示（「本会话可能有历史，可调用 `ctx_resume`」），作为一条
  user 消息注入该步骤；工具名前缀改写为实际的 `mcp__<实例名>__ctx_resume`。只注入一次。
- **UserPromptSubmit 等价**：`agent/inbox/claimed` 收到 `source.kind === "user"` 的真实用户
  提示时，异步调用 `context-mode hook --agent claude-code` 写入 journal（不阻塞当前回合）；
  注入的运行时上下文、技能等非用户消息不会记入。
- **压缩后恢复**：监听 `session/event` 的 `compaction/end` 标记会话；下一次进入模型步骤
  （`agent/pre-step` 返回 `enter`）时，调用上游 `SessionStart(source: "compact")` 生成状态块
  （≤2 KiB，含最近提示、索引来源、检索词）并追加到该步骤的消息批次；hook 无输出时回退到
  该会话实例的 `ctx_resume`。被拒绝的步骤不会收到注入。
- **自动大文件读取拦截**：`tools/pre-execute` 对 `read` 的整文件读取（未提供 `offset` /
  `limit`）在文件超过阈值（默认 16 KiB）时返回 deny，reason 里给出可直接复制的
  `ctx_execute` 调用示例，同时说明可以用分页读取。显式分页的 `read` 放行。
- **自动大结果外置**：`tools/post-execute` 对超过阈值（默认 4 KiB）的文本结果（非 `read` /
  `read_image`，非 Context Mode 自己的工具）调用该会话实例的 `ctx_index` 写入索引，并把
  文本块替换为「已索引 + 用 `ctx_search` 查询」的短指针：
  - **失败结果**（`isError: true`）同样索引，来源标签带 `:error` 后缀，指针里保留前 300 字符
    预览，模型仍能立即看到失败原因；
  - **混合内容**（文本 + 图片等）只替换文本块，非文本块原样保留在原位置；
  - 没有文本块的结果不处理。`ctx_*` 工具的显式调用仍全部保留。
- **统计**：适配器累计 `intercepted` / `indexed` / `indexedBytes` / `savedBytes` /
  `prompts` / `compactions` / `resumed`，Hub 汇总在线会话与已释放会话，随
  `state.providers[].stats` 返回；设置页卡片显示「已节省约 X · 拦截 N 次 · 索引 M 次」。
- **可调阈值与回收时间**：Config 的 `readDenyBytes`、`replaceTriggerBytes`、`idleTtlMinutes`
  均为 volatile 数值（默认 16384 / 4096 / 5），设置页「高级设置」经 `POST /limits` 保存后立即生效。
- **不做**：不写入任何宿主的 hooks 配置文件；只在 Hub 内通过上游 hook CLI 驱动上述事件。
  Hub 自动拦截的调用不会出现在上游 `ctx_stats` 的 hook 节省统计里（以本插件卡片统计为准）。
  溢出触发的压缩恢复发生在同一步重试内，此时状态块会在下一个 `agent/pre-step` 注入。
- **安全**：`ctx_execute` / `ctx_batch` 以当前用户身份在本机运行代码，不受 DSH 文件沙箱限制；
  卡片上有「执行本机代码」风险徽标。首次使用会下载固定版本 npm 包；需要 Node ≥ 24.15.0。

## 添加更多 Provider

1. 新建 `providers/<id>/provider.json`，填 `name` / `description` / `serverName` / `scope`
   （`global` / `project` / `session`）/ `mcp` / `skills`；项目级可指定 `projectRoot`
   （`cwd` / `git` / `serena`）。其它可选字段：`requirements`、`skillNote`、`category`、
   `risks`、`toolPipeline`、`tools.deny`。
2. 把 `SKILL.md` 放进 `providers/<id>/skills/<name>/`（允许 `resources/`、`scripts/` 等子目录）。
   正文里的 `{{tool:<raw>}}` 与 `{{server}}` 在注册时替换为实际实例的 serverName。
3. 运行 `npm run check`（或 `node scripts/check.mjs`），重新加载插件后设置页会出现新卡片，
   **无需改 Host / Client 代码**。

字段说明、校验规则与示例见 [docs/PROVIDERS.md](docs/PROVIDERS.md)。

如果新增的不是 Provider，而是一种**新的加载方式**：在 `packages/sdk/src/scopes/` 加一个策略模块
（生命周期钩子 + 中英 `presentation`），再登记到 `packages/sdk/src/scopes/index.js` 即可；Hub 只负责
把事件路由给对应策略并合并视图，设置页只渲染策略给的标签与状态文案。接口说明见
[docs/PROVIDERS.md](docs/PROVIDERS.md#新增一种加载策略)。

> 发布后的包不会自动热更新：新增 Provider 后要发新版本（或本地链接开发时重新加载插件 /
> 重启宿主）。普通 Provider 只决定"怎么启动 MCP、附带哪些技能"；需要 DSH 工具管线的
> Provider 只能引用随插件发布的内置适配器，不执行 Provider 目录里的任意代码。

## 工作方式

```
index.js                           Host 入口：Config（enabled / installConsent / 阈值）、inject，调用 SDK 组装 Hub
client.js                          设置页：类别 / 风险 / 范围徽标，状态文案、初始化状态、卡片、开关、轮询
providers/                         CodeGraph / Serena / Sidegraph / Context Mode 的清单、技能与许可证声明
builtin/                          内置生命周期 / 主机工具 / DSH 工具管线（产品内容，SDK 不携带）
builtin/pipelines/index.js        工具管线适配器注册表（根包注入 Hub）
builtin/pipelines/context-mode.js Context Mode 的 pre/post/result 适配器（DSH 事件 → ctx_* 行为）
scripts/check.mjs                  不依赖宿主的静态自检（清单、技能、locale、package files 等）
pnpm-workspace.yaml / pnpm-lock.yaml   workspace 定义与依赖锁

packages/sdk/                      @morning-start/dsh-context-enhance-sdk（workspace 库包）
  index.js                         SDK 入口；子路径导出见 packages/sdk/package.json
  src/catalog.js                   读取 providers/*/provider.json 与技能（scope / category / risks / tools / toolPipeline 校验）
  src/frontmatter.js               SKILL.md 的轻量 front matter 解析（无运行时依赖）
  src/hub.js                       生命周期事件路由 + 策略装配 + 状态合并 + DSH 工具管线路由
  src/scopes/index.js              加载策略注册表（global / project / session）；策略自带 presentation 标签
  src/scopes/global.js             全局策略：单实例、外部复用、懒启动、空闲回收
  src/scopes/project.js            项目级策略：项目根实例池、会话绑定、工具/技能隔离、哈希实例名
  src/scopes/session.js            会话级策略：每个 live 会话独立实例、随会话停止、cwd 变更重建
  src/scopes/shared.js             策略共用工具：MCP 条目构建、状态归一化、中英文案
  src/scopes/root.js               按 Provider 的根解析规则（策略与项目初始化共用）
  src/lifecycle/contract.js        defineToolLifecycle：每个工具只实现自己有的阶段（machine / project 可选）+ 校验
  src/lifecycle/service.js         项目初始化服务：plan / init / start / status / retry / cancel / setups（ledger + probe 判定、并发池、刷新语义）
  src/lifecycle/ledger.js          SetupLedger：storageDomain 持久化（失败降级内存）
  src/lifecycle/machine/manager.js createHostToolManager（DSH 适配包装；主机工具定义由根 builtin/ 注入）
  src/commands.js                  /enhance 命令的注册、解析与文本摘要
  src/bootstrap/runner.js          单飞状态机、问题封装、ctx.requireTool 接线、重试 / 取消 / retry·refresh 选项
  src/bootstrap/questions.js       原生 userQuestions 安装授权问题（含命令与四个选项）
  src/bootstrap/shell.js           PATH 查找与固定 argv 的进程执行（超时、中止、输出截断）
  src/taxonomy.js                  category / risk 的中英标签
  src/http.js                      /api/context-enhance/state（GET）、/toggle、/retry、/limits、/init、/cancel（POST，需登录）
  test/*.test.mjs                  node --test 单元测试（122 项）
```

- **配置**：`Config = Schema.object({ enabled: dict(boolean) })`，`.volatile()` 由 `dsh-settings`
  投影；设置页通过 Host 的 `ctx.settings.update('dsh-context-enhance', …)` 写入。旧版的
  `roots` 字段已不再使用（配置里残留也不会报错）。
- **加载策略注册表**：`packages/sdk/src/scopes/index.js` 暴露 `defaultScopeDefinitions`
  （`{ id, create, normalizeManifest? }`）与 `resolveScope()`。Hub 用注册表把 Provider 分组、
  创建策略，再把每个策略的 `view()` 合并进 Provider 状态；`presentation`（徽标、等待 / 就绪
  文案、是否展示详情与已载入技能数）也由策略提供，并随 `state.providers[].presentation`
  返回。新增一种加载方式不改 Hub / Client。清单校验和 scope 专属字段提取走
  `normalizeManifest()`；`scopeDefinitions` 选项可注入测试用策略或额外策略。
- **全局策略**（`packages/sdk/src/scopes/global.js`）：`plan()` 在启用时确定名字并把技能用
  `ctx.skills.register()` 注册到全局层，但**不启动 MCP**；`ensure()` 在会话首次回合
  （`agent/inbox/claimed` 或 `agent/pre-step`）调用 `ctx.mcpManager.register(name, entry)`
  启动唯一实例，并记录使用者。
  同名外部 MCP（包括独立的 `@deepseek-ai/dsh-mcp-client` 行，按已注册的 `mcp__<name>__*` 工具
  判断；若同名独立行尚未产出工具，则通过 mcp-client 的 serverName 冲突拒绝识别并复用该名字）
  会被复用，禁用行时用 `<name>-enhance` 备用名。`rec.users` 为空的全局实例 5 分钟后停止
  （技能保留）；下次使用再启动。
- **项目级策略**（`packages/sdk/src/scopes/project.js`）：
  - 会话生命周期：`agent/created` 只登记绑定状态，不绑定/不启动；`agent/inbox/claimed`（回合开始）
    和 `agent/pre-step` 由 Hub 调用策略的 `activate()` 绑定启用中的 Provider 并启动实例；
    `agent/disposed` 释放；Hub 启动时扫描 `ctx.agents.list()` 登记已有会话（不启动）。切换目录在下一次
    `agent/pre-step` 重新绑定。
  - 项目根：`realpath` 规范化后向上查找 provider 的 `projectRoot` 标记，Windows 下池键忽略大小写。
  - 实例名：`<provider.serverName>-<sha256(providerId \0 key) 前 12 位>`，保证不同项目/Provider
    的 `mcp__<serverName>__*` 工具名不冲突；技能里的 `{{server}}` / `{{tool:…}}` 替换为该实例名。
  - 进程：`ctx.mcpManager.register(instanceName, { ...mcp, cwd: projectRoot })`；连接/重连仍由
    DSH mcp-client 负责。
  - 会话可见性：用 `@deepseek-ai/dsh-scope` 的 `createScope(ctx, agent)` 生成以该 agent 为 key 的
    作用域上下文（继承本插件的 `skills` / `tools` 注入）：
    - 技能通过该作用域的 `skills.register()` 注册；`ctx.skills.list({ scope: agent })` 只列出该
      会话的 Provider 技能。
    - 其它项目实例的工具用该作用域的 `tools.restrict({ deny: [工具名…] })` 隐藏；每次
      `mcpManager.watch` 状态变化或绑定变化时重建 deny 列表并重新应用。
    - 同一项目根的多个会话各自有技能注册，但共享同一个 MCP 实例与连接。
   - 引用计数：`inst.users` 是使用该实例的 live agent 集合；最后一个释放后 5 分钟
    （`DEFAULT_IDLE_TTL_MS`）卸载；开关关闭/插件卸载立即清理所有定时器并卸载。重新开启开关后
    状态回到「等待使用」，已有会话也要等到下一次模型回合才重新启动实例。
- **策略共用的表现层**：Client 不再按 `scope` 选择文案，而是读取每个 Provider 的
  `presentation.badge` / `waiting` / `detail` / `ready` / `readyNoCount`（`{ en, zh }`），并
  用 `showDetailWhenActive`、`showSkillsLoaded` 决定详情与技能计数的显示位置。新增策略或语言
  只需改策略模块。
- **会话级策略**（`packages/sdk/src/scopes/session.js`）：与项目级同样只在 `activate()`（首次
  `agent/inbox/claimed` / `agent/pre-step`）时登记 MCP 实例与 Agent 作用域技能；实例只属于
  该会话，`agent/disposed` 时立即卸载。实例名带会话与序号哈希，cwd 变更时下一次 `pre-step`
  会替换实例。`refreshRestrictions` 同时应用「其它会话实例的工具」与清单 `tools.deny` 的隐藏。
- **工具管线**（`builtin/pipelines/`，由根包注入 Hub）：Hub 在 `start()` 注册
  `tools/pre-execute` / `tools/post-execute` / `tools/result` 监听；每个 Agent 的活跃
  Provider 实例通过 `attachCapabilities()` / `detachCapabilities()` 维护自己的适配器附件。
  pre-execute 先 `await next()`，只在基础决策为 `allow` 时让适配器返回 `deny` / `ask`；
  post-execute 同样先取基础 `accept`，再依次让适配器改写结果。适配器通过 Hub 的
  `callTool()` 做内部 MCP 调用（不写会话日志、带重入保护），失败按 fail-open 保留原结果。
  新增一种适配器在 `builtin/pipelines/index.js` 注册；Provider 清单只引用 id。
- **Context Mode 适配器**：`preExecute` 只拦截超过 16 KiB 的整文件 `read`（带 `offset` /
  `limit` 的分页读取放行），`postExecute` 对超过 4 KiB 的纯文本结果调用同一实例的
  `ctx_index` 并替换为 `ctx_search` 指针，`read` / `read_image` / `ctx_*` 自身不替换。
  `ctx_upgrade` / `ctx_doctor` 由 `tools.deny` 隐藏。
- **设置页 API**：`/api/context-enhance/state`（GET）、`/toggle`、`/retry`（POST JSON，同源 +
  已登录会话）。状态每 1.5 秒轮询一次，仅在存在开始/重连/等待使用的 Provider 时运行。

## 已知边界

- **项目级工具/技能的隔离**：MCP 工具可见性由 Agent 作用域的 `tools.restrict` 控制，技能由 Agent
  作用域注册控制；上游服务器通过 MCP `instructions` 返回的服务器说明仍由 mcp-client 作为
  **全局** system prompt section 注入（Serena 当前只有一行连接提示，Sidegraph 在非 Grok 宿主
  不下发）。它不携带工具 schema 或仓库数据，但不是零提示词开销；CodeGraph 是全局 Provider，
  其说明本来就是全局的。
- **项目根识别**：Serena 按 `.serena/project.yml` 或 `.git` 向上找；Sidegraph 按 `.git` 向上找；
  都没有时回退到会话 cwd。非 git 的多项目目录不会自动合并，除非加 `.serena/project.yml`。
- **项目级实例数**：每个被会话实际使用（发起过模型回合）的项目根会有一个实例（空闲 5 分钟后回收）；同时使用很多不同项目
  会话时，`uvx`、Serena 语言服务器等资源会线性增长。这是按项目隔离的代价。
- **Serena 的语言服务器按需启动**：首次符号操作可能较慢；对应语言的运行时或语言服务器
  缺失时 Serena 工具会报错，本插件只启动 MCP 服务，不预装语言服务器。
- **没有上游 hooks 文件自动化**：除 Context Mode 的 DSH 工具管线适配外，Claude Code / Codex
  的 SessionStart 记忆地图、Stop 捕获提醒、文件读前注入等不在本插件里；Sidegraph 的 27 个
  MCP 工具与 14 个技能仍可用，模型需要按技能文本显式调用。`sidegraph-setup` 中依赖宿主
  hooks 的步骤请按运行说明忽略。
- **Context Mode 的 hooks 由 Hub 驱动，而非宿主 hook 文件**：`SessionStart`（首次进入步骤的
  提示）、`UserPromptSubmit`（提示写入 journal）与压缩后的状态块注入由 Hub 通过
  `context-mode hook --agent claude-code` 调用完成；没有单独的 `PreCompact` 钩子（上游
  Claude Code 适配也没有该事件），状态块在 `compaction/end` 之后的下一个进入步骤计算并注入。
  溢出触发的压缩重试发生在同一步内、不会重跑 `agent/pre-step`，因此那种情况下的状态块要等到
  下一步；每次 hook 调用约 1–2 秒（npx 解析 + 进程启动），提示写入是异步的、不阻塞回合。
  Hub 拦截不计入上游 `ctx_stats`。MCP `instructions` 仍按 DSH mcp-client 的通用行为作为全局
  prompt section 注入，所有会话都会看到 Context Mode 的使用说明（即使该会话还没有自己的实例）。
- **上游版本是固定的**：`sidegraph==0.41.0`、`serena-agent==2.1.0`、CodeGraph 1.6.7、
  `context-mode==2.2.24`（测试版本）。升级上游前先在沙盒里改版本实测；技能文本与 MCP 工具
  可能随上游变化。
- **远端执行主机未适配**：项目根按本机文件系统路径解析并启动本机 MCP 进程；使用远端执行主机的
  会话应视为不支持项目级自动实例（本地子代理 / 本地会话正常工作）。
- **只在本地注册与自动初始化**：不写入用户的 `cordis.patch.yml` 外部 MCP 行、不修改
  `~/.dsh/AGENTS.md`、不写 Claude/Codex/git hooks。开启 Provider 后首次使用会自动运行
  Provider 自身的初始化（`codegraph init` / `sync`、`serena project index`、
  `graphify update .`、`sidegraph-init --no-hooks --no-settings`、追加 `.gitignore`）；缺系统级
  工具（`codegraph` CLI、`uv`、`graphify` 引擎）时先通过原生提问展示安装命令，由用户选择让
  Agent 安装（只执行固定命令）或自行安装，之后每 10 分钟在下次激活时后台刷新一次。详见
  [docs/AUTO_INIT.md](docs/AUTO_INIT.md)。Context Mode 通过
  `npx --yes context-mode@2.2.24` 运行（缓存由 npm 管理），不写入全局 npm；索引目录仍是
  上游自己的 `~/.context-mode`，无需额外初始化。
- **生命周期 P2/P3 的边界**：`ready` 由「产物 probe + ledger 记录（revision/pins）」双确认；
  ledger 存 `<DSH_HOME>/storages/context_enhance_state.json`（`storageDomain` 不可用时降级为
  本次进程内状态，state 里 `storage: 'memory'`，设置页会提示）。主机工具按一条车道串行安装，
  同 key 并发只问一次、装一次；`/enhance init` 的项目并发默认 2。刷新失败但产物仍有效 → 显示
  ready + warning；产物缺失 → pending。**尚未做**：问题卡片与 `/enhance` 结果的中英并列文本
  （设置页 UI 已双语）；Agent 工具（P3c）；修改 revision/pins 后的重跑仅由单测覆盖。
  **S1 已实测**：去掉 PATH 中 uv 的 shim 后，`/enhance init` 在会话里弹出原生授权卡；两个等 uv
  的 Provider 共用一张卡（`tools: uv asking`、`setups: serena/sidegraph checking`）；选
  「让 Agent 安装」并提交后 uv 安装成功并自动继续到 graphify 的提问。
- **同名外部 MCP 复用**只适用于全局 Provider（如 CodeGraph）：本插件无法停掉外部服务；关闭开关
  只撤销自己的技能。外部服务被禁用/删除时，下一次对账会自动改注册/启动自己的同名服务（首选
  名被占用则用 `<name>-enhance`）。如果外部同名独立行尚未产出任何工具（连接中/失败），
  mcp-client 会拒绝同名注册：插件检测到该冲突后立刻释放自己的冲突注册，把该名字保留给外部
  实例并复用（卡片短暂显示重连中，外部工具出现后即就绪），不会再停在失败状态。外部实例一直
  不可用时，停用或删除该行后点「重试连接」，插件会撤销保留并改注册自己的实例。
  项目级 / 会话级实例使用带哈希的唯一名，不会与手动配置的 `serena` / `sidegraph` 行冲突。

## 检查与测试

```bash
pnpm install               # 首次：安装 devDependencies 并链接 workspace 里的 SDK 包
pnpm test                  # pnpm --filter "./packages/*" run test → node --test（93 项，位于 packages/sdk/test/）
pnpm run check             # pnpm test + node scripts/check.mjs
node scripts/check.mjs     # 仅静态自检：清单、技能、locale、package files 等（需先 pnpm install）
```

在 DSH 里还可以用 `dsh_plugin_check`（插件结构与展示资源）与 `dsh_project_check`
（`checks.json` 声明的规则）。

## 安装与开发

从 npm 安装（发布后）：

```bash
dsh plugin --profile <profile> add @morning-start/dsh-context-enhance
```

也可以在插件市场安装。**不要**把正在编辑的本地目录直接装进日常使用的 DSH profile；先在独立
沙盒里验证：

```
dsh_sandbox { action: 'create', name: 'context-enhance-dev', plugin: '<本目录>' }
dsh_sandbox { action: 'start',  name: 'context-enhance-dev' }
```

本仓库使用 pnpm workspace（`pnpm-workspace.yaml` 的 `packages/*`）：SDK 包在 `packages/sdk`，
根包以 `"@morning-start/dsh-context-enhance-sdk": "workspace:^"` 依赖它。修改 SDK 后不需要
构建（纯 ESM），`pnpm install` 会把 `node_modules/@morning-start/dsh-context-enhance-sdk`
链接到 `packages/sdk`；重新加载插件 / 重启宿主即可生效。`pnpm test` 只跑 SDK 包里的单元测试；
根包的 `scripts/check.mjs` 负责插件侧的目录与打包检查。

本地开发也可以在确认风险后按 DSH 的本地插件安装流程（`DSH_ALLOW_LOCAL_PLUGIN_INSTALL=1` +
插件管理里添加本地目录）安装到目标 profile。

## 验证记录（2026-12-23）

在隔离沙盒 `enhance`（DSH 0.3.0-rc.4，profile `sb-enhance`，端口 3101）中验证：

- 插件激活成功、无激活警告；设置页原有 3 张卡片的范围徽标正确显示：CodeGraph「全局」，
  Serena 与 Sidegraph「项目级」；卡片上没有仓库目录输入框。
- **懒加载（全局 + 项目级）**：在已有 live 会话的情况下打开 3 个 Provider 开关，等待后状态仍为
  `waiting`（`mcpSource: null`），项目级实例列表为空——只打开开关、只打开/恢复会话不会启动
  任何 MCP 进程。设置页分别显示「已开启 · 会话使用时启动」「已开启 · 按会话项目根启动」。
- **用的时候再开**：用网关在沙盒工作区创建会话并发送一条 prompt（会话首次模型回合）后：
  CodeGraph 启动唯一全局实例并变为 `ready · 1 个工具`；Serena / Sidegraph 各为工作区根启动
  一个实例并在握手完成后变为 `ready · 22 / 27 个工具`。
- **复用与多项目**：再为同一工作区根发一条 prompt 会话，并为子项目 `projB`（带自己的 `.git`）
  发一条 prompt 会话。结果每个项目级 Provider 恰好 2 个实例：`workspace` 实例
  `agents: 2`（`serena-63e2e33654a9` / `sidegraph-de1cc63a7fe8`），`projB` 实例
  `agents: 1`（`serena-d2c98104863e` / `sidegraph-c9bc816c7dc4`）；聚合工具数为
  Serena 44（22 × 2）、Sidegraph 54（27 × 2）；CodeGraph 始终只有 1 个实例、1 个工具。
- **再次关闭/开启**：在会话仍在线时关闭再打开开关，状态回到 `waiting` 且不启动进程，
  需要下一次模型回合才重新懒启动。
- **会话级隔离**：使用同一套绑定逻辑，本轮之前已用宿主诊断验证——`workspace` 会话只看到
  `mcp__serena-63e2…__*` + `mcp__sidegraph-de1c…__*`（49 个工具、15 个技能），`projB` 会话
  只看到 `mcp__serena-d2c9…__*` + `mcp__sidegraph-c9bc…__*`（49 个工具、15 个技能）；关闭
  Provider 后这些工具与技能计数归 0。本次懒加载改造未改这层逻辑（单元测试覆盖）。
- **加载策略抽象后的复验**：重新加载 `enhance` 沙盒后，设置页 3 张卡片的徽标仍为
  CodeGraph「全局」、Serena / Sidegraph「项目级」；`/api/context-enhance/state` 的每个
  Provider 都带 `presentation`（徽标、等待 / 详情文案、`showDetailWhenActive`、
  `showSkillsLoaded`）。只打开 CodeGraph / Sidegraph 的开关时，两者状态都是 `waiting`：
  CodeGraph `mcpSource: null`，Sidegraph `instances: []`；页面分别显示
  「已开启 · 会话使用时启动」「已开启 · 按会话项目根启动」。关闭后均回到 `off`。
  本次复验未重新执行真实模型回合（启动/复用/回收生命周期由单元测试覆盖）。
- **Context Mode 接入复验**：设置页第 4 张卡片出现 `Context Mode`，带「上下文节省 / 会话级 /
  执行本机代码」徽标与 1 个技能。只打开开关时状态为 `waiting`、`instances: []`。模型可用后，
  在设置页选中 `DeepSeek-Flash · QwenWork Intl`，向已有会话真实发送一轮 `ping`，模型回复
  `ok`；Context Mode 随该真实模型回合以 `context-mode-52268920f96d` 启动并变为
  `ready · 1 个会话 · 9 个工具`，设置页显示「MCP 已连接 · 1 个会话 · 9 个工具」。关闭开关后
  回到 `off`、实例数为 0。自动 pre-execute 拒绝大文件读取、post-execute 调 `ctx_index` 并
  替换为大结果指针的行为由单元测试验证；真实模型回合中未触发大文件读取 / 大结果替换，因此
  自动拦截在真实回合中的行为仍未验证（已验证真实 MCP 启动与会话级作用域）。
- 本地：`npm test` **28/28**；`node scripts/check.mjs` 通过；`dsh_project_check` 12/12；
  `dsh_plugin_check` 0 fail、2 个预期 warn。

尚未验证（如实说明）：首个模型请求是否已包含刚启动的 MCP 工具（工具捕获在连接完成前发生，
通常下一次模型步骤 / 下一回合才出现，技能是同步注册的）、Serena 符号操作实际调用的
语言服务器、真实等待 5 分钟的空闲回收
  （单元测试用缩短的 TTL 验证了同样路径）、真实桌面 profile 里对已有 CodeGraph 独立行的复用
  （只有单元测试）、从 npm 安装后的运行、真实模型回合中溢出触发压缩的状态块注入。

### Context Mode 第二阶段（会话生命周期 / 统计 / 可调阈值）

- **单元测试 28/28**：新增用例覆盖失败结果与混合内容替换（保留非文本块、`:error` 来源标签、
  300 字符预览）、`state.providers[].stats` 聚合与释放会话后的保留、`setLimits` 校验/持久化/
  立即生效、提示 journal 只记录真实用户消息、SessionStart 提示仅注入一次、`compaction/end`
  后状态块注入、被拒绝步骤不注入、hook 空输出时回退 `ctx_resume`。
- **真实上游包集成探针**（直接调用发布代码，非模拟）：
  - `runContextModeHook` 经 `npx --yes context-mode@2.2.24 hook --agent claude-code` 运行：
    `SessionStart(startup)` 返回提示并把工具前缀改写为 `mcp__<实例名>__ctx_resume`；
    `UserPromptSubmit` 写入 journal；`SessionStart(source: "compact")` 返回含该提示的
    `<context_mode_state>` 状态块。
  - 用与 Hub 相同的 env（`CLAUDE_PROJECT_DIR`、`CLAUDE_CODE_SESSION_ID`）启动真实 MCP server
    （`server --agent claude-code`），`ctx_resume` 返回同一 session 的状态块——证明 MCP 工具与
    hook 进程共享同一个 journal。
- **沙盒 enhance**：重启后设置页状态接口返回新的 `limits` 与 `stats` 字段（`context-mode`
  仍启用、`waiting`），说明宿主已加载新代码；`npx` 解析与 token 访问正常。
- **尚未验证**：真实模型回合中 `agent/inbox/claimed` → journal、`agent/pre-step` 注入是否被
  驱动接受、真实压缩（含溢出重试）后的状态块注入，以及设置页统计行与「高级设置」的视觉/交互
  （本环境没有可驱动的浏览器）；真实会话里 `ctx_execute` 触发的大结果替换与 `ctx_search` 往返。
  这些路径目前由单元测试、类型签名核对和上游包集成探针覆盖。

### 真实模型回合与设置页复验（在 0.2.0 发布前）

沙盒 `enhance`（端口 3101，`projB` 会话）中实际发送了三轮真实请求：

1. **整文件读取拦截**：`read bigtest.txt`（25892 字节）被拒绝，模型收到含
   `ctx_execute` 示例的拒绝原因后改用 `read(offset=1,limit=400)` 与
   `mcp__…__ctx_execute`，正确回答 400 行、第 250 行内容；`state.stats.intercepted` 变为 1。
2. **大结果外置 + 搜索往返**：让模型用 shell 执行 `cat bigtest.txt`。工具输出 26292 字节被
   替换成指针（来源 `context-enhance:pwsh:call_…`），模型调用 `ctx_search` 搜回尾部并答出
   最后一行 `LINE-0400`；`stats` 为 `indexed: 1, indexedBytes: 26292, savedBytes: 25950`。
3. **压缩与恢复**：发送 `/compact` 成功压缩 37 条历史（约 16334 tokens）；下一条消息进入步骤
   时模型明确复述了注入的 `<context_mode_state>` 块中的 `now:` 行；`stats` 为
   `compactions: 1, resumed: 1`。另让模型列出可用工具，确认 `ctx_resume` 在工具列表中
   （`ctx_upgrade` / `ctx_doctor` 仍被隐藏）。

设置页复验：中文界面卡片显示「已节省约 25.3 KB · 拦截 2 次 · 索引 1 次 · 压缩后恢复 1 次」；
「高级设置」三项输入可见，修改 `readDenyBytes` 为 8192 并保存后 `state.limits` 立即更新，
再改回 16384 恢复默认；切到英文 + 深色主题后显示
「Saved about 25.3 KB · 1 intercepted · 1 indexed」与英文高级设置，保存/显示均正常。

### Provider 自动初始化（2026-12-23，实现后的沙盒真实验收）

- **单测**：`npm test` **48/48**（新增 `test/bootstrap.test.mjs` 17 个；`test/hub.test.mjs`
  增加 3 个集成用例）；`node scripts/check.mjs` 通过。
- **沙盒 `enhance`**（端口 3101，`projB` 会话，真实模型回合 + 设置页 + 真实工具安装）：
  1. 设置页（中文）开启 CodeGraph / Serena / Sidegraph，三者保持 `waiting`（仅开关不启动）。
  2. 会话发一条真实消息后：CodeGraph 自动 `codegraph init -y <projB>`（生成 `.codegraph/`，
     MCP `ready · 1 个工具`）；Serena 自动 `serena project index .`（生成 `.serena/project.yml`、
     `project.local.yml`、`memories/`，MCP `ready · 22 个工具`）。
  3. Sidegraph 在会话中弹出 DSH 原生问题卡片：标题「Sidegraph 需要 Graphify 引擎」，正文说明
     安装影响，代码块显示 `uv tool install "graphifyy==0.9.90"`，四个可选项
     「让 Agent 安装 / 我自己安装 / 总是让 Agent 自动安装 / 跳过」，底部「跳过 / 提交」。
     选择「让 Agent 安装」并提交后，Agent 成功执行安装（输出 `Installed 2 executables: graphify,
     graphify-mcp`），随后自动执行 `graphify update .`。
  4. 当时 `projB` 没有任何受支持的源码文件：`graphify update .` 退出码 1
     （`No code files found - nothing to rebuild.`），卡片显示
     「初始化失败：代码图谱构建（graphify update）失败（退出码 1）：…」、`请在终端执行 graphify update .`、
     「查看初始化日志」与「重试初始化」按钮——失败路径与门控（实例 `waiting`，0 个工具）符合预期。
  5. 验收中实际发现并修复了两个问题：① Agent 安装 Graphify 后 uv 的 bin 目录只记录在当次任务，
     重试/刷新会再次询问——改为 bootstrap 服务级共享目录并加单测；② 项目门控等待时聚合状态
     被误报为 `ready`——改为 `waiting` 并加断言。
  6. 加入两个 JS 源文件并重启沙盒（把 uv bin 目录加入 PATH，模拟"已安装"环境）后再发消息：
     CodeGraph 走 `codegraph sync`（`Synced 2 changed files`，新增 7 个节点）、Serena 索引完成、
     Sidegraph 完成 `graphify update .`（生成 `graphify-out/graph.json`）与
     `sidegraph-init --no-hooks --no-settings`（生成 `.sidegraph/`），`.gitignore`
     含 `graphify-out/`；三者卡片显示「初始化完成」，MCP 分别 `ready` 1 / 22 / 27 个工具。
     仓库内未生成 `.claude/`、`.mcp.json`。
  7. 手动安装路径复验：不把 uv bin 目录加入 PATH 重启后发消息，问题卡片再次出现（同时验证
     宿主通过 `ctx.get('userQuestions')` 取到提问服务）；选「我自己安装」提交后，卡片显示
     「需要先安装」、说明、命令 `uv tool install "graphifyy==0.9.90"` 与「我已安装，重新检查」
     按钮（未执行任何命令，实例保持 `waiting`）；点该按钮后重新检测，因工具仍缺失而再次提问。
     随后把 uv bin 加入 PATH 重启并发消息：全部恢复「初始化完成」，MCP 1 / 22 / 27 个工具。
- **如实说明的未覆盖项**：真实点击「跳过」「总是让 Agent 自动安装」（选项到动作映射、
  `skipped`、跨项目记住「总是」由单测覆盖）；「我自己安装 → 真正装好后点重新检查 → ready」的
  真实闭环（只验证到"仍缺失时重新提问"，装好后的重试由单测覆盖）；真实缺少 `codegraph` CLI 的
  `npm install -g` 与真实缺少 `uv` 的安装脚本（仅单测）；10 分钟 debounce 的真实等待（用假时钟
  单测）；本轮只在中文 + 浅色界面截图，英文文案已同步加入但未再切英文复验。
- 验收期间的一次操作失误已恢复：在错误的项目目录下执行沙盒 `up`，导致 `enhance` 沙盒的
  profile 被重新生成；已按原索引重建 profile（重新链接本插件、重新应用全局测试模型），
  `home/sessions` 历史未受影响，随后完成了上述验收。

### 项目结构：pnpm workspace + SDK 包（2026-12-23）

- 仓库改为 pnpm workspace（对齐 dsh-factory 的「根 bundle + packages/<sdk>」结构）：根包
  `@morning-start/dsh-context-enhance` 是 DSH bundle，`packages/sdk` 是
  `@morning-start/dsh-context-enhance-sdk`（宿主侧运行时库）；根包通过
  `"workspace:^"` 依赖 SDK，`index.js` 只做 Host 接线（`loadCatalog` / `createHub` /
  `ROW_ID` / `registerHttpApi` / `createBootstrap` 来自 SDK）。
- 原 `src/host/**` 与 `test/*.test.mjs` 迁入 `packages/sdk/src` 与 `packages/sdk/test`
  （测试内部改为相对包内 `src/`，catalog 根目录用 `../../..`）；`scripts/check.mjs` 从 SDK
  包导入 `loadCatalog` 与 `buildSkillRegistration`。新增 `pnpm-workspace.yaml`、
  `pnpm-lock.yaml`、`packages/sdk/README.md`、`docs/RELEASE.md`；`checks.json` 的
  `files-listed` 排除 `packages` / pnpm 文件（SDK 作为独立 npm 包发布，不进根包 tarball）。
- SDK 保持纯 ESM JS（无构建步骤、无运行时第三方依赖），与 dsh-factory SDK 的 TypeScript +
  `dist` 不同；包名、子路径导出与「根包 workspace 依赖 + 双包发布」对齐其新结构。
- 脚本：`pnpm test` → `pnpm --filter "./packages/*" run test`（SDK 48 项）；
  `pnpm run check` → `pnpm test` + `node scripts/check.mjs`。
- CI（`.github/workflows/ci.yml`）改用 pnpm：`pnpm install --frozen-lockfile` 后 `pnpm test`
  与 `node scripts/check.mjs`。Release 工作流仍是同一个文件，拆成 `sdk` / `plugin` 两个 job，
  按两套 tag 分别触发：
  `sdk-vX.Y.Z` 只发 SDK（校验 `packages/sdk/package.json`，GitHub Release 标 `--latest=false`）；
  `plugin-vX.Y.Z` 只发根包（校验根 `package.json`，要求 `packages/sdk` 的当前版本已在 npm 上，
  根 tarball 的 `workspace:^` 解析为 `^<SDK 版本>`）。两个 tag 共用 `release` 并发组；
  `pnpm install --frozen-lockfile` + `pnpm run check` → `pnpm pack` → `npm publish
  <tarball> --provenance --access public` → 创建 GitHub Release（插件资产
  `dsh-context-enhance.tgz`）。
- 验证：`pnpm install`（`pnpm-workspace.yaml` 设 `autoInstallPeers: false`，不把宿主提供的
  `@deepseek-ai/dsh-scope` 当公网依赖安装）；`pnpm run check` 48/48 + 静态检查通过；
  `dsh_project_check` 12/12；`dsh_plugin_check` 0 fail / 2 预期 warn。
  两个 `pnpm pack` tarball 检查：根包 `package.json` 中 SDK 依赖是 `^0.2.0`（没有
  `workspace:`），根包内不含 `packages/`；在临时目录 `npm install --legacy-peer-deps` 安装两个
  tarball 后，`import { loadCatalog, createBootstrap, createHub, ROW_ID }` 从 SDK 正常工作。
  沙盒 `enhance` 重启并发送一条消息：插件加载成功（`/state` 200），CodeGraph / Serena /
  Sidegraph 仍自动初始化到 `ready`，MCP 1 / 22 / 27 个工具。
- 发布状态（2026-12-25 更新）：根包 0.2.0 已在 npm 上；SDK 0.2.0 已通过本地引导发布
  （public，无 provenance）；两个包的 Trusted Publisher 均已配置（`release.yml`）。
  0.3.0 已通过 `v0.3.0` 完成双包 OIDC 发布；之后的 SDK 用 `sdk-v*`、插件用 `plugin-v*` 分别触发。

### 项目初始化入口 `/enhance`（阶段 1，2026-12-24，沙盒真实验收）

- 在 `enhance` 沙盒（3101）里启用 CodeGraph / Serena / Sidegraph，打开会话 `lazy reuse probe`
  （工作区 `…/enhance/workspace/projB`），在输入框发送命令：
  - `/enhance help` 正常渲染用法；`/enhance init` 顺序完成 3 个 Provider，结果
    「共 3 个功能：3 个已就绪」；`/enhance status` 显示「全部已就绪」；再次 `/enhance init`
    三项均为「已就绪（本次跳过）」；`/enhance init serena --refresh` 显示「Serena 已就绪（已刷新）」。
  - init 完成后自动激活预热：MCP 状态 codegraph `ready`（1 工具）、serena `ready`（22 工具）、
    sidegraph `ready`（27 工具）；`--refresh` 期间 Serena MCP 保持 `ready`。
  - 第一次 init 轮询到 codegraph `ready` → serena `running` → 三者 `ready`，确认当前是按
    Provider 顺序执行（阶段 2 再引入共享工具与并发车道）。
- 单测：`packages/sdk/test/lifecycle.test.mjs`（契约校验、每 Provider root、init/status/retry/
  cancel/refresh、并发加入、命令解析与格式化等 17 项）+ `hub.test.mjs` 的 2 项 initProject
  用例；全量 67 项通过。
- 未实测：命令处理器里缺工具时的授权卡（沙盒工具已装齐）、`/enhance cancel` 与 `/enhance retry`
  的真实点击、英文界面。阶段 1 不持久化初始化状态：重启后 `/enhance status` 对无记录的项目
  显示「未初始化」，`/enhance init` 重新校验（配方幂等）。

### 生命周期阶段 2–3（2026-12-24，沙盒真实验收）

- **单测 93/93**：新增 `host-tools.test.mjs`（12 项：主机工具契约、按 key 单飞、工具车道串行、
  跳过/自装/记住同意、失败与安装后校验、`requires` 依赖链、waiter 取消与提问转交、
  probeAll 只读、Node 版本门槛、PATH overlay）、`ledger.test.mjs`（7 项：重启复用、删产物只修
  该 root、revision/pins 失效、刷新失败保 ready+warning、刷新失败且产物缺失 → failed/pending、
  存储不可用降级、attachStorage 时序）与 `http.test.mjs`（4 项：`/init` 校验与 wait:false、
  `/cancel`、坏输入、错误透传）。
- **沙盒 enhance（3101）**：`state.storage === 'domain'`，`/enhance init` 三项 ready；重启沙盒后
  `state.setups` 三项 ready（`storage` 仍 domain），再发 `/enhance init` 三项「已就绪（本次跳过）」，
  配方未重跑（ledger 持久化与 probe 判定生效）。`POST /api/context-enhance/init` 与 `/cancel`
  返回 200 + 新 state。设置页 →「上下文增强」重载后渲染出「项目初始化」区：
  `3 个功能中 3 个已就绪`、`全部刷新`、每项 `初始化完成` + `刷新`，Provider 卡片显示初始化摘要。
- **排障中确认的两点**：`domainTable` 的 record schema 必须是 zod（`.parse` 校验；storage-domain
  的 Config 才是 schemastery）；`ctx.inject(['storageDomain'])` 的 attach 必须等待构造时正在进行的
  `open()`，否则 `already-open` 会把 ledger 打回 memory。均已修复并由单测/沙盒复验。
- **S1 真机验证（2026-12-24）**：从沙盒 PATH 去掉含 `uv/uvx` 的 shim 目录（保留 node/npm/git），
  清掉 projB 产物与 ledger 后 `/enhance init`：原生「uv 工具运行器安装授权」卡出现在会话；
  state 显示 `tools.uv=asking` 而 Serena/Sidegraph 同时 `checking`（一张卡/一个 uv 任务）；
  用真实点击选中「让 Agent 安装」并提交后，uv 安装成功、`tools` 变为 `uv:ready, git:ready,
  graphify:asking`，Serena 继续跑配方（该裁剪环境随后因 uv 环境变量缺失报 EOF，属环境问题）。
- **pnpm pack 冒烟（2026-12-24）**：SDK 与根包 tgz 生成成功；SDK tgz 包含 `lifecycle/machine/*` 与
  `lifecycle/ledger.js`；解开后 import 成功导出 `createHostToolManager`、`defineHostTool`、
  `createLifecycleService`、`toolLifecycleOf`。根包 tgz 的宿主 peer 解析未在解包目录重验
  （沙盒仍以 `link:` 加载）。
- **尚未验证/未做**：问题卡片与命令结果双语；Agent 工具（P3c）。

## 许可

本插件代码为 MIT（见 [LICENSE](LICENSE)）。内置的第三方技能与说明来自 CodeGraph（MIT）与
Sidegraph（Apache-2.0）；Serena 仅通过 `uvx` 在用户机器上启动（GPL-3.0-or-later，未内嵌其
代码）；Context Mode 仅通过 `npx` 启动（Elastic-2.0，未内嵌其代码或技能文本）。逐项归去见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
