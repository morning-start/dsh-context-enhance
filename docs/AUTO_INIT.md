# 自动初始化设计（Provider Auto-Init）

目标：**用户打开某个 Provider 的开关，就等于同意使用它**。系统在用户第一次真正使用这个 Provider 时，自动完成它需要的初始化、建索引、生成配置和增量刷新，让 Provider 可以直接使用；不再要求用户去终端手动跑 `codegraph init`、`sidegraph-init`、`graphify update` 或 `serena project index`。

只有两类情况才需要问用户：

1. 动作超出了“使用这个 Provider”的默认范围（例如安装系统级 CLI、修改宿主配置、访问需要额外授权的资源）；
2. 自动步骤失败，需要用户在“重试 / 跳过 / 查看原因”之间选择。

提问通过 DSH 原生的 `ctx.userQuestions.ask({ agent, signal, questions })` 发起，和模型调用 `ask_user_question` 使用同一套界面与回答结构（选项 label / 自定义文本）；不需要用户回到终端。

## 1. 设计原则

- **开关即授权**：Provider 自己的初始化步骤（索引、配置文件、`.gitignore` 追加）默认自动执行，不额外询问。
- **只问真正需要授权的事**：安装系统级工具、需要联网下载运行时、可能修改宿主/系统配置时提问；问题里写清要执行什么、为什么、影响是什么，并提供“总是允许”记忆选项。
- **异步、不阻塞会话**：初始化在后台进行；当前回合先用已有能力，状态写入 Provider 卡片（如「正在建立索引…」）；完成后 MCP 实例启动，下一次模型步骤 / 下一回合可见工具与技能。
- **幂等 + 单飞**：按 `provider + project root` 去重，一个项目只跑一个初始化任务；已就绪的项目直接跳过；重复运行安全。
- **不写宿主 hooks**：所有命令在 DSH Hub 内执行，只操作项目目录与用户自己工具目录；Sidegraph 初始化一律 `--no-hooks`。
- **失败降级**：初始化失败不终止会话；卡片显示失败原因与「重试」；同时用 userQuestions 问「重试 / 跳过 / 查看详情」。
- **只运行固定命令**：命令与参数来自 Provider 清单/内置定义，不使用 shell 拼接用户输入；日志截断后放入状态，不记录凭据。

## 2. 各 Provider 的初始化内容

### CodeGraph（全局策略，但索引按项目建立）

- 现状：开启后首个模型回合启动全局 `codegraph serve --mcp`，但目标仓库需手工 `codegraph init`。见 [provider.json](../providers/codegraph/provider.json)。
- 触发：开启 CodeGraph 后，某个会话首次进入模型回合。项目根取会话 cwd 向上最近的 `.git` 根（没有则 cwd）。
- 就绪判断：`<root>/.codegraph/` 存在（可再调用 `codegraph status <root>` 验证）。
- 自动步骤：
  1. 定位 CLI：优先 PATH 中的 `codegraph`；缺失时使用固定的 `npx --yes @colbymchenry/codegraph@1.6.7`（MCP 入口同样支持该回退，或直接统一为 npx 固定版本）。
  2. 未初始化：`codegraph init <root>` —— 建立 `.codegraph/` 并做首次索引。
  3. 已初始化但需要刷新：`codegraph sync <root>`（增量，见下“刷新策略”）。
- 刷新策略：同一项目首次激活时若上次同步超过阈值（建议 10 分钟）或检测到工作区变化，后台执行一次 `codegraph sync`；不阻塞当回合，失败只记录状态不打断。
- 需要提问的情况：CLI 安装 / npx 首次拉取失败（网络、权限）；`init` 或 `sync` 报错且原因不明。提供「重试」「跳过（本会话不再尝试）」「查看详情」。

### Serena（项目级）

- 现状：会话进入项目根后直接启动 `serena start-mcp-server --project-from-cwd`。实测（在当前仓库启动 Serena 时）服务器会自动创建 `.serena/project.yml`、`project.local.yml`、`.gitignore` 与 `memories/`；不需要预先写项目配置。见 [provider.json](../providers/serena/provider.json)。
- 触发：开启 Serena 后，会话首次进入项目根（`projectRoot: serena` 解析出的根）。
- 就绪判断：`<root>/.serena/project.yml` 存在（服务启动后自动出现）。
- 自动步骤：
  1. 正常注册并启动该项目的 Serena MCP 实例；首次启动会自动生成 `.serena/project.yml` 等项目配置（已实测）。
  2. 后台预热符号索引：`serena project index <root>`（把符号写入 LSP 缓存，加速首次符号操作）。索引失败不阻塞 MCP；工具仍可按需工作。
  3. 刷新：项目文件变化后按需再次 `serena project index <root>`（同一 debounce 策略）； Serena 的操作通常会按需启动语言服务器，首次符号操作可能较慢，属于正常。
- 启动顺序：MCP 实例可直接按现有流程启动，不需要等 bootstrap；索引步骤在实例启动后异步执行。
- 需要提问的情况：`uv` / `uvx` 缺失（询问是否允许自动安装 `uv`，或让用户提供路径）；Python 3.13 / 语言服务器下载失败；`project index` 超时（可降级为仅创建 `project.yml`，询问是否跳过索引直接启动 MCP）。
- 注意：技能文本里“首次操作可能等待语言服务器启动”的说明保留；自动索引完成后该提示仍然成立。

### Sidegraph（项目级）

- 现状：仅启动 `sidegraph-mcp`；依赖 `graphify-out/graph.json` 与 `.sidegraph/` store，均需手工准备。见 [provider.json](../providers/sidegraph/provider.json) 与 `providers/sidegraph/skills/setup/SKILL.md`。
- 触发：开启 Sidegraph 后，会话首次进入项目根（`projectRoot: git`）。
- 就绪判断：`<root>/.sidegraph/`（store）与 `<root>/graphify-out/graph.json`（graph）都存在。
- 自动步骤（按顺序，幂等）：
  1. 检查 `graphify` 命令：缺失时**先问用户**是否允许安装 `uv tool install "graphifyy==0.9.90"`（这是系统级工具安装，属于需要明确授权的动作）；问题提供「允许本次 / 总是允许 / 跳过」。
  2. 构建图：在项目根执行 `graphify update .`，环境变量 `GRAPHIFY_NO_AUTO_REFRESH=1`（避免 Graphify 改写其它宿主的 skills）。
  3. 确保根 `.gitignore` 含 `graphify-out/`；没有则追加一行（UTF-8，不破坏原内容）。
  4. 初始化 store：`uvx --from sidegraph==0.41.0 --python 3.13 sidegraph-init --no-hooks`（显式 `--no-hooks`，不向 Claude/Codex 写 hooks；已存在时幂等）。
  5. 验证 `.sidegraph` 与 `graphify-out/graph.json` 存在后，注册/启动该项目的 Sidegraph MCP 实例。
- 刷新策略：同一项目首次激活且超过阈值（建议 10 分钟）或工作区变化时，后台重跑 `graphify update .`（增量）；不阻塞回合。store 不需要重建。
- 需要提问的情况：`graphify` 缺失（安装授权，见上）；`uv` / `uvx` 缺失；`graphify update` 失败（可能仓库太大/超时/无网络）；`sidegraph-init` 失败（提示处理文档与重试/跳过）。
- 领域命名（domain naming）仍不在自动初始化范围：它是内容决策，应由用户在后续会话中触发 `sidegraph-name-domains`；初始化只保证“能用”。

### Context Mode（会话级）

- 无需显式初始化：首次启动 MCP 进程时自动创建项目数据库（`~/.context-mode/projects/<hash>/context.db`）；journal 在首个用户提示时由 hook 写入；索引在首次 `ctx_index` / 自动大结果外置时按需生成。
- 首次会话已自动启动实例（已有实现）；无需建索引命令，也不调用 `ctx_doctor` / `ctx_upgrade`（保持隐藏）。
- 唯一保持的自动行为：启用后首个模型回合启动会话级实例；如 Node 版本或 npx 拉取失败，走失败提示 + 重试。

## 3. 公共实现结构

- 新模块 `src/host/bootstrap/`：
  - `definitions.js`：每个 Provider 的初始化定义（就绪检测、命令步骤、环境变量、超时、需要提问的模板）。
  - `runner.js`：状态机与执行器 —— 单飞去重（key：`providerId + '\0' + root`）、步骤顺序执行、超时与取消、输出截断、失败上抛；注入 `runner` 依赖便于单测。
  - `questions.js`：把授权问题转换为 `ctx.userQuestions.ask(...)` 的请求（单问题 + 选项：允许本次 / 总是允许 / 跳过 + detail 说明）；记录本次回答，`总是允许` 记住到内存（必要时持久化到 Provider 配置）。
- Provider 清单增加可选 `bootstrap` 标识（或 `initProfile: 'codegraph' | 'serena' | 'sidegraph'`），Hub 只做路由，具体定义在 `bootstrap/definitions.js`；新增 Provider 时按需加定义。
- 生命周期接入：
  - `global.js`（CodeGraph）与 `project.js`（Serena / Sidegraph）在 `activate()` 拿到项目根后调用 `host.ensureBootstrap(provider, root, agent, signal)`；任务 fire-and-forget，完成后回调刷新/启动 MCP 实例。
  - bootstrap 未 ready 前，Provider 状态为 `initializing`（或沿用 `waiting` 并附 `bootstrap` 子状态）；MCP 实例在 ready 后注册，从而第一轮就有可用工具（若握手延迟，仍按既有规则下一模型步骤生效）。
  - 关闭开关 / Provider 卸载：取消运行中的 bootstrap 子进程（AbortSignal），清状态；`retry` 按钮重置 failed 状态并重新执行。
- 状态与 UI：
  - `state.providers[].bootstrap = { state: 'checking'|'asking'|'running'|'ready'|'failed'|'skipped', step, message, root }`；
  - 设置页卡片在状态行下方显示「正在准备 CodeGraph 索引…」/「初始化失败：<原因>」+「重试」按钮（本地化 en/zh）；
  - 用户提问走原生 `userQuestions` 卡片（与 `ask_user_question` 相同），不新增自建设置项。
- 日志：每个初始化任务保留最近 ≤ 2 KB 输出到 `bootstrap.log`（仅内存/状态，不写入仓库）；失败时详情可在 UI 展开。

## 4. 状态机

```
idle ──触发──> checking ──已就绪──> ready
                    │
                    ├─需授权─> asking ──允许──> running ──成功──> ready
                    │                     └─拒绝──> skipped
                    └─需要步骤─> running ──失败──> failed ──重试/提问──> asking/running
```

- 同一 `provider + root` 同时只有一个任务；其它会话/激活复用它（等待同一个 Promise）。
- 成功 / skipped 的结果放在内存 Map；同一会话内不重复询问。
- 任务取消：Provider 关闭 / 插件卸载 / 会话释放不取消已启动的系统安装，但取消后续步骤与状态更新。

## 5. 失败与授权问题示例

- **CodeGraph CLI 缺失**：可直接用 npx 固定版本（不提问）；npx 拉取失败时问：
  - 「CodeGraph 初始化失败：无法下载 codegraph@1.6.7。要重试还是跳过？」
  - 选项：`重试` / `本会话跳过`。
- **Sidegraph 缺 Graphify**：
  - 「Sidegraph 需要 Graphify 引擎来建立代码图谱。是否允许运行 `uv tool install graphifyy==0.9.90`？安装后会在本机 ^ 用户工具目录增加 graphify 命令（不会写入仓库）。」
  - 选项：`总是允许` / `仅本次允许` / `跳过 Sidegraph`。
- **uv / uvx 缺失**：
  - 「Serena / Sidegraph 需要 uv 工具运行器，当前 PATH 中没有 uvx。是否允许自动安装 uv？」
  - 选项：`总是允许` / `仅本次允许` / `跳过`（说明安装方式与影响）。
- **索引失败 / 超时**：
  - 「CodeGraph 为 <root> 建立索引失败（超时 120s）：<最后一行输出>。重试、跳过还是稍后处理？」
  - 选项：`重试` / `跳过`。

以上问题都通过 `userQuestions.ask()` 呈现，不依赖模型主动调用工具；回答仅用于初始化决策，不改变会话权限模式。

## 6. 需要确认的默认决策

1. CodeGraph 的 CLI：优先 PATH 上的 `codegraph`，缺失时用内置 `npx --yes @colbymchenry/codegraph@1.6.7`（MCP 启动同样回退）；是否接受把 MCP 入口统一为 npx 固定版本（避免用户全局安装）？
2. 系统级安装（Graphify / uv）先提问一次并记住「总是允许」；Provider 自身初始化（codegraph init、serena project index、graphify update、sidegraph-init、.gitignore 追加）按“开关即同意”自动执行、不再询问。是否同意？
3. 刷新 debounce 阈值建议 10 分钟；是否需要更短（如每次会话首个回合）？
4. Serena 的索引若超时可降级为仅创建 project.yml 并启动 MCP；是否接受这种降级？

## 7. 测试与验收

- 单测（fake runner）：
  - 每个 Provider：未初始化 → 自动执行步骤 → ready；已就绪 → 跳过；
  - CodeGraph：`.codegraph` 缺失触发 init，存在触发 sync；CLI 缺失走 npx；失败进入 failed 并可 retry；
  - Serena：project.yml 缺失触发 project index；uvx 缺失走提问；超时降级分支；
  - Sidegraph：graphify 缺失触发提问（允许/跳过/总是允许）；`--no-hooks` 必带；`.gitignore` 追加幂等；store 已存在跳过 sidegraph-init；
  - 并发单飞：两个会话同时激活同一项目只跑一个任务；
  - 状态：state.bootstrap 变化、关闭开关取消、retry 重新执行。
- 沙盒真实验收：全新 git 项目 → 开启 Provider → 发一条消息 → 自动出现 `.codegraph/`、`.serena/project.yml`、`graphify-out/graph.json` + `.sidegraph/`，卡片显示 ready，工具在后续步骤可见。
- 不回归：已有 28 个单测、`scripts/check.mjs`、`dsh_project_check`、发布流程。
