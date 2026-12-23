# @morning-start/dsh-context-enhance

> 仓库文件夹名暂时保留为 `dsh-context-lighten`；npm 包名、DSH 插件行 id、设置命名空间与设置页
> 接口已改名为 `dsh-context-enhance` / `context-enhance`。

DeepSeek Harness（DSH）的**上下文增强 Provider 中心**。把 CodeGraph、Sidegraph、Serena 这类
"给会话补上下文"的项目做成可勾选的 Provider。每个 Provider 有一个**作用范围标签**（设置卡片
红框处的徽标）：

| 标签 | 含义 | 内置示例 |
|---|---|---|
| **全局**（`scope: "global"`） | 打开开关就启动**一个** MCP 进程；它的工具和技能对所有会话可用。适合一个进程就能服务任意仓库的工具（例如接受 `projectPath` 的 CodeGraph）。 | CodeGraph |
| **项目级**（`scope: "project"`） | 打开开关**不启动任何进程**；会话使用某个项目根目录时才启动，**每个项目根目录一个 MCP 进程**；同一项目的多个会话共享它，不同项目各有独立实例且互相看不到对方的工具与技能。 | Sidegraph、Serena |

- 设置页：**设置 → 上下文增强**（Settings → Context enhance）
- 配置持久化：当前 profile 的 Cordis patch（`enabled`）
- 项目级实例空闲 5 分钟后自动回收；Provider 关闭或插件卸载时立即全部停止

## 功能

- **按 Provider 开关**：每张卡片一个开关，同时管理该项目的 MCP 服务与技能组。
- **全局 / 项目级**：卡片标题旁的徽标标注范围；项目级不需要在设置页填目录。
- **项目级按会话工作目录自动启动**：监听 DSH 的 `agent/created` / `agent/disposed`，读取会话
  工作目录并解析项目根；首次有会话使用时启动实例，同项目会话复用同一实例（引用计数）。
- **同一项目根只启动一个**：投影键是规范化 + 解析后的项目根（Windows 忽略大小写），并发的
  子代理、同项目的多个会话共享同一个 MCP 进程与连接。
- **会话级隔离**：目标会话只看到自己项目的 MCP 工具（`mcp__<实例名>__*`）与技能；其它项目的
  工具通过 Agent 作用域的 `tools.restrict({ deny })` 隐藏，技能通过 Agent 作用域注册。
- **会话切换目录**：`agent/pre-step` 时重新解析项目根，必要时切换到该项目的实例（下一模型步
  生效）。
- **状态可见**：未开启 / 等待会话工作目录 / 连接中 / 已连接（项目数、工具数）/ 重连中 / 失败；
  失败可点「重试连接」。
- **即时生效**：开关写入插件的 volatile Config，不重载插件；Host 收到
  `loader/volatile-update` 后对账。
- **目录数据驱动**：Provider 的范围、项目根解析方式、MCP 启动方式、技能目录都在
  `providers/<id>/provider.json`；见 [docs/PROVIDERS.md](docs/PROVIDERS.md)。
- **中英双语**：插件元数据、设置页界面与 Provider 描述均有 `en` / `zh`。

## 内置 Provider

| Provider | 范围 | MCP 启动方式（上游） | 技能 | 前置条件 |
|---|---|---|---|---|
| **CodeGraph** 1.6.7 | 全局 | `codegraph serve --mcp`（stdio） | 1 个：`codegraph-explore` | PATH 中有 `codegraph`（`npm i -g @colbymchenry/codegraph`）；目标仓库已 `codegraph init` |
| **Serena** 2.1.0 | 项目级 | `uvx --from serena-agent==2.1.0 --python 3.13 serena start-mcp-server --context=ide --agent-interface tools --project-from-cwd …`（stdio，关闭 web dashboard） | 1 个：`serena` | `uv/uvx`；首次使用拉取依赖；部分语言需要对应运行时或语言服务器 |
| **Sidegraph** 0.41.0 | 项目级 | `uvx --from sidegraph==0.41.0 --python 3.13 sidegraph-mcp --repo-root`（stdio） | 14 个：`sidegraph-explain-why`、`sidegraph-record-decision` 等 | `uv/uvx` 与 git；首次使用拉取依赖 |

清单与文案见 [providers/codegraph/provider.json](providers/codegraph/provider.json)、
[providers/serena/provider.json](providers/serena/provider.json)、
[providers/sidegraph/provider.json](providers/sidegraph/provider.json)。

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
- 因此这里的"技能"不是把 Claude Code 插件原封不动搬过来：**只绑定 MCP 工具 + 技能文本**，
  不安装任何宿主的 hooks / slash 命令 / 自动注入。

## 使用

1. 安装插件（见下文「安装与开发」），打开 **设置 → 上下文增强**。
2. 打开开关：
   - **CodeGraph（全局）**：开关一开立即注册其 MCP 服务与技能（或复用已有同名 MCP）。
   - **Serena / Sidegraph（项目级）**：开关一开状态为「已开启 · 等待会话工作目录」，不启动进程。
     当某个会话在项目里工作时自动启动该项目的一个 MCP 进程；状态变为
     「MCP 已连接 · N 个项目 · M 个工具」。
3. **项目根如何确定**：从会话工作目录向上找——Serena 找最近的 `.serena/project.yml` 或 `.git`，
   Sidegraph 找最近的 `.git`；找不到就用会话工作目录本身。因此 `repo/` 与 `repo/pkg/` 的会话
   解析到同一个项目根，共享同一个实例。
4. **多个会话**：同一项目根的两个会话共享一个进程与连接；不同项目根各自一个进程，并且会话只
   能看见自己项目的工具与 14 / 1 个技能。子代理同样按 cwd 复用。
5. **会话关闭**：最后一个使用该项目的会话释放后，实例保持 5 分钟热态供重开复用，随后自动卸载。
6. **切换目录**：会话中途切换工作目录后，下一次 `agent/pre-step` 会按新项目根重新绑定。
7. **关闭开关**：该 Provider 的实例、技能、工具过滤立即撤销（会话内的旧技能文本随历史保留，
   直到下一轮或压缩）。若 MCP 报错，修正后点「重试连接」，项目级会为所有在线会话重建实例。

配置里只需要 `enabled`（一般由设置页保存，不需要手写）：

```yaml
- id: dsh-context-enhance
  name: '@morning-start/dsh-context-enhance'
  config:
    enabled:
      codegraph: true
      serena: true
      sidegraph: true
```

## 添加更多 Provider

1. 新建 `providers/<id>/provider.json`，填 `name` / `description` / `serverName` / `scope`
   （`global` 或 `project`）/ `mcp` / `skills`；项目级可指定 `projectRoot`
   （`cwd` / `git` / `serena`）。其它可选字段：`requirements`、`skillNote`、`projectRoot`。
2. 把 `SKILL.md` 放进 `providers/<id>/skills/<name>/`（允许 `resources/`、`scripts/` 等子目录）。
   正文里的 `{{tool:<raw>}}` 与 `{{server}}` 在注册时替换为实际实例的 serverName。
3. 运行 `npm run check`（或 `node scripts/check.mjs`），重新加载插件后设置页会出现新卡片，
   **无需改 Host / Client 代码**。

字段说明、校验规则与示例见 [docs/PROVIDERS.md](docs/PROVIDERS.md)。

> 发布后的包不会自动热更新：新增 Provider 后要发新版本（或本地链接开发时重新加载插件 /
> 重启宿主）。Provider 只决定"怎么启动 MCP、附带哪些技能"，不执行任意插件代码。

## 工作方式

```
index.js                       Host 入口：inject skills/mcpManager/tools + dsh-scope，Config（enabled，volatile）
src/host/catalog.js            读取 providers/*/provider.json 与技能（scope / projectRoot / 坏定义进 problems）
src/host/frontmatter.js        SKILL.md 的轻量 front matter 解析（无运行时依赖）
src/host/hub.js                对账：全局 Provider 单例 + 项目级按项目根的实例池 / 会话绑定 / 空闲回收
src/host/http.js               /api/context-enhance/state（GET）、/toggle、/retry（POST，需登录）
client.js                      设置页：范围徽标、卡片、开关、状态轮询、中英文本地化
providers/                    CodeGraph / Serena / Sidegraph 的清单、技能与许可证声明
scripts/check.mjs              不依赖宿主的静态自检
test/                          node --test 单元测试
```

- **配置**：`Config = Schema.object({ enabled: dict(boolean) })`，`.volatile()` 由 `dsh-settings`
  投影；设置页通过 Host 的 `ctx.settings.update('dsh-context-enhance', …)` 写入。旧版的
  `roots` 字段已不再使用（配置里残留也不会报错）。
- **全局 Provider**：`ctx.mcpManager.register(name, entry)` 启动一个实例，技能用
  `ctx.skills.register()` 注册到全局层；同名外部 MCP（包括独立的 `@deepseek-ai/dsh-mcp-client`
  行，按已注册的 `mcp__<name>__*` 工具判断）会被复用，禁用行时用 `<name>-enhance` 备用名。
- **项目级 Provider**：
  - 会话生命周期：监听 `agent/created`、`agent/disposed`，并在插件启动时扫描 `ctx.agents.list()`；
    每次 `agent/pre-step` 重新检查项目根，支持会话中途切换目录。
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
  - 引用计数：`instance.users` 是使用该实例的 live agent 集合；最后一个释放后 5 分钟
    （`DEFAULT_IDLE_TTL_MS`）卸载；开关关闭/插件卸载立即清理所有定时器并卸载。
- **设置页 API**：`/api/context-enhance/state`（GET）、`/toggle`、`/retry`（POST JSON，同源 +
  已登录会话）。状态每 1.5 秒轮询一次，仅在存在开始/重连/等待工作目录的 Provider 时运行。

## 已知边界

- **项目级工具/技能的隔离**：MCP 工具可见性由 Agent 作用域的 `tools.restrict` 控制，技能由 Agent
  作用域注册控制；上游服务器通过 MCP `instructions` 返回的服务器说明仍由 mcp-client 作为
  **全局** system prompt section 注入（Serena 当前只有一行连接提示，Sidegraph 在非 Grok 宿主
  不下发）。它不携带工具 schema 或仓库数据，但不是零提示词开销；CodeGraph 是全局 Provider，
  其说明本来就是全局的。
- **项目根识别**：Serena 按 `.serena/project.yml` 或 `.git` 向上找；Sidegraph 按 `.git` 向上找；
  都没有时回退到会话 cwd。非 git 的多项目目录不会自动合并，除非加 `.serena/project.yml`。
- **项目级实例数**：每个打开过的项目根会有一个实例（空闲 5 分钟后回收）；同时打开很多不同项目
  会话时，`uvx`、Serena 语言服务器等资源会线性增长。这是按项目隔离的代价。
- **Serena 的语言服务器按需启动**：首次符号操作可能较慢；对应语言的运行时或语言服务器
  缺失时 Serena 工具会报错，本插件只启动 MCP 服务，不预装语言服务器。
- **没有 hooks 自动化**：Claude Code / Codex 的 SessionStart 记忆地图、Stop 捕获提醒、
  文件读前注入等不在本插件里；Sidegraph 的 27 个 MCP 工具与 14 个技能仍可用，模型需要按技能
  文本显式调用。`sidegraph-setup` 中依赖宿主 hooks 的步骤请按运行说明忽略。
- **上游版本是固定的**：`sidegraph==0.41.0`、`serena-agent==2.1.0`、CodeGraph 1.6.7（测试
  版本）。升级上游前先在沙盒里改版本实测；技能文本与 MCP 工具可能随上游变化。
- **远端执行主机未适配**：项目根按本机文件系统路径解析并启动本机 MCP 进程；使用远端执行主机的
  会话应视为不支持项目级自动实例（本地子代理 / 本地会话正常工作）。
- **只在本地注册**：不写入用户的 `cordis.patch.yml` 外部 MCP 行、不修改 `~/.dsh/AGENTS.md`、
  不安装上游 CLI、不运行 `codegraph init` / `sidegraph-init`。索引与 `.sidegraph`/`.serena`
  的初始化仍由用户按上游文档完成。
- **同名外部 MCP 复用**只适用于全局 Provider（如 CodeGraph）：本插件无法停掉外部服务；关闭开关
  只撤销自己的技能。外部服务被禁用/删除时，下一次对账会自动改注册/启动自己的同名服务（首选
  名被占用则用 `<name>-enhance`）。如果外部同名独立行尚未产出任何工具（连接中/失败），工具
  前缀识别不到它，本插件可能注册失败并显示错误；先让外部行连上或停用它，再点「重试连接」。
  项目级实例使用带哈希的唯一名，不会与手动配置的 `serena` / `sidegraph` 行冲突。

## 检查与测试

```bash
node scripts/check.mjs     # 静态自检：清单、技能、locale、package files 等
npm test                   # node --test 单元测试（不启动宿主）
```

在 DSH 里还可以用 `dsh_plugin_check`（插件结构与展示资源）与 `dsh_project_check`
（`checks.json` 声明的规则）。

## 安装与开发

这是一个**开发中**的本地插件，不要把正在编辑的目录直接装进你日常使用的 DSH profile；先在独立
沙盒里验证：

```
dsh_sandbox { action: 'create', name: 'context-enhance-dev', plugin: '<本目录>' }
dsh_sandbox { action: 'start',  name: 'context-enhance-dev' }
```

正式使用时：发布为版本后从插件市场安装，或在确认风险后按 DSH 的本地插件安装流程
（`DSH_ALLOW_LOCAL_PLUGIN_INSTALL=1` + 插件管理里添加本地目录）安装到目标 profile。

## 验证记录（2026-12-23）

在隔离沙盒 `enhance`（DSH 0.3.0-rc.4，profile `sb-enhance`，端口 3101）中验证：

- 插件激活成功、无激活警告；设置页 3 张卡片的范围徽标正确显示：CodeGraph「全局」，
  Serena 与 Sidegraph「项目级」；卡片上没有仓库目录输入框。
- 开启 3 个 Provider 后：CodeGraph 全局 `MCP 已连接 · 1 个工具`；Serena 与 Sidegraph 都是
  `MCP 已连接 · 1 个项目 · 22 / 27 个工具`。项目级实例的 serverName 是带哈希的唯一名
  （如 `serena-63e2e33654a9`、`sidegraph-de1cc63a7fe8`），技能里的工具名随之替换。
- 用网关在沙盒工作区根目录和子项目 `projB`（带自己的 `.git`）各创建了 live 会话，得到 3 个
  在线会话、2 个项目根：
  - 每个项目级 Provider 只有 **2 个实例**；同项目的两个会话在实例上 `agents: 2`，另一个
    项目 `agents: 1`——同项目复用、不同项目分开。
  - 宿主侧诊断：`workspace` 的两个会话可见 `mcp__serena-63e2…__*` + `mcp__sidegraph-de1c…__*`
    共 49 个工具、15 个技能；`projB` 的会话可见 `mcp__serena-d2c9…__*` +
    `mcp__sidegraph-c9bc…__*` 共 49 个工具、15 个技能——看不到对方的工具或技能。
  - 关闭 Serena / Sidegraph 开关后：实例清空，3 个会话的 Provider 工具数与技能数都变为 0；
    CodeGraph 全局开关打开时，3 个会话都看到它的 1 个工具与 `codegraph-explore`，关闭后消失。
- 设置写入 profile 的 `cordis.patch.yml`（仅 `enabled`）；重启后状态按配置恢复。
- 本地：`npm test` 22/22；`node scripts/check.mjs` 通过；`dsh_project_check` 12/12；
  `dsh_plugin_check` 0 fail、2 个预期 warn。

尚未验证（如实说明）：英文界面与深色主题下的观感、模型在真实对话中实际调用这些 MCP 工具 /
加载技能（验证到宿主告诉模型的可见工具与技能目录）、Serena 符号操作实际调用的语言服务器、
真实等待 5 分钟的空闲回收（单元测试用缩短的 TTL 验证了同样路径）、真实桌面 profile 里对已有
CodeGraph 独立行的复用（只有单元测试）、npm 发布后的安装。

## 许可

本插件代码为 MIT（见 [LICENSE](LICENSE)）。内置的第三方技能与说明来自 CodeGraph（MIT）与
Sidegraph（Apache-2.0）；Serena 仅通过 `uvx` 在用户机器上启动（GPL-3.0-or-later，未内嵌其
代码）。逐项归去见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
