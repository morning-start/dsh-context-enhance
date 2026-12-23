# @morning-start/dsh-context-enhance

> 仓库文件夹名暂时保留为 `dsh-context-lighten`；npm 包名、DSH 插件行 id、设置命名空间与设置页
> 接口已改名为 `dsh-context-enhance` / `context-enhance`。

DeepSeek Harness（DSH）的**上下文增强 Provider 中心**。把 CodeGraph、Sidegraph、Serena 这类
"给会话补上下文"的项目做成可勾选的 Provider：**打开开关同时接入该项目的 MCP 服务与技能，
关闭即卸载**。后续要接入同类项目，只需在 `providers/` 下加一个文件夹，不用改插件代码。

- 设置页：**设置 → 上下文增强**（Settings → Context enhance）
- 内置 Provider：`CodeGraph`、`Sidegraph`、`Serena`
- 配置持久化：当前 profile 的 Cordis patch（`enabled` / `roots`）

## 功能

- **按项目开关**：每个 Provider 一张卡片，一个开关控制它的 MCP 服务 + 技能组。
- **即时生效**：开关写入插件的 volatile Config，不重载插件；Host 收到
  `loader/volatile-update` 后对账，调用 `ctx.mcpManager.register()` /
  `ctx.skills.register()` 或对应的 disposer。
- **状态可见**：连接中 / 已连接（工具数）/ 重连中 / 失败原因；失败可点「重试连接」。
- **复用已有 MCP**：如果当前 profile 已配置了同名的 MCP 服务（例如 `codegraph install`
  写进 `~/.dsh/cordis.patch.yml` 的独立 `@deepseek-ai/dsh-mcp-client` 行），开启对应 Provider
  时直接复用，不再起第二个进程，也不会改用户自己的配置行；关闭只卸载本插件注册的技能。
  识别范围包括 mcpManager 管理的条目（含其禁用/移除状态）和独立的 mcp-client 行
  （以已注册的 `mcp__<name>__*` 工具为证据）。
- **目录数据驱动**：Provider 名称、描述、MCP 启动方式、技能目录都在
  `providers/<id>/provider.json`；见 [docs/PROVIDERS.md](docs/PROVIDERS.md)。
- **中英双语**：插件元数据、设置页界面与 Provider 描述均有 `en` / `zh`。

## 内置 Provider

| Provider | MCP 启动方式（上游） | 技能 | 前置条件 |
|---|---|---|---|
| **CodeGraph** 1.6.7 | `codegraph serve --mcp`（stdio） | 1 个：`codegraph-explore` | PATH 中有 `codegraph`（`npm i -g @colbymchenry/codegraph`）；目标仓库已 `codegraph init` |
| **Sidegraph** 0.41.0 | `uvx --from sidegraph==0.41.0 --python 3.13 sidegraph-mcp --repo-root`（stdio） | 14 个：`sidegraph-explain-why`、`sidegraph-record-decision` 等 | `uv/uvx` 与 git；在设置卡片填写**仓库目录**；首次启动会拉取依赖 |
| **Serena** 2.1.0 | `uvx --from serena-agent==2.1.0 --python 3.13 serena start-mcp-server --context=ide --agent-interface tools --project-from-cwd …`（stdio，关闭 web dashboard） | 1 个：`serena` | `uv/uvx`；在设置卡片填写**仓库目录**；首次启动会拉取依赖；部分语言需要对应的运行时或语言服务器 |

清单与文案见 [providers/codegraph/provider.json](providers/codegraph/provider.json) 和
[providers/sidegraph/provider.json](providers/sidegraph/provider.json)、
[providers/serena/provider.json](providers/serena/provider.json)。

**关于"技能"来源**

- Sidegraph 上游自带 14 个技能，本插件原样内置（`providers/sidegraph/skills/`），注册时加
  `sidegraph-` 前缀并前置一段 DSH 运行说明（工具名映射为 `mcp__<server>__<tool>`，没有
  Claude Code / Codex hooks，`/sidegraph:<name>` 对应 DSH 技能 `sidegraph-<name>`）。
- CodeGraph 上游只提供 MCP 服务器说明（其安装器把它写进 `AGENTS.md`），没有面向终端用户的
  Skill 文件。本插件提供 `codegraph-explore` 技能：内容按上游 MCP 说明整理，调用实际注册的
  `mcp__<server>__codegraph_explore`，不包含自动索引行为。
- Serena 上游不提供 Claude Skill，而是通过 MCP 服务器说明和 `initial_instructions` 工具给出
  使用手册。本插件提供原创的 `serena` 技能：提醒模型先调用
  `mcp__<server>__initial_instructions` 并遵循手册，同时说明 DSH 的 `mcp__<server>__` 工具命名
  映射与单仓库边界。没有搬运 Serena 的代码或手册原文。
- 因此这里的"技能"不是把 Claude Code 插件原封不动搬过来：**只绑定 MCP 工具 + 技能文本**，
  不安装任何宿主的 hooks / slash 命令 / 自动注入。

## 使用

1. 安装插件（见下文「安装与开发」），打开 **设置 → 上下文增强**。
2. 在卡片上打开开关。Host 随即注册该项目的 MCP 服务与技能；状态行会从「正在连接 MCP…」
   变为「MCP 已连接 · N 个工具」。
3. Sidegraph 与 Serena 卡片上的**仓库目录**是绝对路径，留空则用 DSH 启动目录（页面会显示
   实际值）。两者的 MCP 进程都锚定在一个仓库上，**一次注册只服务一个仓库**；改目录并保存
   后，已开启的 Provider 会自动用新目录重连。
4. 关闭开关：该 Provider 的 MCP 服务与技能立即卸载。**已在新请求里生效**；已加载到模型
   上下文里的旧技能文本会随会话历史保留，直到下一轮或压缩。
5. 如果 MCP 报错（例如首次 `uvx` 下载太慢 / CLI 不在 PATH），修正后点「重试连接」，或关闭再开启。

也可以在配置里直接写（一般不需要，设置页会自动保存）：

```yaml
- id: dsh-context-enhance
  name: '@morning-start/dsh-context-enhance'
  config:
    enabled:
      codegraph: true
      sidegraph: true
    roots:
      sidegraph: '/absolute/path/to/your-repo'
```

## 添加更多 Provider

三步：

1. 新建 `providers/<id>/provider.json`，填 `name` / `description` / `serverName` /
   `mcp` / `skills`（可选 `needsRoot`、`requirements`、`skillNote`）。
2. 把 SKILL.md 放进 `providers/<id>/skills/<name>/`（允许 `resources/`、`scripts/` 等子目录）。
3. 运行 `npm run check`（或 `node scripts/check.mjs`），重新加载插件即可；设置页会自动出现
   新卡片，**无需改 Host / Client 代码**。

字段说明、校验规则与示例见 [docs/PROVIDERS.md](docs/PROVIDERS.md)。

> 发布后的包不会自动热更新：新增 Provider 后要发新版本（或本地链接开发时重新加载插件 /
> 重启宿主）。Provider 只决定"怎么启动 MCP、附带哪些技能"，不执行任意插件代码。

## 工作方式

```
index.js                       Host 入口：Config（enabled / roots，volatile）+ 组装
src/host/catalog.js            读取 providers/*/provider.json 与技能，坏定义进 problems 跳过
src/host/frontmatter.js        SKILL.md 的轻量 front matter 解析（无运行时依赖）
src/host/hub.js                对账循环：启停 MCP / 技能、复用外部 MCP、目录变更重连、状态
src/host/http.js               /api/context-enhance/*：状态、开关、目录、重试（需登录）
client.js                      设置页：卡片、开关、状态轮询、目录输入、中英文本地化
providers/                    CodeGraph / Sidegraph / Serena 的清单、技能与许可证声明
scripts/check.mjs              不依赖宿主的静态自检
test/                          node --test 单元测试
```

- **配置**：`Config = Schema.object({ enabled: dict(boolean), roots: dict(string) })`，两字段
  都是 `.volatile()`，由 `dsh-settings` 投影成可写表单；设置页通过 Host 的
  `ctx.settings.update('dsh-context-enhance', …)` 写入，不直接改 profile 文件。
- **MCP**：stdio / streamable-http 的字段原样来自 manifest 的 `mcp`，经
  `ctx.mcpManager.register(name, entry)` 注册；`needsRoot` 的 Provider 在注册时把 `cwd` 设为
  仓库目录。
- **技能**：`ctx.skills.register()` 每个技能一条，`{{tool:<raw>}}` 占位符在注册时替换成
  `mcp__<实际 serverName>__<raw>`；所以即使首选 serverName 被占用而使用备用名，技能里的
  工具名仍正确。
- **设置页 API**：`/api/context-enhance/state`（GET）、`/toggle`、`/root`、`/retry`（POST
  JSON，同源 + 已登录会话）。页面每 1.5 秒轮询一次，仅在有待连接/重连的 Provider 时运行。

## 已知边界

- **Sidegraph / Serena 单仓库**：Sidegraph 的 MCP 进程以启动目录为仓库根，不提供按请求传
  `repoRoot` 的参数；Serena 由 `--project-from-cwd` 在启动时激活一个项目，运行中切换项目会
  受单项目上下文限制。本插件用一个可配置的 `roots.<id>` 解决，改目录保存或另外安装；不要
  指望它们自动跟随会话切换。
- **Serena 的语言服务器按需启动**：首次符号操作可能较慢；对应语言的运行时或语言服务器
  缺失时 Serena 工具会报错，本插件只启动 MCP 服务，不预装语言服务器。
- **没有 hooks 自动化**：Claude Code / Codex 的 SessionStart 记忆地图、Stop 捕获提醒、
  文件读前注入等不在本插件里；Sidegraph 的 27 个 MCP 工具与 14 个技能仍可用，模型需要按技能
  文本显式调用。`sidegraph-setup` 中依赖宿主 hooks 的步骤请按运行说明忽略。
- **上游版本是固定的**：`sidegraph==0.41.0`、`serena-agent==2.1.0`、CodeGraph 1.6.7（测试
  版本）。升级上游前先在沙盒里改版本实测；技能文本与 MCP 工具可能随上游变化。
- **cwd 默认值**：未填 `roots` 时 Sidegraph / Serena 用 DSH 宿主进程的启动目录，不一定是
  当前会话工作区；页面占位符显示实际生效值，建议显式填写。
- **只在本地注册**：不写入用户的 `cordis.patch.yml` 外部 MCP 行、不修改 `~/.dsh/AGENTS.md`、
  不安装上游 CLI、不运行 `codegraph init` / `sidegraph-init`。索引与 `.sidegraph` 的初始化
  仍由用户按上游文档完成。
- **同名外部 MCP 被复用**时，本插件无法停掉外部服务；关闭开关只撤销自己的技能。外部服务
  被禁用/删除时，下一次对账会自动改注册/启动自己的同名服务（若首选名被占用则用
  `<name>-enhance` 备用名）。如果外部同名独立行尚未产出任何工具（连接中/失败），工具前缀
  识别不到它，本插件可能注册失败并显示错误；先让外部行连上或停用它，再点「重试连接」。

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

改名为 `dsh-context-enhance` 后，在隔离沙盒 `enhance`（DSH 0.3.0-rc.4，profile
`sb-enhance`，端口 3101）中用实际宿主重新验证：

- 包 `@morning-start/dsh-context-enhance` / 插件行 `dsh-context-enhance` 激活成功、无激活警告；
  「设置 → 上下文增强」标签与自定义图标出现，页面渲染正常（中文、浅色）。
- 开启 CodeGraph：状态「MCP 已连接 · 1 个工具」，技能 `codegraph-explore` 注册成功。
- 填写 Sidegraph 仓库目录并开启：状态「MCP 已连接 · 27 个工具」，14 个技能注册成功
  （`uvx --from sidegraph==0.41.0`）。
- 加入 Serena 后重新验证：3 张 Provider 卡片正常；填写测试仓库目录并开启 Serena → 状态
  「MCP 已连接 · 22 个工具」，原创技能 `serena` 注册成功、无 warning；随后关闭回到「未开启」。
- 关闭开关：状态回到「未开启」。设置写入 profile 的 `cordis.patch.yml`
  （`enabled` / `roots`），重启宿主后 CodeGraph 自动恢复开启并重新连上。
- 接口路径为新的 `/api/context-enhance/*`；改名前的沙盒额外验证过设置页真实点击开关 /
  保存目录、关闭再开启的重连、以及错误码（相对路径 `400 ROOT_NOT_ABSOLUTE`、未知 Provider
  `404 UNKNOWN_PROVIDER`）。

尚未验证（如实说明）：英文界面与深色主题下的观感、模型在一次真实对话中调用新注册的
MCP 工具 / 加载技能（沙盒未选默认模型）、Serena 符号操作实际调用的语言服务器（只验证到
MCP 连接与 22 个工具被发现）、真实桌面 profile 里对已有 CodeGraph 独立行的复用（仅有单元
测试）、npm 发布后的安装。

## 许可

本插件代码为 MIT（见 [LICENSE](LICENSE)）。内置的第三方技能与说明来自 CodeGraph（MIT）与
Sidegraph（Apache-2.0）；Serena 仅通过 `uvx` 在用户机器上启动（GPL-3.0-or-later，未内嵌其
代码）。逐项归去见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
