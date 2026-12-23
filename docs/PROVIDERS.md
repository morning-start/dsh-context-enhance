# 添加一个 Provider

Provider 是 `providers/` 下的一个目录；插件启动时读取它，并把它的 MCP 服务与技能注册到
DSH。**新增 Provider 不需要修改 Host / Client 代码**，也不需要执行 Provider 自带的代码。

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
| `homepage` | 否 | 上游仓库地址，卡片上的外链 |
| `upstreamVersion` | 否 | 适配/测试过的上游版本，卡片展示为 `适配版本 v…` |
| `requirements` | 否 | 前置条件说明（字符串或 `{ en, zh }`），显示在卡片上 |
| `serverName` | 否 | MCP 服务名（默认 = `id`）；`[A-Za-z0-9_-]{1,32}`，决定工具前缀 `mcp__<serverName>__` |
| `needsRoot` | 否 | `true` 表示该 Provider 的 MCP 进程需要一个仓库工作目录（仅 stdio）。设置页会显示目录输入框，Host 注册时把它作为 `cwd` |
| `mcp` | 是 | 传给 `ctx.mcpManager.register()` 的条目，见下 |
| `skills` | 否 | `{ "dir": "skills", "namePrefix": "sidegraph-" }`；扫描 `dir` 下每个含 `SKILL.md` 的子目录 |
| `skillNote` | 否 | 注册每个技能时前置到正文的说明；支持 `{{server}}` 占位符（替换为本次实际 MCP 服务名） |

### `mcp` 字段

直接映射到 DSH `ctx.mcpManager.register(name, entry)` 的条目（`enabled` 不接受，由开启状态决定）：

| 字段 | 说明 |
|---|---|
| `transport` | `"stdio"` 或 `"streamable-http"`（必填） |
| `command` / `args` / `env` / `cwd` | stdio：命令、参数、附加环境变量、工作目录（`needsRoot` 时 `cwd` 由插件覆盖为仓库目录） |
| `url` / `headers` | streamable-http：端点与请求头 |
| `startupTimeoutMs` | 启动 + 首次工具同步的预算；慢启动的运行时（如 `uvx` 首次下载）要调大 |
| `toolCallTimeoutMs` / `closeTimeoutMs` | 单次工具调用 / 关闭预算（毫秒） |
| `toolLoading` | `"eager"`（默认，所有工具都进上下文）或 `"on-demand"`（先 `mcp__<server>__load_tools` 加载） |
| `reconnect` | MCP 客户端重连策略对象，透传 |

`cwd` 里不要写机器相关的绝对路径；需要工作目录的项目用 `needsRoot: true`，由设置页的
`roots.<id>` 提供，留空则用宿主进程启动目录。

### `skills`

- 技能目录的每个子文件夹需要一个 `SKILL.md`，front matter 至少包含 `name` 与 `description`；
  支持 `description: >-` 折叠块、普通多行与单行标量。其余键会被忽略。
- 最终技能名 = `namePrefix + front matter 的 name`，必须是 kebab-case
  （`[a-z0-9]+(-[a-z0-9]+)*`）。建议统一加前缀，避免和用户已有技能冲突。
- 技能正文里的 `{{tool:<MCP 原始工具名>}}` 在注册时替换成
  `mcp__<实际 serverName>__<原始工具名>`。例如：
  `Call \`{{tool:codegraph_explore}}\`` → `Call \`mcp__codegraph__codegraph_explore\``。
- 技能正文里的 `{{server}}` 也会替换为本次实际使用的 serverName；适合写
  `mcp__{{server}}__<tool>` 这类通用前缀说明。
- 每个技能注册为 `source: "bundled"`、`provider: "context-enhance"`、模型与用户都可调用，
  `resourceBase` 指向其技能目录（模型会被告知相对路径以该目录为基准解析）。

## 最小示例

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
  "requirements": {
    "en": "Requires the mygraph CLI on PATH.",
    "zh": "需要 PATH 中有 mygraph 命令。"
  },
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

`providers/my-graph/skills/explore/SKILL.md`：

```markdown
---
name: explore
description: Use when you need to understand indexed code in this repository.
---

Call `{{tool:search}}` before grep or read. ...
```

最终会多出技能 `mygraph-explore`，调用工具时名称是 `mcp__mygraph__search`。

## 适配「MCP + 技能」不同时存在的上游

- 上游只有 MCP、没有 Skill（如 CodeGraph）：写一个最小 SKILL.md 说明何时调用、调用哪个工具、
  限制与反模式；不要凭空承诺自动注入。
- 上游只有 Claude/Codex 插件 hooks：本插件只搬 MCP 与技能文本，不移植 hooks。用 `skillNote`
  明确告知模型：工具名是 `mcp__<server>__<tool>`、没有自动提醒/注入、上游 slash 命令对应本插件
  的 `<prefix><name>` 技能。Sidegraph 的 `skillNote` 就是范例。
- 上游的 MCP 工具名里带非 `[A-Za-z0-9_]` 字符：先确认 DSH 的 `mcp-client` 规范化后的名字，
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
- Provider 必须自带技能目录里至少一个 SKILL.md 才能声明 `skills`；不写 `skills` 就是纯 MCP。
- `needsRoot` 只对 `stdio` 生效。
- MCP 条目优先选「已被同名外部服务占用且启用」的复用路径；如果首选名被一个**禁用**的配置行占用，
  插件会以 `<serverName>-enhance`（必要时 `-enhance2`…）注册自己的服务，并把实际名字替换进技能
  的工具占位符。因此技能永远不要写死 `mcp__xxx__`，应使用 `{{tool:xxx}}`。
