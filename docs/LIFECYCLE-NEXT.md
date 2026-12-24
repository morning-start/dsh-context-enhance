# 生命周期后续实施设计（阶段 2–3）

> 状态：**P2a–P2c、P3a、P3b（设置页与英文 UI 文案）已实现（2026-12-24）**；双语问题/命令文本与
> P3c Agent 工具尚未做。实现状态与真实验收见第 12 节。
> 基线：`2e14df7`（阶段 1，见 [LIFECYCLE.md](LIFECYCLE.md) 第 8 节）。
> 目标：把 `/enhance init` 从「能用」推进到「可长期依赖」——一个主机工具只问一次、初始化状态跨
> 重启、刷新不降级、多 Provider 可并发、设置页能看也能操作。

## 0. 剩余工作总览

| 步骤 | 内容 | 依赖 | 交付后得到 |
|---|---|---|---|
| **P2a** | `HostToolManager` + 主机工具接口 | — | uv / codegraph-cli / graphify 等按工具键单飞、串行安装、一次提问；`machine.requires` 真正生效 |
| **P2b** | `SetupLedger` + probe/revision/pins 驱动 ready | S2 烟测 | 重启后仍显示已就绪；产物缺失/版本变更自动回到 pending；刷新失败不降级 |
| **P2c** | 并发池（默认 2）+ 取消/等待细化 | P2a | `init` 不再一个接一个等；工具安装只需一次；取消互不拖累 |
| **P3a** | `state.setups` / `state.tools` + HTTP `/init`、`/cancel` | P2b | 设置页有可用的后端状态与操作 |
| **P3b** | 设置页「项目」区 + Provider 卡片拆分 + 轮询 + 双语 | P3a | 用户能看见并操作完整生命周期 |
| **P3c**（可选） | Agent 工具（同一 service） | P3a | 模型在自然语言请求下也能 init / status |

顺序是有意的：工具单飞是并发的前提（阶段 1 的顺序执行就是在绕开它）；ledger 让「跨重启」与
「刷新不降级」成立，也是设置页项目列表的数据源；HTTP 与 UI 最后接，避免先做假状态。

开工前先做两个小烟测（§1），结论会影响后面的实现方式；其余按 P2a → P2b → P2c → P3 推进。

## 1. 开工前的两个烟测

### S1 · 命令处理器里缺工具时的授权卡（LIFECYCLE §7 的 V1）

目前沙盒工具齐全，没验证过 `/enhance init` 在**缺工具**时 `userQuestions.ask` 是否会在会话里
弹卡（阶段 1 只是在命令 handler 里传了 `agent`）。

- 做法：启动一个 `enhance` 沙盒，PATH 只保留运行 DSH 需要的目录，去掉 `uv`、
  `graphify`、`codegraph` 所在的目录（或在一层临时 PATH 目录里只放 node/npm 等）；开关打开
  Serena（只需要 uv），在会话里发 `/enhance init serena`。
- 期望：命令挂起；会话出现 uv 授权卡；选「让 Agent 安装」→ 安装并继续 → 命令返回已就绪。
- 若不能弹卡：`askInstallChoice` 现有降级（无服务/失败 → `manual`）会让任务落在 `needs-install`，
  命令文本带安装命令；用户装好后 `/enhance retry serena`。P2a 的 HostToolManager 沿用同一降级，
  不为此另做一套 UI。

**结论（2026-12-24，已在 sandbox 实测通过）**：把沙盒启动 PATH 中带 `uv/uvx` 的 shim 目录去掉
（保留 node / npm / git），清掉 projB 的 `.codegraph/.serena/.sidegraph/graphify-out` 与 ledger 后
在会话发送 `/enhance init`。实测：CodeGraph 先 ready；`state.setups` 为 `serena:checking,
sidegraph:checking` 而 `state.tools` 为 `uv:asking`（两个 Provider 共用**一个** uv 任务/一张卡）；
会话出现「uv 工具运行器安装授权」卡；点选项「让 Agent 安装」并提交后，uv 安装成功并自动继续
（tools `uv:ready, git:ready, graphify:asking`，Serena 开始执行配方）。选择路径已验证；随后
Serena 因这个裁剪环境缺少 uv 工具环境变量报 `EOF when reading a line`（环境问题，与授权链路无关）。
没有提问服务/agent 时仍按原降级落 `needs-install` + 命令。

### S2 · `storageDomain` 往返 + 打包烟测（V3）

**结论（2026-12-24，已在 sandbox 实测）**：

- `domainTable(schema)` 的 `schema` 必须是 **zod**（domain 层调用 `valueSchema.parse(raw)` 校验
  每条存储记录）。`dsh-storage-domain` 自己的 Config 确实用 schemastery，但**记录 schema 是 zod**；
  早先 LIFECYCLE §3.6 的「zod」是对的，中途以为 schemastery 是误读——已按实测改正。
- 根 `index.js` 建 domain `context_enhance_state@1`（表 `setups`，zod schema），把 spec 传给 hub；
  根包 `peerDependencies` 增加 `@deepseek-ai/dsh-storage-domain` 与 `zod`（宿主分别提供 0.3.0-rc.4
  与 zod 4.6.6；linked 插件的 peer 解析会自动使用宿主副本）。SDK 的 ledger 是纯 JS，注入 facility
  + spec，所以单测不需要宿主包。
- **服务可能在插件激活之后才挂载**（重启后首次 apply 时 `ctx.get('storageDomain')` 恰好在，但
  `ctx.inject(['storageDomain'])` 的 attach 会与构造时的 `open()` 竞争，第二次 open 报
  `already-open`）。实现：hub 用 `ctx.inject(['storageDomain'], ...)` 调 `attachStorage()`，
  ledger 的 attach 先 `await` 正在进行的 `open()`，已是 domain 则不再 open。单测覆盖了这个竞争。
- 实测文件：`<sandbox home>/storages/context_enhance_state.json`；重启后 `state.storage === 'domain'`，
  `state.setups` 三项 ready，`/enhance init` 三项「本次跳过」不重跑。
- storage 缺失/open 失败 → 内存降级（`state.storage === 'memory'`，UI 显示提示）；不阻塞启动。

## 2. P2a · 共享主机工具（HostToolManager）

### 2.1 现在的问题

- `ensureUv` / `ensureCodegraphCli` 在 [tools/shared.js](../packages/sdk/src/lifecycle/tools/shared.js)，
  Graphify 安装内联在 sidegraph 配方里；每个配方各问各的：并发时会同时冒出多张相同的授权卡，
  用户选「跳过」/「我自己安装」后下一个 Provider 还会再问。
- runner 的 `sharedDirs` 只保证「装过之后能找到」，不保证「只装一次」。
- `machine.requires` 目前只是声明，没被执行/检查。
- 因此阶段 1 的 `init` 只能顺序跑。

### 2.2 主机工具接口（每个主机工具自己实现探测、提问、安装）

在 [contract.js](../packages/sdk/src/lifecycle/contract.js)（或同级 `machine/contract.js`，二者择一）
增加 `defineHostTool(spec)`。与工具生命周期一样：**只实现自己有的部分**；状态、车道、单飞、
PATH、取消都归 manager。

```js
defineHostTool({
  id: 'uv',                       // 与 tool lifecycle 的 machine.requires 对齐
  title: 'uv',
  requires: [],                   // 其他 host tool key；graphify: ['uv']
  managed: true,                  // false = 只检查、不自动安装（git / node / npx）
  rememberKey: 'uv',              // installConsent 的键；默认 = id
  probe(ctx) {                    // 只读；可 async（版本检查用 ctx.exec）
    // ctx: { which, exec, signal, platform, env }
    // → boolean | { ok: boolean, detail?: string }
  },
  command(ctx) { return '...' },  // 固定安装命令：卡片里展示、失败时带出
  question(ctx) { return { header, question, detail } },   // 缺工具卡片的正文（选项与「总是」由 manager 统一）
  async install(ctx) { /* 只有用户同意或已记住 always 才会调用；固定 argv；→ { ok, message? } */ },
  async afterInstall(ctx) { /* 补 bin 目录（ctx.addPath）、复验；返回 false 视为安装未生效 */ },
})
```

首批主机工具（`lifecycle/machine/` 下每个一个模块）：

| key | probe | install（经同意后） | 备注 |
|---|---|---|---|
| `uv` | `which('uv') && which('uvx')` | 官方安装脚本（PowerShell / sh） | 装后把 `~/.local/bin`、`~/.cargo/bin`（Windows）、`UV_INSTALL_DIR` 与 `uv tool dir --bin` 加进 overlay |
| `codegraph-cli` | `which('codegraph')` | `npm install -g @colbymchenry/codegraph@<pin>` | 装后补 `npm prefix -g` 的 bin 目录；文案沿用今天 |
| `graphify` | `which('graphify')` | `uv tool install graphifyy==0.9.90` | `requires: ['uv']`；装后补 uv tool bin 目录 |
| `git` | `which('git')` | —（`managed: false`） | 缺失 → 直接 `needs-install` + 提示，不弹安装卡 |
| `node` | `node --version` ≥ 24.15.0 | —（`managed: false`） | 版本不满足 → `needs-install`，给升级提示（不自动装 Node） |
| `npx` | `which('npx')` | —（`managed: false`） | 同上 |

工具生命周期这边：`codegraph.requires = ['codegraph-cli']`、`serena.requires = ['uv']`、
`sidegraph.requires = ['uv', 'git', 'graphify']`、`context-mode.requires = ['node', 'npx']`
（已声明，P2a 起被 `plan` 与配方真实使用）。

### 2.3 Manager 的骨架与并发语义

```
createHostToolManager({ definitions, exec, which, userQuestions, consentOf, rememberConsent,
                        baseEnv, now, warn })
  .acquire(key, { agent, signal, label, providers })  → Promise<Result>
  .probeAll(keys)                                     → [{ key, ok, detail?, managed }]   // 只读，plan 用
  .pathDirs()                                         → string[]                         // runner 的 which/exec 前置
  .states()                                           → [{ key, state, message, command, updatedAt }]
  .shutdown()
```

`Result = { ok: true } | { ok: false, state: 'needs-install' | 'skipped' | 'failed' | 'cancelled', message, command }`

- **一条 `tool` 车道**：所有主机工具任务串行（FIFO）。安装改的是机器级状态（npm 全局前缀、uv
  工具目录），不能并发；顺带避免同一时刻多张授权卡。
- **按 key 单飞**：同 key 的任务在队列里或运行中时，新的 `acquire` 只是加一个 waiter，不会二次
  probe / 提问 / 安装。不同 key 的调用排在同一车道后面。
- **waiter 与取消**：每个 `acquire` 带自己的 `signal`，abort 只把自己从 waiter 集合移除；仍有人
  在等就继续。没有 waiter 才 abort 当前安装（杀进程树）并丢弃该任务；之后重新 `acquire` 会重新
  probe / 提问（与今天「失败/跳过后不自动重试，显式重试才再问」一致）。
- **提问**：worker 用当前第一个存活 waiter 的 `agent` 调 `userQuestions.ask`（复用
  [questions.js](../packages/sdk/src/bootstrap/questions.js)）；该 waiter abort 则换下一个存活
  waiter 重问一次；没有 waiter → 任务以 `cancelled` 结束。`consentOf(rememberKey)` 为真时跳过
  提问直接安装；回答「总是」调 `rememberConsent`。
- **probe / 结果**：每次新任务先 `probe`；为真即成功（不安装）。`managed: false` 且 probe 为假 →
  立即 `needs-install`（不带提问）。安装完再 probe（或 `afterInstall`），仍为假 → `failed`。
- **PATH overlay**：manager 维护 `extraDirs`；`install` 里的 `ctx.addPath` 写进去。`pathDirs()`
  给 runner 的 `which` / `exec` 每次调用前置；因此已就绪的任务与后续任务都能看见刚装的工具。
- **状态**：`states()` 只为「当前在跑 / 最近失败 / 待安装」的 key 保留条目（供 `state.tools`），
  `present` 的 key 可省略；进程内不缓存「已安装」。
- **日志**：每个工具任务自己带环形日志（与 runner 的 `log` 分开，条目有界）；失败/待装时任务通过
  result 的 message/command 呈现；完整日志可在 `state.tools[].log`（小上限）或 UI 的 details 里看。
- 只有 `installConsent` 持久化；工具存在与否每次新任务 probe。

### 2.4 与 runner、配方、宿主接线

- **runner**：`createBootstrap({ ..., tools })`。`buildContext` 增加
  `ctx.requireTool(key, { label, providers })`（调用 manager.acquire，传 `record.controller.signal`、
  `record.lastAgent`、以及需要该工具的 provider 名列表）；`ctx.which` / `ctx.exec` 每次调用用
  `tools.pathDirs()` 拼 `extraDirs` 与 `PATH`（替代现在 buildContext 时一次算好的 `env` 与
  `sharedDirs`）。runner 不再自己维护 bin 目录。
- **配方**：改成 `const uv = await ctx.requireTool('uv', { label: 'Serena' }); if (!uv.ok) return outcomeOf(uv)`；
  删掉 `ensureUv` / `ensureCodegraphCli` / 内联 Graphify 安装分支；`shared.js` 只留常量、超时、
  `failureText`、`ensureGitignoreEntry` 等纯工具。`outcomeOf(toolResult)` 把
  `{ state, message, command }` 直接映射为配方 outcome。
- **创建位置**：根 `index.js` 现在给出 `exec / which / userQuestions / consent`。改为在那里
  `createHostToolManager({...})`，把 manager 传给 `createBootstrap({ tools })` 与 `createHub({ tools })`
  （后者用于 `state.tools`）；`index.js` 的 Config 不变。
- **plan**：`service.plan/status` 调 `tools.probeAll(requires)` 只读列出缺的工具（不安装、不提问）；
  `/enhance init` 的命令文本可提示「需要 uv」。`init` 本身仍由配方在需要时 acquire，不做预先批量安装。

### 2.5 验收与测试（P2a）

- 两个 Provider 同时缺 `uv`（Serena + Sidegraph 同时 init）→ 只出现一张 uv 卡、只执行一次安装；
  两者随后各自 ready。
- graphify 缺、uv 也缺且无「总是」同意 → 先问 uv（装）再问 graphify（装），顺序正确；只各一次。
- 回答「跳过」/「我自己安装」→ 同一批里所有等这个工具的 Provider 都得到同一个结果（skipped /
  needs-install，同一命令），之后显式 `init`/`retry` 会再问。
- `installConsent` 为真 → 不再提问直接装；真实宿主里「总是」落盘并跨重启生效（V6）。
- 取消一个 waiter（关掉一个 Provider）不影响另一个仍在等待的 Provider 的安装；两者都取消 → 安装
  进程树被中止，重新 acquire 可重试。
- 不同 key 的安装不重叠（用假 exec 记录并发区间断言）；安装后任务/后续任务的 `which/exec` 能看到
  新目录（overlay）。
- `node` 版本低于 24.15 → context-mode 报告 needs-install（不弹安装卡）。
- 真实沙盒：按 S1 的缺工具 PATH 跑 `/enhance init`，走「让 Agent 安装」→ 全部 ready。

## 3. P2b · 持久化与就绪判定（`SetupLedger`）

### 3.1 存储格式

- 新文件 `packages/sdk/src/lifecycle/ledger.js`，导出 `createSetupLedger({ warn, now })`（
  storageDomain 由调用方传入或内部 `ctx.get('storageDomain')`）。
- 声明（record schema 用 zod，见 S2）：
  - domain 名建议 `context_enhance_state`，`version: 1`，表 `setups`。
  - 记录字段：
    `{ providerId, root, definitionRevision, pins: { [name]: version }, state: 'ready' | 'pending', readyAt?, checkedAt, message?, command?, lastError? }`
  - 键：`sha256(providerId + '\0' + rootKey(root))` 的前 32 位十六进制（避免把 Windows 路径的
    盘符/冒号/反斜杠塞进 KV key）；记录里带完整 `providerId` 与 `root`，`entries()` 读回后建内存索引。
  - 不存 `log`（日志是瞬时诊断；runner 继续用 4KB 环形缓冲），不存用户数据、不写会话事件。
- 打开/关闭：`service.hydrate()` 在 `hub.start()` 后 fire-and-forget；`open` 失败/服务缺失 → 内存
  ledger（`persistent: false`），warn 一次。关闭（`shutdown`）时 `domain.close()`。
- 多实例/重复 open：同一宿主只应有一个 hub；`open` 抛 `already-open` 时同样按内存降级并 warn，
  不阻塞插件启动。

### 3.2 就绪判定（两票制）

`ready` = **产物 probe 为真** 且 **ledger 记录匹配当前的 `revision` 与 `pins`**（比较前对 pins
做规范化：key 排序、字符串比较）。

```
inspect(provider, root):
  lifecycle = toolLifecycleOf(provider)                     // hasProject 才进来
  probe = normalizeProbeResult(lifecycle.probe({ root, provider }))   // 同步只读
  record = ledger.get(providerId, root)
  fresh = record?.state === 'ready'
          && record.definitionRevision === lifecycle.revision
          && samePins(record.pins, lifecycle.pins)
  task = runner 记录（bootstrap.roots(providerId) 里同 root 的活条目）

  有活任务：               显示任务状态（checking/asking/running/failed/needs-install/skipped/cancelled）
  ready 任务在刷新（mode=refresh）：显示 ready + refreshing: true
  无活任务：
      probe.ok && fresh  → ready（可带 ledger 的 warning/message）
      否则               → pending（原因：产物缺失 / 未记录 / 版本或配方变更）
```

- 版本戳纪律：改配方步骤或固定版本时 bump `lifecycle.project.revision`；`pins` 必须含该 Provider
  的 `provider.json.upstreamVersion`（加一个单测遍历四个内置工具，防止升级版本忘了同步 pins ——
  CodeGraph 1.6.7、Serena 2.1.0、Sidegraph 0.41.0、graphifyy 0.9.90）。
- 谁写 ledger：**service 在任务终止时写**。附着在每个 `gate.settled.then(...)`：
  - 终态 `ready` → 写 ready（revision、pins、readyAt=finishedAt、checkedAt=now，清 lastError/command）。
  - `failed` / `needs-install` / `skipped` → 写 pending + lastError/message/command（记录 last outcome，
    UI 重启后仍能显示「上次失败」；probe 仍决定是否可立即 ready）。
  - `cancelled` → 不动原有记录（刷新被取消保留 ready；首次初始化取消则保持 pending）。
  - 写失败只 warn，不影响内存状态与后续流程。
  - 同一任务的多个等待者只写一次（用 WeakMap 按 `gate.settled` 去重）。
- 重启：新进程 `hydrate` 读 ledger；`ensure/status/init` 按 `inspect` 判定。`init` 遇到 ready 直接
  返回 reused（不跑配方）；`status` 直接 ready；运行时 `host.ensureBootstrap` 走 §3.3 的 synthetic gate。

### 3.3 与运行时/入口的接线（关键重构）

**让 `ensureBootstrap` 经由 service**，这样所有路径共享 readiness 与 ledger：

```
host.ensureBootstrap(provider, root, agent)        // 现在直接调 bootstrap.ensure
  → service.ensure(provider, root, agent)：
       1. 有活任务 → 返回 runner 的 gate（join）
       2. inspect 得到 ready 且不是强制刷新 → 返回 synthetic gate
            { providerId, root, gated: lifecycle.gated, state: 'ready', settled: Promise.resolve('ready') }
       3. 否则 → gate = bootstrap.ensure(provider, root, agent)；observe(gate) 写 ledger；返回 gate
```

- 策略的 `gate.settled.then(...)` 与 `gate.state` 逻辑不用改（对象形状不变）。
- 入口统一：`/enhance` 的 `init/status/retry/cancel` 已经是 service；把 `hub.retry(id)`（设置页
  旧「重试」）也改成：对该 Provider 的已知 roots（`ledger` 里该 provider 的记录 ∪ 当前 runner 根）
  逐个调 `service.retry({ root, providerIds: [id] })`（有可用 agent 时作为提问 agent），然后再走原来
  的 `strategy.retry(provider)` 重连实例。旧 API 不破坏。
- `service.ensure` 也负责把 `gate` 的最终状态写 ledger（无论谁启动的任务，只要经 service）。
- 这样 runner 本身保持「无状态任务机」：不引用 ledger / probe；旧测试（如刷新失败即 failed 的
  runner 单测）不需要改写。**对外的 `ready + warning` 由 inspect 层给**（见 3.4）。

### 3.4 刷新语义

- 刷新仍由 runner 的 `ensure`（到期）或 service 的 `ensure(..., { refresh: true })` 启动；记录为
  `mode: 'refresh'`。
- **刷新中**：`inspect` 看到 `mode === 'refresh'` 且有 previous ready（ledger 或上一次 ready）→
  对外 `state: 'ready', refreshing: true`；`state.setups` 里 `step` 仍显示当前步骤。
- **刷新失败**：runner 记录可能变成 `failed`，但 `inspect` 以 ledger 的 ready 记录 + 当前 probe
  为准：probe 仍为真 → 对外 `ready` + `warning`（消息来自任务），ledger 只更新 `checkedAt`/warning，
  不改 ready 为 pending；probe 为假 → `pending`（写 pending + lastError）。
  UI/命令一律读 `setups`/`inspect`，不再直接读旧的 `boot.state`。
- 刷新成功 → 更新 readyAt/checkedAt，清 warning。

### 3.5 `state` 与命令侧的输出

- `service.status()` 改为基于 `inspect`（而不是只看 runner 记录）：无记录的干净项目 → `pending`；
  重启后 ledger 匹配 + probe 真 → `ready`。`/enhance status` 文本随之准确（去掉阶段 1 的
  「重启后显示未初始化」提示仅在无 ledger 时保留）。
- `service.init()`：ready 且未 refresh → reused；否则确保任务。`--refresh` 对 ready 也发
  `refresh: true`。
- `service.retry()`：同 init 不 refresh。
- ledger 的 `lastError/message/command`：`status` 对 pending 且无活任务时带「上次失败：…」
  （可选字段 `lastOutcome`），命令文本可显示。

### 3.6 测试与验收（P2b）

- **单元（ledger + service，使用内存假 storage / 假 runner 或真实 runner + 假定义）**：
  - probe 假 + ledger ready → pending；probe 真 + 无记录 → pending；probe 真 + 记录 fresh → ready。
  - revision 变 / pins 变 → pending，init 会重跑；匹配 → ready，init reused 且不执行配方。
  - 任务 ready 后 ledger 写入；重启模拟（新 service + 同一存储）→ status ready、init reused。
  - 刷新失败 + probe 真 → ready + warning、ledger ready 保留；probe 假 → pending。
  - 取消刷新 → 仍 ready；取消首次 init → pending，下次 init 重跑。
  - storage 缺失 / open 抛错 → 内存降级、warn、行为不崩。
  - `pins` 与 manifest `upstreamVersion` 一致性（四个内置工具）。
- **真实沙盒**：
  - `enhance` 里 `/enhance init` 成功 → 重启沙盒 → `/enhance status` 仍显示三项 ready（不重跑）；
    `/enhance init` 立刻「已就绪（本次跳过）」。
  - 删除 `.sidegraph/`（或改一个产物）→ status 显示 pending；init 只重跑 Sidegraph。
  - 改 `pins`/revision（本地实验）→ pending → init 重跑。
  - 可选：用无法写/坏的 storage 模拟降级，确认状态如实显示且不崩。

## 4. P2c · 并发车道与取消细化

- HostToolManager 的 `tool` 车道已经串行化安装与提问（P2a）。
- `service.init/retry` 用一个小 worker 池并发启动目标：并发度默认 **2**（常量；以后需要再配置化）。
  每个 worker：`gate = ensure/inspect` → 等 `gate.settled`；一个任务在等工具/等授权时仍占一个池
  位置（实现最简单且充分：工具车道本身会把它们排队）。`refresh` 可与 init 并发（同一个池）。
- 同一 `(provider, root)` 仍是 runner 单飞键：池里重复出现也只会 join 同一个任务。
- `/enhance cancel`、设置页取消、关开关、插件卸载都是 abort 对应任务的 controller；工具安装由
  manager 的 waiter refcount 决定是否真的中止（P2a）。取消刷新 → 保留 ready（P2b）。
- 不引入后台定时器、不引入磁盘 watcher；刷新仍只有「到期激活」与显式 `--refresh`。
- 测试：用假定义 + 可控 promise 断言「两个目标同时开始、第三个等到有槽位」；工具问题只问一次；
  取消一个目标不影响另一个；init 与激活 join 同一任务。

## 5. P3a · `state` 与 HTTP

### 5.1 `state` 增量（向后兼容）

```jsonc
{
  "providers": [{
    "id": "sidegraph", "enabled": true,
    "phase": "waiting",               // 运行时，原样
    "bootstrap": { "state": "..." },  // 保留一个版本（旧 client 用）；标记为 deprecated
    "setup": { "state": "pending", "step": "…", "message": "…", "command": "…", "updatedAt": 0 }
  }],
  "setups": [{
    "providerId": "sidegraph", "name": "Sidegraph", "root": "E:\\Work\\my-app",
    "state": "failed", "step": "…", "message": "…", "command": "…",
    "log": "…", "updatedAt": 0, "refreshing": false, "warning": null
  }],
  "tools": [{ "key": "uv", "state": "installing", "message": null, "command": "…", "updatedAt": 0 }],
  "storage": "domain"                 // 或 "memory"
}
```

- `setups`：只列**已开启** Provider 的 (provider, root)；来源 = ledger 记录 ∪ 活跃任务 ∪ 本次进程
  里出现过的 root；状态按 §3.2 的 inspect 规则合并（有活任务时用任务状态；刷新中 ready +
  refreshing；失败/待装带 command 与 log）。
- `providers[].setup`：该 Provider 的跨 root 聚合（优先级：asking / failed / needs-install /
  checking / running / pending / skipped / ready；带 `projects: { ready, total }`）。无 project 阶段的
  （Context Mode）为 `null`，UI 显示「无需项目初始化」。
- `tools`：HostToolManager 的活跃/失败工具任务（可选 `log`，小上限）。
- `bootstrap` 继续由现有 runner `view()` 提供，不做新开发；等 P3b 的新 client 上线后，下个版本删除。

### 5.2 HTTP

沿用 [http.js](../packages/sdk/src/http.js) 的现有约定（`auth: 'required'`、POST 同源 + JSON）。

| 路由 | 请求体 | 行为 |
|---|---|---|
| `POST /init` | `{ root, providerIds?: string[], refresh?: boolean }` | **启动即返回**：调 `hub.initProject({ root, providerIds, refresh, wait: false })`（service 起/加入任务后立刻返回 state，不等终态）；响应 `{ ok: true, value: state }`。UI 轮询看进度 |
| `POST /cancel` | `{ root, providerIds?: string[] }` | `hub.cancelProjectInit({ root, providerIds })` → 返回新 state |
| 既有 `/retry` | `{ id }` | 保留：Provider 级的重试连接，内部可走新的 service；不破坏 |
| `GET /state` | — | 带 5.1 的 `setups/tools/storage/providers[].setup` |

- 校验：`root` 必须是非空字符串且 canonicalize 后是**存在的目录**（否则 400 `ROOT_NOT_FOUND`）；
  `providerIds` 与 `/enhance` 同样的错误码（未知 / 未开启 / 不可初始化）；`refresh` 只对 init 有意义。
- 没有在线 agent 时缺工具：manager 的 acquire 没有 agent → `needs-install`（命令 + 提示），不挂起。
- `wait: false` 的实现：service 拆出 `start()`（发出/加入 ensure 并返回 gates 的即时快照 + settle
  promises）与 `init()`（`start()` + `Promise.allSettled` + ledger 观察）。`/enhance` 用 `init`
  （等终态），HTTP 用 `start`，共享同一实现。

## 6. P3b · 设置页：项目区 + Provider 卡片拆分

### 6.1 信息架构

把「初始化（每个项目）」与「运行 MCP（每个 Provider）」分开：

```
上下文增强
  [问题定义告警 / 页面横幅]

  项目初始化                                       storage: domain（或 warning）
  ┌───────────────────────────────────────────────────────────────────────┐
  │ E:\Work\my-app                        3 个已开启功能 · 2 个已就绪      │
  │   CodeGraph   已就绪  ....................................   [刷新]    │
  │   Serena      待安装 — 需要先安装 uv                                  │
  │               `uv tool install ...`                      [重试]        │
  │   Sidegraph   初始化中 · 正在构建代码图谱（graphify update）…  [取消]   │
  │                                          [初始化全部] [刷新全部]       │
  └───────────────────────────────────────────────────────────────────────┘
  （多个 root → 多个这样的块；已知 root 来自 state.setups；没有 root 时给出
    「在会话里运行 /enhance init 或对某项目发一条消息后出现在这里」）

  Provider 卡片（现有结构，内容精简为运行状态 + 初始化摘要）
  ┌───────────────────────────────────────────────────────────────────────┐
  │ CodeGraph  [标签…]                                            [开关]   │
  │ 描述 / 需求                                                            │
  │ MCP 状态行（现有 statusOf）                                             │
  │ 初始化：已就绪（1 个项目）                                            │
  └───────────────────────────────────────────────────────────────────────┘
```

- 每个 root 的动作：
  - `初始化全部` → `POST /init { root }`（跳过已就绪，重试未就绪）；`刷新全部` →
    `POST /init { root, refresh: true }`；只要有活任务 → 显示 `取消全部` →
    `POST /cancel { root }`。
  - 每行的动作：未就绪（pending / failed / needs-install / skipped）→「重试」（`POST /init
    { root, providerIds: [id] }`）；ready →「刷新」；运行中 / 排队 →「取消」（`POST /cancel
    { root, providerIds: [id] }`）。
  - Provider 卡片不再放逐项初始化/重试按钮（避免两处入口）；保留「重试连接」用于 MCP 失败。
- 状态 -> 文案（新增 i18n key，EN/ZH）：`setup.pending`（未初始化）、`setup.checking`、`setup.asking`
  （等待会话授权）、`setup.running`（正在初始化：{step}）、`setup.ready`、`setup.refreshing`
  （正在刷新…，仍显示已就绪）、`setup.readyWarning`、`setup.failed`、`setup.needsInstall`、
  `setup.skipped`、`setup.cancelled`、`setup.disabled`、`project.title`、`project.initAll`、
  `project.refreshAll`、`project.cancelAll`、`project.retry`、`project.refresh`、`project.cancel`、
  `project.empty`、`setup.noProjectStage`、`storage.memoryWarning`、`init.log` 等。
- 展开/详情：`failed` / `needs-install` / `skipped` / ready+warning 显示 message、`command` 代码块、
  `<details>` 日志；`ready` 的 `warning` 跟状态行一起显示。
- 轮询条件（替换现在只看 `provider.bootstrap` 的判断）：`state.setups.some(s =>
  ['checking','asking','running'].includes(s.state) || s.refreshing)`，或现有运行时活动条件
  （starting / reconnecting / waiting），1.5s；POST 后立即刷新一次。
- 新的请求/动作状态：按 root/action key 记录 busy（不再单一 `busyId`），失败进页面横幅。开关
  禁用逻辑保留（切换时以 `state` 返回为准）。
- 兼容：旧 `bootstrap` 字段仍由 Host 返回，但新 client 不再读它；`providers[].setup` 以 `setups`
  聚合为准，避免两套文案。

### 6.2 双语

- 设置页：新文案同时加 EN / ZH（现有 `EN`/`ZH` 字典）。
- Host 侧没有可用的 locale 服务（inspected `Service` 目录只有 Client 侧 locale），所以：
  - 授权问题（[questions.js](../packages/sdk/src/bootstrap/questions.js)）的 header/question/description
    改为**中英并列**（如 `让 Agent 安装 / Let the Agent install`）；`label` 仍是 `INSTALL_CHOICES`
    的稳定值（测试同步更新）。
  - `/enhance` 命令结果是给会话 UI 的人看的文本，同样采用中英并列的短标签（`已就绪 / Ready`、
    `失败 / Failed`…），标题与说明保持中文为主 + 英文状态词，避免依赖宿主语言。
  - HostToolManager 的卡片文案同样双语（由 `question(ctx)` 返回中英文本）。

## 7. P3c（可选）· Agent 工具

- 根 `index.js` 用 `defineTool`（`@deepseek-ai/dsh-tools`，宿主提供；根包加 peer）注册一个
  `context_enhance_project` 工具：`{ action: 'status' | 'init' | 'retry' | 'cancel', providerIds?,
  refresh? }`，通过 `exec.agent` 解析会话 cwd，调用同一组 `hub.*ProjectInit` 方法。
- `init/retry/cancel` 用 `wait: false`（启动即返回，避免工具调用被分钟级安装/索引阻塞）；`status`
  返回当前状态。工具结果只给精简摘要（provider、state、step、command），不灌日志；日志指向设置页。
- 测试：假 executor 调 tool handler 验证走同一 service、agent 解析 cwd、没有 agent 时拒绝。
- 若 `@deepseek-ai/dsh-tools` 在打包后不可解析/`defineTool` 依赖过重，P3c 可以不做——命令 + 设置页
  已经覆盖入口；文档如实记录。

## 8. 改动清单（预计）

| 文件 | 阶段 | 改动 |
|---|---|---|
| `packages/sdk/src/lifecycle/contract.js` | P2a | 新增 `defineHostTool`（或新 machine/contract.js） |
| `packages/sdk/src/lifecycle/machine/{uv,codegraph-cli,graphify,requirements,index}.js` | P2a | 主机工具定义与注册表 |
| `packages/sdk/src/lifecycle/machine/manager.js` | P2a | `createHostToolManager` |
| `packages/sdk/src/lifecycle/tools/{codegraph,serena,sidegraph}.js`、`shared.js` | P2a | 改用 `ctx.requireTool`，删本地 ensure* |
| `packages/sdk/src/bootstrap/runner.js` | P2a | context 增加 `requireTool`、动态 PATH overlay；去掉 `sharedDirs` |
| `packages/sdk/src/lifecycle/ledger.js` | P2b | `SetupLedger`（storageDomain / 内存） |
| `packages/sdk/src/lifecycle/service.js` | P2b/P2c | inspect + synthetic gate、ledger 写入、init 并发池、wait:false 的 start、已知 roots |
| `packages/sdk/src/hub.js` | P2b/P3a | `ensureBootstrap` 经 service；`state.setups/tools/setup/storage`；`retry(id)` 走 service；shutdown 关 ledger/tools |
| `packages/sdk/src/http.js` | P3a | `POST /init`、`/cancel`；state 新字段 |
| `packages/sdk/src/commands.js`、`questions.js` | P3b | 双语文本；状态文案用 setups/lastOutcome |
| `client.js` | P3b | 项目区、Provider 卡片精简、新 i18n key、动作与轮询 |
| `index.js` | P2a/P2b | 根包 peer 加 `@deepseek-ai/dsh-storage-domain`、`zod`；建 `context_enhance_state` domain（zod schema）传给 hub |
| `packages/sdk/index.js`、`package.json` | 各阶段 | 导出新 API、子路径、peerDependencies |
| `packages/sdk/test/*` | 各阶段 | 见各节测试 + 更新旧断言 |
| `docs/LIFECYCLE.md`、`docs/AUTO_INIT.md`、`README.md` | 各阶段 | 实现状态、验证记录、边界 |

## 9. 验收清单（阶段 2+ 完成态）

1. 全新环境（缺 uv、缺 graphify）里 `/enhance init`（或在设置页点项目的「初始化全部」）：uv 只问一次、
   graphify 只问一次、装一次；Serena 与 Sidegraph 都 ready。
2. 再次 `init`：立即「全部已就绪」；不创建任务、不 spawn、不再问。
3. 重启 DSH / 插件：`/enhance status` 仍 ready；`init` 直接 reused；不需要重新跑索引。
4. 删掉 `.sidegraph/`：status 显示 pending；`init` 只修 Sidegraph；其他保持 reused。
5. 某步失败：该项 failed + command + log，其他项仍 ready；`/enhance retry <id>` 恢复。
6. `--refresh`（或设置页刷新）期间正在服务的 MCP 不中断；刷新失败但 probe 真 → 仍 ready + warning；
   probe 假 → pending。
7. 取消一次正在进行的任务：cancelled、产物保留；刷新被取消 → 仍 ready；再次 init 能重跑。
8. init 与会话首次激活同时发生：同一个任务（不重复提问/安装/索引）。
9. 设置页项目区：按 root 显示状态与动作；开关/重试/取消与 `/enhance` 结果一致；英文界面过一遍。
10. 无在线 agent 时从设置页初始化缺工具：得到 needs-install + 命令 + 提示，不挂起不崩溃。
11. `storageDomain` 缺失时可正常工作（内存降级，warn 一次，状态如实显示）。
12. `pnpm run check` 与真实沙盒验收均记录到 README（按项目惯例）。

## 10. 明确不做（这一轮）

- 不新增后台定时器 / 文件 watcher / 扫描盘自动发现项目；不自动重试失败任务（仅显式 init/retry）。
- 不自动安装 Node / git；`managed: false` 的缺失只报告。
- 不持久化日志、不写会话事件、不删项目产物、不卸载全局工具。
- 不做 CLI 工具版本升级检测（存在即通过；版本升级留到 P4 与 `pins` 策略一起）。
- 不把设置页改成 iframe/独立页；仍在现有 React 设置页里改。
- 远端执行主机、Serena 语言服务器安装等既有边界不变。

## 11. 风险 / 未决

- **S1 已实测（2026-12-24）**：缺 uv 时 `/enhance init` 的原生授权卡出现、选「让 Agent 安装」并
  提交后安装并自动继续；相同风险降级（无提问服务 → `needs-install`）仍保留。
- **S2 未验证**：若 storageDomain 的 schema/打包解析有坑，P2b 先以内存 ledger 落地，跨重启
  能力延期并在 UI 上明确提示（`storage: memory`）。
- **`gate.settled` 观察写 ledger** 需要保证所有任务入口都过 service（§3.3）；在代码评审时用
  grep 确认没有绕过 service 的 `bootstrap.ensure` 调用（测试里的假 runner 除外）。
- **设置页并发动作**：多个 root 同时操作时，busy 状态按 key 管理，防止旧请求覆盖新 state（现有
  `requestSeq` 模式扩展到每个动作后统一 refresh）。
- **文档中的旧口径**：`LIFECYCLE.md` 旧稿里 zod / `state.setups` 等表述已或将在实现时同步更正；
  实现完成后不要保留与代码不符的描述。

## 12. 实现状态（2026-12-24 更新）

已实现并验证：

- **P2a**：`defineHostTool` + `lifecycle/machine/`（manager、uv、codegraph-cli、graphify、git/node/npx、
  注册表）。runner 通过 `ctx.requireTool` 接入；一个主机工具任务一条车道串行，按 key 单飞、waiter
  引用计数取消、提问转交下一个 waiter、成功安装的 bin 进入共享 overlay（`tools.pathDirs()`），
  runner 每次 `which/exec` 动态读取。三个内置配方改为 `ctx.requireTool`，`machine.requires` 生效。
  单测见 `test/host-tools.test.mjs`；`bootstrap.test.mjs` 新增「Serena+Sidegraph 同缺 uv 只问/装一次」。
- **P2b**：`lifecycle/ledger.js`（storageDomain + 内存降级、attachStorage 时序）；`service.js` 的
  `inspectTarget`（probe + ledger revision/pins；live task 覆盖；task ready 但产物丢失 → pending）、
  `observe/persistOutcome`（服务级写入 ledger，刷新失败保留 ready+warning）、`ensure` synthetic
  ready gate、`retry(id)` 仍兼容并改走 service。没有改 runner 的旧语义与旧测试。
- **P2c**：`service.init` 的 worker 池（`initConcurrency` 默认 2）；`cancel` 与工具 waiter 联动；
  取消刷新保持 ready。
- **P3a**：`state.setups`（每 root 一条，含 `state/step/message/command/log/warning/refreshing`）、
  `state.providers[].setup`（聚合 + projects 计数）、`state.tools`、`state.storage`；
  `POST /api/context-enhance/init`（启动即返回，`wait:false`；root 必须存在且为目录，providerIds
  校验）、`POST /api/context-enhance/cancel`。
- **P3b（设置页部分）**：`client.js` 新增「项目初始化」区（按 root 分组：统计、初始化全部 /
  全部刷新 / 取消进行中、单项 初始化/重试/刷新/取消、失败命令与日志 details）、Provider 卡片
  「初始化摘要」与「无需项目初始化」、storage memory 提示、新的轮询条件；EN/ZH 字典均已补齐。
- **真实验收**：见 README「生命周期阶段 2–3」。关键：sandbox 重启后 `state.storage === 'domain'`
  且 `state.setups` 3 项 ready；`/enhance init` 三项「本次跳过」不重跑；设置页（重载 client 后）
  出现项目区；`/init`、`/cancel` HTTP 返回 200。

尚未实现 / 仍待验证：

- ~~**S1**~~：已实测（见 §1 S1）：缺工具时 `/enhance init` 弹出原生授权卡，选「让 Agent 安装」并
  提交后安装并自动继续；两个 Provider 共用一张 uv 卡。
- **P3b 双语部分**：`questions.js` 的问题卡片文案与 `/enhance` 结果文本尚未中英并列（设置页 UI
  已双语）；相关测试仍按现有中文文案断言。
- **P3c**：Agent 工具 `context_enhance_project` 未注册。
- **`pnpm pack` 冒烟（2026-12-24）**：SDK 与根包 tgz 均生成；SDK tgz 含
  `src/lifecycle/machine/*`、`src/lifecycle/ledger.js`，解开后 `import` 成功导出
  `createHostToolManager / defineHostTool / createLifecycleService / toolLifecycleOf`（均为 function）。
  根包 tgz 的宿主 peer 解析未在解包目录重验（沙盒仍是 `link:` 加载）。
- 更新 `docs/LIFECYCLE-NEXT.md` 早先的估计性描述（例如 `state.setups[].log` 仅在内存任务存在
  时有值；`state.tools` 包含全部尝试过的工具状态）。
