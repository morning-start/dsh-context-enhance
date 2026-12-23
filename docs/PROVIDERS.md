# 添加一个 Provider

Provider 是 `providers/` 下的一个目录；插件启动时读取它，并把它的 MCP 服务与技能注册到 DSH。
**新增 Provider 不需要修改 Host / Client 代码**，也不需要执行 Provider 自带的代码。

```
providers/
  <id>/
    provider.json         # 清单（必需）
    skills/               # 技能目录（可选；由清单的 skills 字段指定）
      <skill-name>/
        SKILL.md          # YAML front matter: name + description
        resources/...     # 可选，技能引用到的附件
    LICENSE               # 上游许可证（如果是内置第三方技能，建议保留）
```

## 清单字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 必须与文件夹名一致；小写字母、数字、`-`。也是配置 `enabled` 的键 |
| `name` | 是 | 显示名。字符串，或 `{ "en": "...", "zh": "..." }` |
| `description` | 是 | 一句话说明「是什么 + 带来什么」。字符串或 `{ en, zh }` |
| `scope` | 否 | 选择加载策略：内置 `"global"`（默认）或 `"project"`；决定进程何时启动、工具/技能对哪些会话可见。卡片上的范围徽标（「全局」/「项目级」）与加载说明也由该策略提供 |
| `projectRoot` | 否 | 仅 `scope: "project"`：从会话工作目录向上解析项目根的方式——`"cwd"`（默认，直接使用 cwd）、`"git"`（最近的 `.git`）、`"serena"`（最近的 `.serena/project.yml` 或 `.git`）；找不到标记时回退到 cwd |
| `homepage` | 否 | 上游仓库或官网地址；设置页卡片标题旁显示外链图标，点击在新标签页打开 |
| `upstreamVersion` | 否 | 适配/测试过的上游版本，卡片展示为 `适配版本 v…` |
| `requirements` | 否 | 前置条件说明（字符串或 `{ en, zh }`），显示在卡片上 |
| `serverName` | 否 | MCP 服务的基础名（默认 = `id`）；`[A-Za-z0-9_-]{1,32}`。全局 Provider 直接使用它（必要时 `-enhance` 备用名）；项目级实例为 `<serverName>-<12 位哈希>` |
| `mcp` | 是 | 传给 `ctx.mcpManager.register()` 的条目，见下 |
| `skills` | 否 | `{ "dir": "skills", "namePrefix": "sidegraph-" }`；扫描 `dir` 下每个含 `SKILL.md` 的子目录 |
| `skillNote` | 否 | 注册每个技能时前置到正文的说明；支持 `{{server}}` 占位符（替换为本次实际 serverName 中的值） |

### 内置加载策略

加载策略把「什么时候启动、实例怎么共享、技能和工具放在哪一层、卡片显示什么标签」
收在一个独立的模块里（`src/host/scopes/<scope>.js`）。Hub 只按 `provider.scope`
把生命周期事件路由给对应策略，Client 只渲染策略返回的 `presentation` 文案，不再写
`scope === 'project'` 这类判断。**新增一个普通 Provider 只需选已有 `scope`，仍然不用改
Host / Client 代码。**

- **`global`**：全局只保留**一个** MCP 实例；打开开关**不启动进程**，只把技能注册到全局层
  （所有会话可见），并确定实例名。任意会话首次发起模型回合（`agent/inbox/claimed` /
  `agent/pre-step`）时才启动这个唯一实例，所有会话共享；按使用它的会话计数，最后一个使用者
  释放后 5 分钟停止（技能保留），下次使用再启动。适合单进程即可服务任意仓库的工具（如
  CodeGraph 按 `projectPath` 查询）。同名且已启用的外部 MCP 会被复用（外部进程不归本插件
  启停）。
- **`project`**：打开开关不启动进程。当一个 live 会话（Agent）**首次发起模型回合**时，按其
  工作目录解析出的项目根启动一个实例；同一项目根的所有会话共享**同一个** MCP 进程与连接
  （引用计数），最后一个会话释放后保持 5 分钟热态再回收。实例的 serverName 带项目根哈希；
  技能注册到该会话的 Agent 作用域，其它项目实例的工具通过 `tools.restrict({ deny })` 对它
  隐藏。会话中途切换 cwd 时，下一次 `agent/pre-step` 会重新绑定。要求
  `mcp.transport === "stdio"`，`cwd` 由插件设为解析后的项目根。

### 新增一种加载策略

1. 在 `src/host/scopes/` 新增一个模块，导出工厂和 `presentation`；
2. 在 `src/host/scopes/index.js` 的 `defaultScopeDefinitions` 里登记 `{ id, create,
   normalizeManifest? }`。

策略工厂签名为 `create({ host, providers })`，返回对象需包含：

| 字段 | 作用 |
|---|---|
| `scope` | 策略 id |
| `presentation` | 设置卡片的 `badge` / `waiting` / `detail` / `ready`（各自是 `{ en, zh }` 文本，`ready` 可含 `{count}` / `{projects}` 占位符）以及 `showDetailWhenActive`、`showSkillsLoaded` 两个展示开关 |
| `reconcile()` | 根据启用状态准备 / 卸载；开关只改状态，不应在这里启动进程 |
| `activate(agent, state)` | 会话首次模型回合时调用；`state.scope` 是该会话的 Agent 作用域 |
| `onAgentCreated?(agent, state)` / `onAgentDisposed?(agent, state)` | 可选的会话创建 / 释放钩子 |
| `retry(provider)` | 「重试连接」按钮的恢复逻辑 |
| `view(provider, { byName, tools })` | 只返回该策略负责的状态字段；Hub 会与基础字段（含 `presentation`）合并 |
| `shutdown()` | 插件卸载 / 开关关闭后的清理 |

`host` 提供 `ctx`（策略通过它访问 `mcpManager`、`skills` 等服务）、`idleTtlMs`、
`enabledOf(id)`、`warn(...)`、`toolNames()`、`buildEntry(provider, overrides?)` 与
`agentState(agent)`。`normalizeManifest(manifest, id)` 可选，用于校验并提取该策略独有的
清单字段；catalog 会把它返回的字段并入 Provider 对象。

这样，新策略的范围徽标、等待/就绪状态文案（中英）会随 `state.providers[].presentation`
自动到达设置页，Client 无需新增分支或翻译键。Hub 的 `scopeDefinitions` 选项也可注入自定义
策略（单元测试用这个入口验证了无需改 Hub 即可接入新 scope）。

### `mcp` 字段

直接映射到 DSH `ctx.mcpManager.register(name, entry)` 的条目（`enabled` 不接受，由开启状态决定）：

| 字段 | 说明 |
|---|---|
| `transport` | `"stdio"` 或 `"streamable-http"`（必填；`project` 只支持 stdio） |
| `command` / `args` / `env` / `cwd` | stdio：命令、参数、附加环境变量、工作目录（`project` 时 `cwd` 由插件覆盖为项目根） |
| `url` / `headers` | streamable-http：端点与请求头 |
| `startupTimeoutMs` | 启动 + 首次工具同步的预算；慢启动的运行时（如 `uvx` 首次下载）要调大 |
| `toolCallTimeoutMs` / `closeTimeoutMs` | 单次工具调用 / 关闭预算（毫秒） |
| `toolLoading` | `"eager"`（默认，所有工具都进上下文）或 `"on-demand"`（先 `mcp__<server>__load_tools` 加载） |
| `reconnect` | MCP 客户端重连策略对象，透传 |

`cwd` 里不要写机器相关的绝对路径。项目级的 `cwd` 由会话工作目录解析，不要在清单里写死。

### `skills`

- 技能目录的每个子文件夹需要一个 `SKILL.md`，front matter 至少包含 `name` 与 `description`；
  支持 `description: >-` 折叠块、普通多行与单行标量。其余键会被忽略。
- 最终技能名 = `namePrefix + front matter 的 name`，必须是 kebab-case
  （`[a-z0-9]+(-[a-z0-9]+)*`）。建议统一加前缀，避免和用户已有技能冲突。
- 技能正文里的 `{{tool:<MCP 原始工具名>}}` 在注册时替换成
  `mcp__<实际 serverName>__<原始工具名>`；`{{server}}` 替换为实际 serverName（适合写
  `mcp__{{server}}__<tool>` 这类通用前缀说明）。例如：
  `Call \`{{tool:codegraph_explore}}\`` → `Call \`mcp__codegraph__codegraph_explore\``。
- 每个技能注册为 `source: "bundled"`、`provider: "context-enhance"`、模型与用户都可调用，
  `resourceBase` 指向其技能目录（模型会被告知相对路径以该目录为基准解析）。
- 全局 Provider 的技能注册在全局层；项目级技能的注册上下文是以该 Agent 为 scope key 的
  `createScope(ctx, agent).ctx`，所以只对该会话可见。

## 最小示例：全局 Provider

`providers/my-graph/provider.json`：

```json
{
  "id": "my-graph",
  "name": { "en": "My graph", "zh": "我的图谱" },
  "description": {
    "en": "Graph MCP tools plus a usage skill for exploring a repository.",
    "zh": "图谱 MCP 工具与使用技能，用于探索仓库。"
  },
  "homepage": "https://github.com/example/my-graph",
  "upstreamVersion": "1.2.3",
  "serverName": "mygraph",
  "scope": "global",
  "mcp": {
    "transport": "stdio",
    "command": "mygraph",
    "args": ["mcp"],
    "startupTimeoutMs": 60000
  },
  "skills": {
    "dir": "skills",
    "namePrefix": "mygraph-"
  }
}
```

## 最小示例：项目级 Provider

```json
{
  "id": "my-index",
  "name": "My index",
  "description": "Symbol index for the current project.",
  "serverName": "myindex",
  "scope": "project",
  "projectRoot": "git",
  "mcp": {
    "transport": "stdio",
    "command": "uvx",
    "args": ["--from", "my-index==1.0.0", "myindex-mcp"],
    "startupTimeoutMs": 300000
  },
  "skills": {
    "dir": "skills",
    "namePrefix": "myindex-"
  }
}
```

对应的 `providers/my-index/skills/explore/SKILL.md`：

```markdown
---
name: explore
description: Use when you need to understand indexed code in this repository.
---

Call `{{tool:search}}` before grep or read. ...
```

全局 Provider `my-graph` 打开后多出技能 `mygraph-explore`，工具名 `mcp__mygraph__search`；
项目级 `my-index` 会在每个项目根启动一个 `myindex-<哈希>` 实例，技能里自动引用该实例的
`mcp__myindex-<哈希>__search`。

## 适配「MCP + 技能」不同时存在的上游

- 上游只有 MCP、没有 Skill（如 CodeGraph）：写一个最小 SKILL.md 说明何时调用、调用哪个工具、
  限制与反模式；不要凭空承诺自动注入。
- 上游只有 Claude/Codex 插件 hooks：本插件只搬 MCP 与技能文本，不移植 hooks。用 `skillNote`
  明确告知模型：工具名是 `mcp__<server>__<tool>`、没有自动提醒/注入、上游 slash 命令对应本插件
  的 `<prefix><name>` 技能。Sidegraph 的 `skillNote` 就是范例。
- 上游 MCP 工具名里带非 `[A-Za-z0-9_]` 字符：先确认 DSH 的 `mcp-client` 规范化后的名字，
  再把技能里的 `{{tool:…}}` 写对；`mcp__` 前缀只保证 serverName 部分正确。

## 校验与重载

1. 把目录放到 `providers/<id>/`，`provider.json` 必须是合法 JSON，`id` 与文件夹名相同。
2. 运行 `node scripts/check.mjs`（或 `npm run check`）做静态校验；`node --test` 跑单元测试。
3. 重新加载插件（本地链接开发时在插件管理里重新启用，或重启 DSH），打开 **设置 → 上下文增强**。
   新卡片会自动出现，无需编辑 Client。
4. 若清单有误，该 Provider 不会让插件崩溃：设置页顶部「以下 Provider 定义未能加载」会列出
   `id + 原因`，其它 Provider 照常工作。修正后重载插件。

## 设计约束（不是限制）

- 同一份 catalog 里 `serverName` 不能重复；`id` 不能重复。
- 声明 `skills` 时必须至少有含 `SKILL.md` 的技能目录；不写 `skills` 就是纯 MCP。
- `scope: "project"` 只支持 `stdio`；`projectRoot` 只能是 `cwd` / `git` / `serena`。
- 项目级实例名由 `<serverName>-<哈希>` 生成（13 位哈希后缀），因此 `serverName` 基础名不要太长。
- 全局 Provider 的能力：同名且启用的外部 MCP 会被复用；如果首选名被一个**禁用**的配置行占用，
  会以 `<serverName>-enhance`（必要时 `-enhance2`…）注册，并把实际名字替换进技能的工具占位符。
  因此技能永远不要写死 `mcp__xxx__`，应使用 `{{tool:xxx}}` 或 `{{server}}`。
- 项目级的隔离覆盖工具与技能；mcp-client 上报的服务器 `instructions` 是全局 prompt section
  （目前 Serena 仅一行连接提示，Sidegraph 在非 Grok 宿主不下发）。
