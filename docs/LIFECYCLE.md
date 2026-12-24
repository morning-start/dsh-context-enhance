# 生命周期与项目初始化（`/enhance init`）设计

> 状态：**阶段 1 已实现（2026-12-24）**——`/enhance` 命令、`Lifecycle` 服务、按工具实现的
> `defineToolLifecycle` 契约；阶段 2+ 仍是设计。实现范围与实测见第 8 节。
> 剩余阶段（2–3：共享主机工具、ledger、并发池、state/HTTP、设置页）的实施设计见
> [LIFECYCLE-NEXT.md](LIFECYCLE-NEXT.md)。
> 设计基线：`aea56d0`（0.2.0 自动初始化 + pnpm workspace SDK）。
> 相关：[自动初始化](AUTO_INIT.md) · [Provider 清单](PROVIDERS.md) · [README](../README.md)

## 0. 结论

1. 新增会话命令 **`/enhance`**，其中 `/enhance init` 把**当前项目**里所有**已开启、且有初始化配方**
   的 Provider 一次做完：已就绪的跳过，缺工具的走现有授权卡片（每种工具只问一次），结束时给出
   逐项结果。`status` / `retry` / `cancel` 是同一入口。
2. 先拆清生命周期：**开关（意图）→ 主机工具（机器级）→ 项目初始化（provider + root）→
   MCP 运行时（scope 级）→ 会话能力（会话 + provider）**。每层只回答一件事、只有一种键。
   今天 `bootstrap.state` 和 MCP `phase` 都叫 ready，这是最需要消除的歧义。
3. 编排只有一套：一个 `Lifecycle` 服务 + 现有的 `(provider, root)` 单飞任务注册表。
   `/enhance init`、会话首次回合的懒初始化、设置页的「重试 / 取消」、到期刷新都调用它；
   **init 只是新的入口，不是第二套 runner**。
4. 只在明确触发时工作：开关打开不装不跑、不启动进程；初始化也不启动别的项目的进程。
   init 完成后只对**发起它的在线会话**走一次正常激活路径（会话本来下一回合也会做这件事）。

## 1. 现状与缺口

已存在、继续保留的机制：

- `provider.json` 驱动的 Provider 目录（`scope` 决定加载策略；`bootstrap` 是初始化配方的 id）。
- 会话首次模型回合（`agent/inbox/claimed` / `agent/pre-step` 兜底）才绑定、才启动 MCP；
  空闲 TTL 回收实例；不同 scope 的池化键不同。
- [`bootstrap/runner.js`](../packages/sdk/src/bootstrap/runner.js)：`(provider, root)` 单飞、
  状态/日志、提问、取消、重试、共享 bin 目录；[`definitions.js`](../packages/sdk/src/bootstrap/definitions.js)
  里是三个 Provider 的初始化配方（CodeGraph / Serena / Sidegraph）；Context Mode 没有配方。
- `gated` 配方（CodeGraph、Sidegraph）在项目初始化 ready 之前不注册 MCP；Serena 不门控。
- 安装授权只走 DSH 原生 `userQuestions`，命令固定展示，选项为
  「让 Agent 安装 / 我自己安装 / 总是让 Agent 自动安装 / 跳过」。

需要设计与补齐的缺口：

| # | 缺口 | 证据 |
|---|---|---|
| G1 | 没有显式的「初始化这个项目」入口：只能等会话第一回合，或按 Provider 逐个点重试 | `hub.retry(id)` 只能单 provider；`bootstrap.ensure()` 只在策略 `activate()` 里调用 |
| G2 | 多项目状态被压成一个：`bootstrap.view(providerId)` 只返回优先级最高的那一条 | [`runner.js`](../packages/sdk/src/bootstrap/runner.js) `view()` / `roots()` |
| G3 | 主机工具没有共享：Serena 与 Sidegraph 各自调用 `ensureUv`，并发时可能问两次、装两次；PATH 覆盖只在 runner 进程内 | `definitions.js` 的 `ensureUv` / `ensureCodegraphCli` 与 Graphify 安装分支各自内联；`runner.js` 的 `sharedDirs` |
| G4 | 初始化状态只在内存：重启后没有「上次何时就绪 / 最近失败」；`status` 无从谈起 | `records = new Map()` |
| G5 | 根解析分散且规则不同：全局策略用 `resolveGitRoot(cwd)`，项目策略用 `provider.projectRoot`（`serena` / `git` / `cwd`） | [`global.js`](../packages/sdk/src/scopes/global.js) `bootstrapRootFor`、[`project.js`](../packages/sdk/src/scopes/project.js) `resolveProjectRoot` |
| G6 | 刷新只能被动：ready 后 10 分钟内的下一次激活才会再跑；没有手动 `--refresh` | `runner.ensure()` 的 `refreshMs` 分支 |
| G7 | 刷新的失败语义粗糙：刷新会新建一条 `checking` 记录，失败即 `failed`，哪怕旧产物仍然可用 | `startTask()` 替换原记录 |
| G8 | 已知体验缺口：提问只有中文、`asking` 无法从设置页取消、前置条件（Node / git / 语言运行时）未预检 | README「已知边界」与上一轮盘点 |

约束（设计不得破坏）：

- 不改变 `provider.json` 的 `bootstrap` 字段含义（它是配方 id）；不重命名既有配置键。
- 打开开关=同意该 Provider 初始化（现有语义），但**不**安装机器工具、**不**启动进程。
- 任何安装/写操作只由用户问答或已记住的 `installConsent` 触发；init 不新增"全部自动同意"。
- 不删除项目产物、不卸载全局工具；它们是用户资产，清理是另一个显式功能。
- 远端执行主机不支持（现有边界，不在本设计内）。

## 2. 生命周期模型

### 2.1 五层与键

| 层 | 主语（键） | 负责 | 事实来源 | 今天在哪 |
|---|---|---|---|---|
| L1 Provider 开关 | `provider.id` | 用户意图：开 / 关 | DSH settings（volatile Config `enabled`） | `index.js`、`hub.enabledOf` |
| L2 主机工具 | `toolKey`（`uv`、`codegraph-cli`、`graphify`；Node / git 属只读前置） | 探测、安装一次、版本、PATH 覆盖、同意记忆 | 进程内单飞记录 + `installConsent` | 散落在 `definitions.js` 各 `ensure*` 函数 |
| L3 项目初始化 | `(provider.id, root)` | 幂等配方：索引、配置、图谱、`.gitignore` | 项目产物（真相）+ 计划中的 ledger | `bootstrap/runner.js` 的 `records` |
| L4 运行时实例 | scope 键：global=`provider`；project=`(provider, root)`；session=`(provider, agent)` | MCP 注册、启动、重连、空闲回收 | `ctx.mcpManager` + 策略内存 | `scopes/global.js` / `project.js` / `session.js` |
| L5 会话能力 | `(agent, provider)` | 技能注册、工具可见性、管线适配、统计 | agent scope / bindings | `hub.attachCapabilities`、scopes 的 `assignments` |

一次「会话首次模型回合」的路径就是 L1→L5 的串联：

```
agent/inbox/claimed（或 agent/pre-step）
  └─ hub.activateAgent(agent)
       └─ 逐个 enabled provider：
            strategy.activate()
              解析该 provider 的 root        （L3 的键）
              └─ host.ensureSetup(provider, root, agent)  → 需要时跑配方（L3）、要工具（L2）
              └─ gate ready？ ──否──▶ 不注册 MCP，等 gate.settled（仅 gated 配方）
                              └─是──▶ strategy 注册 MCP 实例（L4）
                                        └─ attachCapabilities(agent, provider)（L5）
```

### 2.2 五组状态分开命名

对外（`state`、命令文本、设置页）不再只用一个 "ready"：

**A. Provider**：`enabled: boolean`（持久化的意图）。`disabled ⇄ enabled` 只改配置，不触发 L2/L3。

**B. 主机工具**（每进程探测，不持久化"present"）：

```
unknown ─check─▶ present ──(工具消失)──▶ missing
                    ▲                        │ require() 且无同意：任务进入 asking
                    │                        ▼
                    └──── installing ◀──(agent / 已记住 always)
```

`missing` 本身不是错误；是任务的 `asking` / `needs-install` / `skipped` 才对外可见。

**C. 项目初始化**（`(provider, root)`）：

| 状态 | 含义 | 进入 | 离开 |
|---|---|---|---|
| `pending` | 需要初始化（无记录 / 记录过期 / 产物缺失） | 初始、probe 失败、revision 或 pins 失配 | `ensure` / `init` → `checking` |
| `checking` | 只读探测中 | 任务启动 | 已有效 → `ready`；否则执行配方 |
| `asking` | 在等用户回答安装授权 | 工具缺失且无同意 | 答 agent/always → `running`；manual → `needs-install`；skip → `skipped` |
| `running` | 正在执行配方（含刷新） | 探测有缺口、或强制刷新 | 成功 → `ready`；失败 → `failed`（刷新失败另见下） |
| `ready` | 产物已验证（可带 warning） | 配方验证通过 | 显式/到期刷新 → `checking`（`mode: refresh`） |
| `failed` | 首次初始化失败；有 `message` + `command` + 日志 | 配方抛错 / 超时 / 验证失败 / 安装失败 | 只有显式 `init` / `retry`、或关开开关 → `checking` |
| `needs-install` | 用户选择自己安装，或无法提问 | 任务 | 同上 |
| `skipped` | 用户本次跳过 | `asking` 答「跳过」 | 同上 |
| `cancelled` | 被取消（关开关、`/enhance cancel`、宿主关闭） | abort | 下一次 `ensure` 自动重开任务 |

**`ready` 的正式定义**：目录里有本 Provider 应有的产物（probe 为真）**且** ledger 有一条
匹配的记录（`definitionRevision` 与固定版本 pins 都一致）。`probe` 为真但没有记录/记录过期
算 `pending`——这样插件升级改了配方或上游版本时，旧产物一定会被重新校验/重建，也不会因为
"文件在"就把过期索引当成就绪。ledger 不可用（`storageDomain` 缺失）时失去跨重启的跳过能力，
每次 `ensure` 先跑一遍（幂等，慢的步骤是 `sync` / `update` 之类），行为仍然正确。

**刷新语义的修正**：`ready` 记录发起 `mode: refresh` 的 `running` 期间，对外仍算
`ready`（带 `refreshing: true`），MCP 实例不被打断、gate 不重判；刷新**失败但 probe 仍为真**
→ 保持 `ready` 并挂 `warning`（错误信息/命令照常进日志与状态）。只有 probe 为假或首次
初始化失败才是 `failed`。这修正 G7。

**D. 运行时阶段**（现有字段，不改语义）：`off / waiting / starting / ready / reconnecting /
failed / error`。`waiting` 时由 `setup.state !== 'ready'` 推导文案「等待初始化」与
「等待会话使用」，不新增 phase 枚举；需要机器可读的话加 `waitingFor: 'init' | 'session' | null`。

**E. 会话能力**：派生状态——`attached` 当且仅当该 agent 的 provider 实例就绪且已绑定；不单独持久化。

### 2.3 主生命周期（一张图）

```
 开关(L1)      disabled ──打开──▶ enabled ────────────────────────────────────────┐
                                                                                    │关闭
 工具(L2)      probe ─▶ present │ missing ─(用户同意)─▶ installing ─▶ present       │
                                                                                    │
 初始化(L3)    pending ─▶ checking ─┬─(已 ready)─────────────▶ ready               │
 (provider+root)  ▲        │        │                            ▲  │               │
                  │        │        └─缺工具──▶ asking ─▶ running ─┘  │刷新到期/显式  │
                  │        │                     │  │        │        ▼               │
                  │        │                     │  └─skip─▶ skipped  running(refresh)│
                  │        │                     └─manual─▶ needs-install             │
                  │        └──────────────── 失败 ─▶ failed                           │
                  └──── /enhance init|retry / 关开开关 ◀── failed/skipped/…          │
                                                                                    │
 运行时(L4)    (无实例) ──gate ready + 会话激活──▶ starting ─▶ ready ──空闲 TTL──▶ (进程停，产物留)
                   ▲                                                                 │
                   └────────────── 下一次激活重启 ◀──────────────────────────────────┘
 会话能力(L5)  未绑定 ──实例就绪──▶ 绑定(技能/工具/管线) ──会话结束──▶ 解绑
```

### 2.4 不变量

- **I1 四个"好"分开说**：开启 ≠ 已初始化 ≠ MCP 运行中 ≠ 本会话已绑定。UI 必须分别显示；
  命令行结果只报初始化状态，运行状态留给设置页 / 常规状态。
- **I2 事实来源唯一**：项目产物是 L3 的最终事实，ledger 是带版本戳的缓存；L4 只从
  `ctx.mcpManager` 读；L5 只由策略绑定推导。不要把 `ready` 从 ledger 直接当真而不 probe。
- **I3 键不跨层**：任务 `(provider, rootKey)`；工具 `toolKey`；实例按 scope。init 不能拿
  "共享工具正在装"当一个 Provider 的任务，也不能把两个项目的初始化合成一个任务。
- **I4 幂等**：配方每一步都是「探测 → 决定 → 执行 → 验证」（现有配方大体如此：已有
  `.codegraph` 走 `sync`；`sidegraph-init` 只在缺 `.sidegraph` 时跑；`.gitignore` 只在
  缺行时追加）。重复 init 不产生重复副作用。
- **I5 同意只能来自人**：`init` 不新增授权通道；`installConsent` 只由问答的「总是」写入。
- **I6 关闭 = 停止，不是删除**：开关关闭/插件卸载 → abort 该 Provider 的任务、停止实例、
  撤掉技能与工具可见性；产物、ledger、全局工具、记忆全部保留。重新开启后由 probe 决定
  ready 还是 pending。
- **I7 刷新不打断服务**：只有「从无到有」的启动才过 gate；已有实例在后台重跑配方。
- **I8 不做后台自治**：没有定时器、没有文件监听。能触发工作的只有：会话激活、显式
  `/enhance` 命令、设置页按钮、插件启动时的只读 hydrate/probe。自动刷新仍是「ready 后到期
  的下一次激活」。

### 2.5 触发 → 行为

| 触发 | L1 配置 | L2 工具 / L3 任务 | L4 运行时 |
|---|---|---|---|
| 打开开关 | `enabled=true` | 不探测、不安装、不初始化（只登记意图） | 不启动 |
| 会话对某项目首次发起模型回合 | — | 对该会话每个 enabled 且可初始化的 Provider：解析 root → `ensure`（可能 asking/install/run，后台） | gate ready 的才注册/启动；Serena 立即启动 |
| `/enhance init` | — | 仅当前会话 cwd 下、enabled 且有配方的 Provider；非 ready 启动或加入现有任务；ready 跳过；等待到终态后汇总 | 完成后对**发起会话**调用一次正常 `activateAgent`（预热），不等 MCP ready |
| `/enhance init --refresh` | — | 对 ready 也重跑（`mode: refresh`） | 不打断当前实例 |
| `/enhance status` | — | 只读：probe + 任务快照 + ledger | 不动 |
| `/enhance retry` | — | 重跑失败/待装/跳过/取消的任务（当前会话 root 下） | 实例在下次激活时按 gate 重判 |
| `/enhance cancel` | — | abort 当前会话 root 下的进行中任务（不删任何东西） | 不动 |
| 设置页按 root「初始化 / 刷新 / 重试 / 取消」 | — | 同 `/enhance`，root 来自按钮所在行；没有在线会话而缺工具 → `needs-install`（见 4.6） | 不预热 |
| 插件 / DSH 重启 | 从 settings 恢复 | `hydrate` ledger + 后台 probe；没有任务 | 不启动进程，等激活 |
| `definitionRevision` 或固定版本变化（插件升级） | — | 记录失配 → `pending`；下次 init / 激活重跑 | 既有实例按新配置 |
| probe 发现产物缺失/损坏 | — | `pending`；下次 init / 激活重建 | gated 等新 ready |
| 项目目录已不存在 | — | 该 root 的候选丢弃，记录标 stale，不删 | 现有逻辑 |
| 关闭开关 / 卸载插件 | `enabled=false` / dispose | abort + 清任务；ledger 保留 | 停实例、撤技能/工具 |
| MCP 失败 →「重试连接」 | — | 若 L3 非 ready，先按 `/enhance retry` 做 | 现有 restart 路径 |

### 2.6 四个内置 Provider 的生命周期事实

| Provider | 运行时 scope | root 解析（当前） | 机器前置 | 首次初始化动作 | 产物 | 门控 | 刷新 |
|---|---|---|---|---|---|---|---|
| **CodeGraph** | global（一个 MCP 共享），索引按项目 | 全局策略：`resolveGitRoot(cwd)`（git 根，否则 cwd） | `codegraph` CLI（npm 全局） | 缺 `.codegraph` → `codegraph init -y <root>`；已有 → `codegraph sync <root>` | `.codegraph/` | 是：全局实例首次启动前要该 root ready | `sync`；10 分钟后的激活或 `--refresh` |
| **Serena** | project（每 root 一个 MCP） | `projectRoot: serena`：向上找 `.serena/project.yml` 或 `.git` | `uv` + `uvx`（`serena-agent==2.1.0`、Python 3.13 由 uvx 首次拉取）；语言运行时不在保证范围 | `uvx --from serena-agent==2.1.0 --python 3.13 serena project index .`（上游同时生成 `.serena/`） | `.serena/project.yml` 等 | 否：MCP 可先起 | `project index` |
| **Sidegraph** | project（每 root 一个 MCP） | `projectRoot: git`：向上找 `.git`，否则 cwd | `uv` + `uvx`、`git`、`graphify`（`graphifyy==0.9.90`） | 缺 graphify 则装 → `graphify update .`（`GRAPHIFY_NO_AUTO_REFRESH=1`）→ `.gitignore` 追加 `graphify-out/` → 缺 `.sidegraph` 则 `sidegraph-init --no-hooks --no-settings` | `.sidegraph/` + `graphify-out/graph.json` + `.gitignore` 行 | 是 | 同上（已有 store 跳过 init） |
| **Context Mode** | session（每会话一个 MCP） | 会话 cwd，**无项目初始化** | Node ≥ 24.15、`npx`（只检查，不自动装 Node） | 无 | 无（上游 `~/.context-mode`） | 不适用 | 不适用 |

对设计的两点含义：

- **CodeGraph 是"全局实例 + 项目产物"的组合**：`(provider, root)` 的 ready 只决定**全局实例
  能否首次启动**；实例已启动后，其他项目的索引不阻塞它（现有 `ensure()` 行为，保持）。
  所以 init 要为每个项目各自建索引，不能因为全局 MCP 已运行就跳过其他 root。
- **不同 Provider 的 root 可以不同**（例如没有 git 的目录里 Serena 找到祖先的
  `.serena/project.yml`，Sidegraph 回落到 cwd）。因此 `init` 必须**按 Provider 解析 root**，
  不能先算一个 `root` 传给所有 Provider。展示时按 root 分组。

## 3. `/enhance init` 流程

### 3.1 入口与语法

DSH 的 `ctx.commands` 是交互式 UI 的人类命令面：处理器拿到 `{ agent, rawInput, signal }`，
返回值直接由 UI 渲染，**不进入模型上下文**（只写 `command/run` / `command/done` 日志）。
注册用 `ctx.inject(['commands'], …)` 可选注入，没有命令面的宿主（无头运行）不受影响。
已检查当前桌面宿主同时提供 `commands`、`workingDirectory`、`storageDomain` 服务。

```
/enhance init [provider ...] [--refresh]
/enhance status [provider ...]
/enhance retry [provider ...]
/enhance cancel [provider ...]
/enhance help
```

- 命令名 `enhance` 目前没有第一方占用（现有：`compact`、`feedback`、`goal`、`plan`）。
- 无参数 = 当前会话 cwd 下所有 **enabled 且有 `bootstrap` 配方** 的 Provider（现在是
  codegraph / serena / sidegraph）；Context Mode 在结果里注明「会话级，无需项目初始化」。
- 显式列出的 Provider 必须存在、已开启、且可初始化；否则报错并**不执行任何动作**。
- 未开启的 Provider 一律不碰。
- `--refresh` 把 ready 的也重跑；`init` 默认会**重试** failed / needs-install / skipped /
  cancelled（显式意图就是"弄好"）；而被动的会话激活保持现状：不自动重试这些状态。
- 命令是**等待到终态**的：目标都到终态后返回一份摘要。若 UI 中止了命令调用（abort），
  任务本身不跟着死——它们是 hub 作用域的后台任务；用 `/enhance status` 再看结果。
  （`ctx.commands` 的取消只停止等待，处理器要自己遵守 signal；这里刻意**不**把调用方
  signal 传给任务，避免切走页面就把安装/索引杀掉。）
- 设置页 HTTP、将来的 Agent 工具调用的是**同一个 service 方法**（见 4.1、4.4），不复制逻辑。

### 3.2 一次 `init` 的步骤

```
1. 解析 cwd
   readSessionCwd(ctx, agent)  →  workingDirectory.get(session) 或 session.header.cwd
   无 cwd → 报错「当前会话没有工作目录」，不探测任何 Provider。

2. 选目标（不读项目）
   targets = [ enabled && bootstrap && (providerIds ? providerIds : 全部) ]
   对每个 target 调用策略的 rootFor(provider, agent) 得到各自的 root
   按 (providerId, root) 组成目标列表；无 bootstrap 的 enabled Provider 记为 no-setup。

3. Plan（只读，零副作用）
   对每个目标：
     probe = lifecycle.probe({ root, provider })         // 仅文件系统检查
     record = ledger.get(providerId, root)               // 匹配 revision + pins 才算数
     state = probe && record.ok ? ready : needs-init
     tools = 该配方会用到而本机缺的工具（which 查，不安装）
   如果全部 ready 且没有 --refresh → 直接返回「全部已就绪」，不创建任务、不启动进程。
   否则把 needs-init / refresh 的目标交给任务注册表。

4. 执行（共享工具串行，项目步骤有限并发，见 3.4）
   对每个目标（阶段 1 顺序执行；阶段 2 起按车道并发）：
     ready 且非 refresh       → 跳过（结果复用）
     已有同键任务（任何入口起的）→ join 同一个任务，不重复问、不重复装
     非 ready 且无任务           → 启动任务（走现有 runner 的 ensure/restart 路径）
     ready 且 refresh           → 启动 mode=refresh 的任务
   等待所有本次目标的 promise 进入终态。

5. 汇总
   逐项：ready / failed / needs-install / skipped / cancelled
   带 message；失败与待装带 command（完整日志在设置页）。
   有任何 failed 或 needs-install → 命令返回 error，否则 success（文本都列全量）。

6. 预热（只有会话入口）
   hub.activateAgent(agent)  → 已 ready 且 enabled 的 Provider 走一次正常激活：
   gate 放行 → 注册 MCP / 复用（不等 MCP ready，由 mcpManager.watch 驱动状态）。
   设置页/无 agent 的调用不预热任何进程。
```

### 3.3 探测（probe）与版本戳

每个配方新增：只读的 `probe` 与版本戳（`revision`、`pins`）。

- `probe(ctx)` → `{ ok: boolean, detail?: string }`：只做文件系统检查（不 spawn）。
- `revision`（整数，配方步骤/版本逻辑变化时手动 +1）与 `pins`（该配方依赖的固定版本，
  如 `serena-agent==2.1.0`、`graphifyy==0.9.90`、`codegraph@1.6.7`）。

现有配方的 probe（与今天 `run()` 末尾的验证一致）：

| 配方 | probe 条件 |
|---|---|
| codegraph | `<root>/.codegraph` 目录存在 |
| serena | `<root>/.serena/project.yml` 存在（索引失败但配置在 → 仍 ready，现状） |
| sidegraph | `<root>/.sidegraph` 存在 **且** `<root>/graphify-out/graph.json` 存在 |

ledger 记录里存 `definitionRevision` + `pins`。ready 判定 = `probe.ok` 且记录里两者与当前
一致（node 与 git 这类运行时不进 pins，它们由工具探测处理）。插件的 Provider 上游版本
在 `provider.json` 里，本来就随插件发布；改版本请同时 bump 对应配方的 `revision`
（或把版本纳入 pins 比较，实现时二选一，写进测试）。

### 3.4 并发、单飞与取消

- **任务单飞沿用现状**：registry 的键是 `(providerId, rootKey)`（root canonical + Windows
  忽略大小写）。`/enhance init` 与策略的 `activate()`、设置页的「重试」都调 `ensure`；
  同一键只存在一个任务，后到者拿到同一个 `{ state, gated, settled }`。一个已经 `ready`
  且没有 refresh 的任务不会被杀掉重跑。
- **主机工具单飞（新）**：`HostToolManager.require(toolKey, { agent, signal, label })`；
  同一 `toolKey` 同一时刻只有一次探测/询问/安装。答案通过后（agent 或已记住 always）
  只执行一次安装命令，成功后把 bin 目录加入 manager 的 PATH 覆盖（替代 runner 的
  `sharedDirs`），所有后续 `exec`/`which` 都能看到。并发场景：Serena 与 Sidegraph 同时
  缺 `uv` → 只弹一张 uv 授权卡；回答「跳过」时两者各自得到 `skipped`（同一个回答），
  回答「我自己安装」两者各自是 `needs-install`（带同一命令）。
- **车道（lane）**：
  - `tool` 车道：全局串行。安装命令改的是机器级状态（npm 全局前缀、uv 工具目录），
    不能并发；所有 `installing` 步骤在这里排队。
  - `project` 车道：按 root 限流，默认并发 2（可后置为配置）。不同 Provider 的配方互不
    依赖，可以有限并行；同一 Provider 的多个 root 也受同一上限约束。
  - 处于 `asking` / `needs-install` 的任务不占车道；刷新任务低优先级，排在显式 init 之后。
    实现可以先用"全局串行、仅工具安装互斥"的最简安全版，接口不变。
- **取消**：
  - `/enhance cancel [provider...]` 只取消**当前会话 cwd 解析到的 root** 上、属于这些
    Provider 的进行中任务；设置页按行取消对应的 `(provider, root)`。
  - abort 通过任务自己的 `AbortController`（关闭开关/插件卸载也是这一条路）；shell 层
    继续负责杀进程树。取消后状态 `cancelled`，已写的产物保留，下次 `ensure` 自动重开
    任务（现有行为）；ledger 不写 `ready`。
  - 刷新被取消：保持原有 ready 记录与 `ready` 状态。
- **失败分级**：工具安装失败 → `failed`（带固定安装命令）；配方命令失败 → `failed`（带该
  步命令）；问题服务不可用/没有 agent → `needs-install`；用户选跳过 → `skipped`。
- **超时**：沿用每个步骤的 `timeoutMs`；不新增"整次 init 总超时"（否则一个慢索引会让整批
  误判）。命令等待由用户取消，不是超时。

### 3.5 返回文本（示意）

`/enhance init` 成功时：

```
上下文增强 · 项目初始化  E:\Work\my-app

  CodeGraph   已就绪（本次跳过）
  Serena      已就绪
  Sidegraph   已就绪
  Context Mode  无需项目初始化（会话级）

3 个功能已就绪。
```

一个有失败时（命令结果 kind=error，但文本仍是完整清单）：

```
上下文增强 · 项目初始化  E:\Work\my-app

  CodeGraph   已就绪（本次跳过）
  Serena      失败 — Serena 项目索引失败（退出码 1）：…
              命令：uvx --from serena-agent==2.1.0 --python 3.13 serena project index .
  Sidegraph   已就绪

3 个功能中 2 个就绪、1 个失败。运行 /enhance retry serena 重试；完整日志见 设置 → 上下文增强。
```

`/enhance status` 只读输出同格式的状态表（含 `pending`、`needs-install`、`已取消`、
`运行中（步骤）`）；在从未初始化、且没有 ledger 的环境里，`status` 先做一次只读 probe 来
区分「已就绪」与「需要初始化」，**不**创建任务。

### 3.6 持久化：SetupLedger

- 用 DSH 的 `ctx.storageDomain`（当前桌面宿主可用）。在宿主侧声明一个 domain
  （`defineDomain` + `domainTable`；schema 用 `@deepseek-ai/schemastery`——已对照安装版
  `dsh-storage-domain/lib/index.js`，它 import 的是 schemastery 而不是 zod；SDK 需补
  `@deepseek-ai/dsh-storage-domain` 的 peer，并验证打包后可解析）：
  - 表 `setups`，键 `${providerId}\u0000${rootKey}`；
  - 记录：`{ providerId, root, definitionRevision, pins, state: 'ready'|'pending', readyAt,
    checkedAt, message?, command?, lastError? }`。
- 何时写：任务到 `ready` 时写 ready（带 revision/pins）；探测失败/初始化失败时写 pending
  + lastError（保留最近一次 ready 的 readyAt 方便 UI 展示"上次就绪"）。刷新失败但 probe
  仍真时 ready 保持，只更新 warning。
- `log` 不入库：日志是瞬时诊断（现有 4KB 环形缓冲），避免把项目路径、命令输出长期落盘。
- 降级：`storageDomain` 服务缺失或 open 失败 → 内存 ledger（行为正确性不变，只是丢失跨
  重启的跳过与历史）。错误要 warn，不阻塞插件启动。
- 不写任何文件到用户项目（除了配方本来就写的 `.gitignore` / 各自产物目录）；不写
  `cordis.patch.yml`；不写会话事件（`command/run|done` 是 `ctx.commands` 自己写的日志）。
- `installConsent` 仍留在插件 Config；ledger 只记录初始化状态。

### 3.7 设置页呈现

- 每张 Provider 卡片拆成两行信息：**初始化**（`setup.state` + step/message）与**运行**（现有
  `phase` 文案）。等待运行的 provider，若 `setup.state !== 'ready'` 显示「等待初始化」，
  否则显示「等待会话使用」。
- 新增按 root 的列表（`state.setups` 提供所有有记录/有任务/本次会话出现过的 root）：
  每个 root 一行状态 + 「初始化此项目」「刷新」「重试」「取消」按钮；任务进行中显示步骤；
  失败/待装展开命令与日志。英文文案随新增内容同批补齐（提问文案也是）。
- 轮询继续：存在 `checking / asking / running` 任务或 `refreshing` 时每 1.5 秒拉 `/state`；
  POST 后立即拉一次。
- 已知边界：设置页是全局页，不绑定会话；它只能对**已知 root**（ledger / 任务 / 活动会话）
  触发初始化。缺工具且当时没有在线 agent 可提问 → 直接 `needs-install` 并显示命令与
  「到会话里运行 /enhance init」提示（见 4.6）。

## 4. 本项目如何编排

### 4.1 组件与依赖方向

```
根 index.js（DSH 适配层）
  Config / consent / 取得 ctx 上的可选服务；registerCommands() 注册 /enhance
        │  组装
        ▼
createHub（packages/sdk/src/hub.js）── 拥有策略 + Lifecycle
   ├─ Lifecycle（lifecycle/service.js，阶段 1 已实现）
   │    plan / init / status / retry / cancel
   │    ├─ rootFor：scopes/root.js（按 provider，策略与 init 共用）
   │    ├─ lifecycleOf：lifecycle/tools/*.js（每个工具自己的 machine? / project?）
   │    ├─ tasks ：bootstrap/runner.js（单飞、状态、ask、日志、取消、retry/refresh 选项）
   │    ├─ tools ：lifecycle/tool-manager.js（阶段 2 计划：uv / codegraph-cli / graphify）
   │    └─ ledger：lifecycle/ledger.js（阶段 2 计划：storageDomain | 内存）
   ├─ Strategies（global / project / session）── MCP 运行时 + 会话能力
   │    gate = host.ensureBootstrap(provider, root, agent) → { gated, state, settled }
   ├─ commands.js（已实现）── /enhance 解析与文本；调 hub 的同一个 service
   └─ http.js（阶段 2/3）── state 增加 setups；POST /init、/cancel；其余不变
```

规则：

- **根包只做 DSH 适配**：Config schema、注册 `/enhance`、现有 HTTP 注册；阶段 2 再把
  `ctx.get('storageDomain')` 交给 hub。不放生命周期逻辑。仍然不产 `.d.ts`、仍然无构建步骤。
- **SDK 不直接 import DSH 运行时**（与现状一致：`schemastery`、`dsh-scope` 是 peer；
  `defineDomain` 例外，见 3.6，需要在实现前验证打包/解析）。核心函数继续只通过注入的端口
  （exec、which、questions、now、storage）触达外界，方便假实现单测。
- **策略只负责运行时与会话**：root 解析规则已从 `project.js` 的私有 `resolveProjectRoot` 与
  `global.js` 的 `bootstrapRootFor` 抽到 `scopes/root.js`，策略与 Lifecycle 共用；策略的
  MCP 启动仍等 gate ready（`ensureBootstrapFor` 逻辑保留）。
- **配方不感知其他 Provider**：工具模块只说"我需要 uv / 需要 graphify / 产物是什么"，
  共享与排序由 tool-manager / lane 负责（阶段 2）。阶段 1 里 `ensureUv`、`ensureCodegraphCli`、
  Graphify 安装仍由 `lifecycle/tools/shared.js` 提供、由配方调用。
- **一个操作一个服务方法、多个入口**：`hub.initProject({ agent?, root?, providerIds?,
  refresh? })`（以及 `retryProjectInit` / `projectInitStatus` / `cancelProjectInit`）是命令、
  设置页 HTTP、未来 Agent 工具的共同入口；Consent 只能由 userQuestions 回答。

### 4.2 工具生命周期接口：每个工具只实现自己有的阶段（已实现）

接口在 `packages/sdk/src/lifecycle/contract.js`：`defineToolLifecycle(spec)` 只有 `id` 必填，
`machine` 与 `project` 都可选；每个内置工具一个模块（`packages/sdk/src/lifecycle/tools/<id>.js`），
只写自己有的部分：

```js
// codegraph.js：有机器前置，也有项目阶段（门控）
export const codegraphLifecycle = defineToolLifecycle({
  id: 'codegraph',
  machine: { requires: ['codegraph-cli'] },
  project: {
    gated: true, refreshMs: REFRESH_MS, revision: 1, pins: { codegraph: '1.6.7' },
    probe({ root }) { return { ok: existsSync(join(root, '.codegraph')) } },
    async setup(ctx) { /* 缺 CLI 先问；缺索引 init，否则 sync；最后验证产物 */ },
  },
})

// context-mode.js：只有机器前置，没有项目阶段
export const contextModeLifecycle = defineToolLifecycle({
  id: 'context-mode', title: 'Context Mode', machine: { requires: ['node', 'npx'] },
})
```

| 工具 | `machine.requires` | `project` | 门控 |
|---|---|---|---|
| CodeGraph | `codegraph-cli` | 有：`.codegraph/`，`probe` + `setup` | 是 |
| Serena | `uv` | 有：`.serena/project.yml` | 否 |
| Sidegraph | `uv`、`git`、`graphify` | 有：`.sidegraph/` + `graphify-out/graph.json` | 是 |
| Context Mode | `node`、`npx` | 无 | — |

运行时的加载、空闲回收、技能 / 工具可见性不在这层重复实现：仍由 `provider.scope` 选中的
策略负责（`src/scopes/*.js`）。`defineToolLifecycle` 在模块加载时校验（缺 `probe` / `setup`、
非法 `gated` / `pins` 直接抛错），并把 `project.setup` 映射为 runner 认识的 `run`；工具作者只面对
这一种形状。`src/bootstrap/definitions.js` 只剩兼容再导出。生命周期服务用
`toolLifecycleOf(provider)`（`bootstrap` id，或 provider id）找到工具；`hasProject === false`
的工具被列为「无需项目初始化」，不被当成错误。

### 4.3 目标模块清单（带阶段 1 状态）

| 文件 | 状态 | 职责 |
|---|---|---|
| `packages/sdk/src/lifecycle/contract.js` | 已实现 | `defineToolLifecycle`：`machine?` / `project?` 可选分组 + 校验 |
| `packages/sdk/src/lifecycle/tools/*.js` | 已实现 | 每个工具一个模块（codegraph / serena / sidegraph / context-mode）+ 共用 helpers + 注册表 |
| `packages/sdk/src/bootstrap/definitions.js` | 已实现 | 兼容再导出（旧名字仍是同一批对象） |
| `packages/sdk/src/lifecycle/service.js` | 已实现（阶段 1 版） | plan / init / status / retry / cancel；按 Provider 解析 root；顺序执行；不做持久化 |
| `packages/sdk/src/commands.js` | 已实现 | `/enhance` 语法、目标检查、文本摘要；`ctx.inject(['commands'])` |
| `packages/sdk/src/scopes/root.js` | 已实现 | 统一的 `providerRootFor(provider, cwd)`；策略与 init 共用 |
| `packages/sdk/src/bootstrap/runner.js` | 已实现（部分） | `ensure` 支持 `retry` / `refresh`；按根 `cancel(providerId, root)`；根部摘要带 mode / updatedAt。refresh 失败保持 ready 留到阶段 2 |
| `packages/sdk/src/hub.js` | 已实现（部分） | 组装 Lifecycle；暴露初始化方法；默认 init 后预热会话。`state.setups` 留到阶段 2 |
| `packages/sdk/src/scopes/{global,project}.js` | 已实现 | root 解析改用 `scopes/root.js` |
| `packages/sdk/src/http.js` | 阶段 2/3 | `GET /state` 带 `setups`；`POST /init`、`POST /cancel` |
| `packages/sdk/src/lifecycle/tool-manager.js` | 阶段 2 | 工具键单飞、探测、安装、PATH 覆盖、安装车道 |
| `packages/sdk/src/lifecycle/ledger.js` | 阶段 2 | `SetupLedger`：storageDomain 适配、记录校验、内存降级 |
| `packages/sdk/src/bootstrap/questions.js` | 阶段 3 | 文案补英文；一张卡说明"哪些 Provider 需要这个工具" |
| `index.js` | 已实现（部分） | 注册 `/enhance`；阶段 2 再传 storage getter |
| `client.js` | 阶段 3 | 初始化/运行两行；按 root 列表与按钮；轮询条件 |
| `packages/sdk/test/*.test.mjs` | 已实现 | `lifecycle.test.mjs`（17 项）+ `hub.test.mjs` 新增 2 项；全量 67 项 |

### 4.4 接口（阶段 1 已实现的实际形状）

```js
// hub（也是/将要是命令、HTTP、Agent 工具的同一入口）
await hub.initProject({ agent, root?, providerIds?, refresh? })
// → { cwd, root, results: [{ providerId, name, root, state, step, message, command,
//                            updatedAt, reused? }], noSetup: [{ providerId, name, enabled, requires }] }
await hub.retryProjectInit({ agent, root?, providerIds? })     // 同 init，不 refresh
hub.projectInitStatus({ agent, root?, providerIds? })         // 只读，不创建任务
hub.cancelProjectInit({ agent, root?, providerIds? })         // → { cancelled: [...] }

// runner 的单个任务（根部摘要）
{ root, state, step, message, command, mode: 'init' | 'refresh', updatedAt }

// 工具自己实现的契约（defineToolLifecycle）
defineToolLifecycle({
  id, title?,
  machine?: { requires?: string[] },
  project?: {
    gated?, refreshMs?, revision?, pins?,
    probe({ root, provider }) { /* 同步只读 → boolean | { ok, detail? } */ },
    async setup(ctx) { /* → { state, message?, command? }；经 ctx.exec/ask/which/step/log */ },
  },
})
```

阶段 2 起会在 `state` 增加 `setups` / `providers[].setup`，以及工具管理器
`requireTool(key, { agent, signal, label, providers })`（草案见第 5 节阶段 2）。

### 4.5 与现有 API 的兼容

- `Config` 不改键；`installConsent` 语义不变。新配置（如并发上限）留到需要时再加。
- `hub.ensureBootstrap` 保留：策略继续通过 gate 对象工作；底层由 Lifecycle 提供同样的
  `{ state, gated, settled }`，所以策略的 `gate.settled.then(...)` 逻辑可以原样使用。
- HTTP 现有三条 POST 保留；`retry(id)` 的语义扩展为"该 Provider 在所有已知 root 上重跑
  非 ready 任务"（今天就是所有记录；不破坏）。`state.providers[].bootstrap` 继续存在，
  但文档标注为「聚合摘要，逐步迁移到 setups」。
- Provider 清单不变；`bootstrap` id 仍只允许内置三种（自定义配方的扩展留到以后：把
  definitions 注册表传进来即可）。

### 4.6 设置页触发时没有会话怎么办

`userQuestions.ask` 需要 `agent`。设置页按钮的 root 来自 ledger/任务，不一定有在线 agent：

1. 先在当前活动会话里找 root 相同且已绑定该 Provider 的 agent（策略有 `primaryAgent`），
   用它提问（和现在 `retry(id)` 的做法一致）。
2. 找不到且缺工具 → 不猜、不静默等：把任务置为 `needs-install`，卡片显示命令和
   「到会话里运行 /enhance init 可由 Agent 安装」；用户装好后点「重新检查」。
3. 工具都在 → 不需要 agent，直接跑配方。完成后**不**预热任何进程。

## 5. 分期与验收

### 阶段 1：入口（先用起来）—— ✅ 已实现（2026-12-24）

实际落地的内容与沙盒实测见第 8 节；下面保留最初的验收口径。

改：`scopes/root.js` 抽根解析；`lifecycle/service.js` 最小版（plan = 目标选择；init/status/
retry/cancel 包装现有 runner；不持久化）；`commands.js` + `index.js` 注册；`hub` 暴露方法；
`state` 暂不改。

- 行为：`/enhance init` 一次把当前项目所有 enabled 且有配方的 Provider 做完并汇总；
  `/enhance status|retry|cancel|help` 可用；其他入口不变。
- 单测：命令解析（未知 Provider、未开启、无 cwd）；每 Provider root 不同；`init` 与
  `activate` 同时发生只产生一个任务；`--refresh` 传达到 runner；失败/待装/跳过/取消的
  文本映射；序列化目标不回调 runner 也能单测。
- 真实验收：沙盒里开 2–3 个 Provider，在测试项目里 `/enhance init`；第二次 `/enhance init`
  报「已就绪」；关闭一个后不再碰它；Context Mode 显示"无需项目初始化"。
- **先验证一个假设**：在命令处理器里（不是模型回合中）调 `userQuestions.ask({ agent })`
  时，真实 UI 是否会弹出授权卡。不会 → 阶段 1 的缺工具路径直接 `needs-install`，把
  交互留给设置页与授权按钮（再设计补问方式）。

### 阶段 2：真正编排（共享前置、持久化、正确状态）

改：`tool-manager.js` 抽出（uv / codegraph-cli / graphify 单飞 + 车道）；让已声明的
`probe/revision/pins` 驱动 ready 判定，配方改用 `requireTool`；`ledger.js`（storageDomain）；
runner 重构（refresh 失败保持 ready）；`hub.state` 增加 `setups` 与 `setup`。

- 验收：全新环境（缺 uv、缺 graphify）下 `/enhance init`：uv 只问一次、graphify 只问一次，
  Serena 与 Sidegraph 都 ready；第二次立即「全部已就绪」且不 spawn；重启插件后
  `/enhance status` 仍 ready；删掉 `.sidegraph` 后 status 显示 pending、init 只修 Sidegraph；
  把某步弄失败 → 该项 failed + 别的仍 ready，`/enhance retry` 恢复；`--refresh` 期间正在
  服务的 MCP 不中断；取消一次 `installing` 后 `cancelled` 且可重试。
- 单测：工具键单飞（两 Provider 共用一个 uv 只问一次/只装一次/共享结果）；存储缺服务降级；
  revision/pins 失配 → pending；probe 假 → pending；刷新失败保持 ready+warning；取消不写
  ready；插件重启 hydrate 后不自动 spawn。

### 阶段 3：UI 与跨入口收口

改：`client.js`（初始化/运行两行、按 root 列表、初始化/刷新/重试/取消按钮、英文文案）；
`http.js` `/init` `/cancel`；设置页轮询条件；`questions.js` 英文；可选 Agent 工具
（与命令同一 service；需要 `defineTool` 的来源与 peer 依赖验证）。

- 验收：设置页对某个 root 触发的流程与 `/enhance init` 结果一致；失败/待装/取消/进行中
  都有对应 UI；英文界面走一遍；无在线会话时缺工具得到 `needs-install` + 提示。

### 阶段 4：以后再说（不在本次范围）

- `initConcurrency`、每个 Provider 的 refresh 策略等配置化；
- 供第三方 SDK 使用者注册自定义配方（definitions 注册表开放）；
- 文件变更指纹 / watcher 触发的刷新（目前只有激活 + 显式刷新）；
- 清理命令（删除产物/卸载工具）；多 root 批量扫盘初始化；
- Agent 工具如果阶段 3 没做，在这里按同一 service 补。

## 6. 明确不做

- 不引入第二套任务系统或第二个"初始化状态"；所有路径汇入 `(provider, root)` 任务。
- 不在打开开关时自动安装/初始化；不启动与当前会话无关的进程。
- 不让 Agent 或命令在无人同意时安装系统工具；不新增"全部自动同意"。
- 不自动重试失败任务（被动激活路径）；不自动删除任何产物或工具。
- 不把初始化状态写进会话事件 / 模型上下文（命令输出是给人看的 UI 文本）。
- 不支持远端执行主机、不替换 Serena 的语言服务器、不预装语法运行时。

## 7. 待验证的假设（实现时先确认）

| # | 假设 | 验证方式 / 失败时的退路 |
|---|---|---|
| V1 | 会话命令处理器里 `userQuestions.ask({ agent, signal, questions })` 能弹出原生卡片 | **阶段 1 未实测**（沙盒里工具都已安装）；后续用缺工具环境验证；不能则由任务降级 `needs-install` |
| V2 | 在插件全局上下文 `ctx.commands.register()` 可用，`/enhance` 不与第一方/别名冲突 | ✅ 已验证：沙盒里 `/enhance help`、`init`、`status` 正常渲染（2026-12-24） |
| V3 | `ctx.storageDomain` 在当前桌面可用，SDK 的 `defineDomain`（schemastery schema）依赖可解析、打包后仍可加载 | 阶段 2 在沙盒与 `pnpm pack` 产物里各验一次；不可用则内存降级、跳过能力按未记录处理 |
| V4 | 命令等待期间用户切走/取消调用，任务继续后台运行，`/enhance status` 可查 | **未实测**；实现上命令等待终态，任务不持有调用方 signal（调用方中止不会杀任务）。若真机行为不符，改为"启动即返回 + 状态卡查看" |
| V5 | `state.setups` 增加后，旧 `client.js` 仍能渲染（多字段忽略） | 阶段 2 更新 client 前用旧设置页跑一次 |
| V6 | 现有 `installConsent` 在真实设置更新路径下能持久化并在重启后生效 | 阶段 2 的「总是让 Agent 自动安装」实测（此前只有单测） |

## 8. 实现状态（阶段 1，2026-12-24）

已落地（代码与测试）：

| 部分 | 文件 | 说明 |
|---|---|---|
| 生命周期契约 | `packages/sdk/src/lifecycle/contract.js` | `defineToolLifecycle`；`machine?` / `project?` 可选 + 加载时校验；`normalizeProbeResult` |
| 每工具实现 | `packages/sdk/src/lifecycle/tools/{codegraph,serena,sidegraph,context-mode,shared,index}.js` | 三个项目配方迁入各自模块；Context Mode 只声明机器前置；`shared.js` 是共用步骤；`bootstrap/definitions.js` 兼容再导出 |
| 根解析统一 | `packages/sdk/src/scopes/root.js` | `providerRootFor`；global / project / session 策略与初始化共用 |
| Runner 扩展 | `packages/sdk/src/bootstrap/runner.js` | `ensure(..., { retry, refresh })`；`cancel(providerId, root?)`；根部摘要带 `mode` / `updatedAt` |
| 生命周期服务 | `packages/sdk/src/lifecycle/service.js` | `plan / init / status / retry / cancel`；按 Provider 解析 root；显式操作先校验；阶段 1 顺序执行；不做持久化 |
| 命令面 | `packages/sdk/src/commands.js` + 根 `index.js` | `/enhance init|status|retry|cancel|help`；`ctx.inject(['commands'])` 可选注册；根 `index.js` 调用 `registerCommands(ctx, hub)` |
| Hub | `packages/sdk/src/hub.js` | `initProject / retryProjectInit / projectInitStatus / cancelProjectInit`；**未指定 provider 子集**的 init/retry 完成后调用一次 `activateAgent(agent)` 预热（显式子集不预热） |
| 导出 | `packages/sdk/index.js`、`packages/sdk/package.json` | `defineToolLifecycle`、`createLifecycleService`、`toolLifecycles`、`toolLifecycleOf`、`providerRootFor`、`registerCommands` 等；子路径 `./lifecycle`、`./lifecycle/contract`、`./lifecycle/tools`、`./commands` |
| 测试 | `packages/sdk/test/lifecycle.test.mjs`（17 项）+ `hub.test.mjs` 新增 2 项 | 全量 `pnpm run check`：67 项通过 + `scripts/check.mjs` OK |

与设计稿的阶段 1 偏差（有意为之，阶段 2 补）：

- **顺序执行**：`init` 按 Provider 顺序等待。原因是没有共享 HostToolManager 时，Serena 与
  Sidegraph 并发缺 `uv` 会同时弹两张相同的授权卡；`--refresh` 也顺序执行。
- **probe / revision / pins 已声明但尚未驱动 ready**：阶段 1 的「已就绪跳过」依据进程内
  runner 记录；重启后没有记录的项目显示「未初始化」，运行 `/enhance init` 会重新执行
  （现有配方幂等）。阶段 2 用 ledger + probe 收口。
- **没有 ledger、`state.setups` / HTTP `/init`、没有 UI 改动**：设置页仍是逐 Provider 的旧
  卡片；`/enhance` 是目前唯一的多工具入口。
- **没有共享工具单飞与车道**：并发 / 跳过等路径下「同一工具只问一次」属于阶段 2。
- **runner 的刷新失败语义仍是旧的**：显式 `--refresh` 失败会把记录变为 `failed`；「刷新失败
  保持 ready + warning」是阶段 2 的修改。

沙盒真实环境验证（enhance，3101；CodeGraph / Serena / Sidegraph 已开启，工作区 `…/projB`）：

- 会话里发送 `/enhance help`、`/enhance init`、`/enhance status`、再次 `/enhance init`、
  `/enhance init serena --refresh`，均由 UI 正确渲染：第一次 init 顺序完成 3 个 Provider，
  文本为「共 3 个功能：3 个已就绪」；再次 init 三项均显示「已就绪（本次跳过）」；`status`
  显示「全部已就绪」；`--refresh` 显示「Serena 已就绪（已刷新）」。
- init 完成后默认激活路径预热成功：`state` 中 codegraph `ready`（1 工具）、serena `ready`
  （22 工具）、sidegraph `ready`（27 工具）；`--refresh` 期间 Serena MCP 仍为 `ready`。
- 顺序执行可见：第一次 init 轮询到 codegraph `ready`、serena `running`、sidegraph 尚无记录。

尚未真实验证（留到后续）：

- 命令处理器里缺工具时 `userQuestions.ask` 弹授权卡（V1，见第 7 节）；
- `/enhance cancel`、`/enhance retry` 的真实点击路径（单测覆盖）；英文界面；
- `init` 等待期间用户切走 / 取消命令调用（V4）。
