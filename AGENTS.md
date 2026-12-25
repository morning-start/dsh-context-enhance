# AGENTS.md — dsh-context-enhance

本仓是 DeepSeek Harness（DSH）的**上下文能力 Provider 中心**：只接入能给会话补上明确
上下文缺口的外部来源、工具与 skill，按 scope 懒启动、初始化并回收。目标不是“支持任意 MCP”。

- npm：`@morning-start/dsh-context-enhance`（根 bundle）、`@morning-start/dsh-context-enhance-sdk`（SDK）
- 本地目录名可能仍是 `dsh-context-lighten`
- 内置 Provider：CodeGraph、Serena、Sidegraph、Context Mode、DeepWiki、Context7、Context Engineering（纯技能）

## 与 dsh-context-forge 的职责边界

本仓是**控制面 / 接入口**：谁被接进来、怎么启动、何时启动、怎么初始化、带哪些
MCP 工具与 skills。相邻项目 `@morning-start/dsh-context-forge`（本地兄弟目录
`../dsh-compress-memory-container`）是**数据面 / 算法面**：会话里已有的上下文怎么压、
怎么抽记忆、怎么召回、怎么注入。两个项目独立安装、独立版本、不互相硬依赖。

| 能力 | 本仓（context-enhance） | context-forge |
|---|---|---|
| 有上下文增益的外部 MCP / CLI / skills 接入、开关、scope、生命周期 | ✅ | ❌ |
| Provider 自动初始化（CLI、索引、项目配置、安装授权） | ✅ | ❌ |
| MCP 进程懒启动、项目/会话隔离、空闲回收、重试 | ✅ | ❌ |
| 工具层大文件/大结果拦截与索引（Context Mode 管线） | ✅ | ❌ |
| 会话历史压缩（digest、surface replace、压缩策略） | ❌ | ✅ |
| 跨会话记忆（claim store、提取、召回、注入） | ❌ | ✅ |
| 压缩/记忆/提取算法注册表与算法 SDK | ❌ | ✅ |
| Provider SDK、Provider skills 注册与作用域 | ✅ | ❌ |
| 代码决策记忆（Sidegraph MCP + skills） | ✅ 作为外部 Provider | ❌ 不维护其 store |

### 归属规则（加新功能前先判断）

- **只接对上下文有增益的能力**：必须补明确缺口——知识来源（代码结构、库文档、公共仓库文档、
  代码决策记忆）、上下文形态（压缩、索引、结构化）、成本（减少 token / 读取）或生命周期
  （召回、注入、新鲜度）。Context7、DeepWiki、CodeGraph、Serena、Context Mode、Sidegraph
  都属于这一类；不要因为“它是 MCP 或 skill”就接入。
- **纯 skill / 工作流指导** → 只有直接改善上下文选择、组织、压缩或使用的 skill 才进入本仓的
  `scope: "skills"` 纯技能 Provider（无 `mcp` 声明、不启动进程；只注册技能、可独立开关）。
  通用编码、代码审查、安全扫描类 skill 不属于本仓；不要放进 forge 的算法层，也不要为它虚构 MCP server。
- **不属于本仓目标的接入**：GitHub / Jira / 数据库 / 浏览器自动化 / 办公工具等业务或协作工具
  MCP；通用代码审查、安全扫描与 guard 类 Provider 不是上下文增强能力。
  已有 `guard` 枚举仅为兼容保留，不再新增 guard Provider；其他外部工具只有在证明了具体
  上下文缺口后才考虑，不能因为“仓库里缺一个 MCP”就接。
- **会改写会话历史、写入 memory/claim、做召回注入或压缩算法的** → 归 context-forge，
  不要在本仓实现。当前本仓不写 digest、不拥有 claim store、不做自动提取/召回注入。
- **工具层的省上下文**（拦截大文件读取、外置大工具结果、索引工具输出）→ 本仓的
  `builtin/pipelines/` 适配器；**会话历史层的压缩** → forge。两层可共存，不是替代关系。
- **通用 memory MCP / 新记忆插件**（memsearch、OpenViking、mnemon、deja、ReMe、MemOS、hindsight 等）
  → 不要在本仓新增为 Provider 来接管记忆。会话记忆由 forge 负责；外部记忆后端应作为
  forge 的 store/recall/embedding 端口或算法接入，或保持独立 DSH 插件。
- **Sidegraph 留在本仓**：它是锚定代码实体的决策记忆，通过 MCP 工具与 14 个 skills 使用，
  不做自动 pre-step 注入；不要因为“都叫记忆”就把它搬进 forge。

### 不能破坏的协作约定

- **单一写入者**：一个会话里历史压缩与记忆写入由 forge 负责。本仓 Provider / skill 不得
  在 `agent/pre-step` 写 digest / claim / 历史；Context Mode 适配器只做它自己的工具输出
  拦截、SessionStart / 压缩后状态提示，并保持为 Provider 行为。
- **压缩后恢复信号**：enhance 的 Context Mode 适配器目前按 `session/event` 的
  `compaction/end` 判断恢复；forge 的自动压缩是 `surfaceOp replace`，不保证触发该原生
  事件。两边同时启用时不要假设对方会发信号：改动相关逻辑前先确认标记/检测方式，并补共存测试。
- **pre-step 注入**：forge 的自动压缩/召回与本仓 Context Mode 的提示都可能在 `agent/pre-step`
  追加或替换消息；当前没有统一预算/顺序仲裁。本仓不要新增无条件的 pre-step 注入；
  新增 Provider 注入前先确认与 forge 的先后、重复和预算影响。
- **不硬依赖**：本仓不得 import forge 的包/SDK；跨项目协作只走 DSH 事件、可识别来源标记或
  可选服务，不复制对方实现。

## 本仓负责

- `providers/<id>/provider.json` 与 `providers/<id>/skills/` 的发现、校验、加载
- MCP 生命周期：`global` / `project` / `session`，懒启动、空闲回收、重连/重试、项目根解析；以及 `skills` 纯技能加载（无进程）
- Provider 自动初始化：机器前置检查、索引/图谱/项目配置、安装授权、ledger/probe、`/enhance`
- Provider skills 的注册、作用域隔离与按 Provider 开关
- DSH 工具管线（`builtin/pipelines/`）：工具调用前拦截、结果外置索引、提示注入等 Provider 适配
- 设置页「设置 → 上下文增强」、状态/开关/初始化/重试/阈值 API
- Provider SDK 契约与接入面（`defineProviderPack` / `connectProvider` 等）

## 本仓不负责（不要在这里实现）

- 会话历史压缩（digest / surface replace）、claim store、记忆提取/召回/注入、压缩或记忆算法注册表
- 写宿主 hooks 文件、写 `~/.dsh/AGENTS.md`、写 Claude/Codex/git hooks
- 把 CodeGraph / Serena / Sidegraph / Context Mode 的具体实现或安装配方搬进 SDK；
  内置 Provider 清单、技能、生命周期和 pipeline 放在根包 `providers/` 与 `builtin/`，SDK 保持产品无关
- 新增一个会写历史或写 memory 的“省上下文/记忆”Provider 来和 forge 抢写入
- 接入业务/协作工具 MCP（GitHub、Jira、浏览器自动化等）或 guard/安全扫描类 Provider

## 开发约定

- 新增 Provider 按 `docs/PROVIDERS.md`：manifest、skills、`scripts/check.mjs` 校验；
  需要 DSH 工具管线的只能引用随包发布的内置适配器，Provider 目录不执行任意代码。
- 懒加载原则：打开开关只写配置/注册零成本技能，**不启动 MCP 进程**；进程在首次模型回合才按需启动。
- hosted MCP 用 `streamable-http`，且只支持 `global` 作用域；`project` / `session` 只支持 `stdio`。
  凭据走宿主/配置提供的 headers/env，不写进 `provider.json` 或提交到仓库。
- `toolLoading` 优先考虑 `on-demand`（尤其工具多的 Provider）；不要把重型 MCP 默认 `eager` 常驻。
- SDK 边界：SDK 不得出现具体内置 Provider 名称/安装配方；产品内容留在根包。
- 提交前跑 `pnpm run check`、`pnpm test`；涉及版本/发布按 `docs/RELEASE.md` 与 README 的流程，不顺手改版本。
- 边界或接缝规则有改动时，两边的 `AGENTS.md` 要同步更新，并在最终说明里写清哪一项归哪边。
