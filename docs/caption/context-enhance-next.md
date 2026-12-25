# Caption: Context Enhance 下一批（连接恢复 + 文档 Provider + 懒加载）

- Task: 按上一轮已批准的方向，在当前仓库 `dsh-context-enhance` 落地下一批能力：失败 MCP 连接自动重试、DeepWiki / Context7 文档类 Provider、Sidegraph 按需工具加载、skill-only Provider 支持、guard Provider；不越界实现 forge 的压缩/记忆能力。
- Criteria: 1) 失败连接有有界自动重试，等待凭据/授权不自动重试，禁用或关闭后不再重试，并有测试；2) DeepWiki 与 Context7 作为 `augment` / `global` Provider 可被 catalog 加载，各自带使用 skill，check 与 tests 通过；3) Sidegraph 的 `toolLoading` 改为 `on-demand`，技能与文档说明先加载工具；4) 允许无 MCP 的纯 skills Provider，且加入一个 `context-engineering` skill Pack；5) guard 类别至少有一个 Provider 或明确记录上游不可验证而延后；6) 全程不新增记忆/历史压缩逻辑，边界符合 AGENTS.md，最终 `pnpm run check` 与 `pnpm test` 全绿。
- Gate: `pnpm run check && pnpm test`（根目录）；涉及真实宿主行为项另记录真机/探测证据；无法真机验证的项在 ledger 标 unverified。
- Flow: changing code
- Approved: 2026-12-25 用户回复“可以，开始吧”，批准上一轮列出的 1–6 项（连接自动重连、DeepWiki、Context7 + hosted 凭据、Sidegraph on-demand、skill-only + context-engineering、guard provider）。

## Plan

- [x] 1. 失败 MCP 连接自动退避重试：仅在 `phase=failed` 且可重试（非 waiting-credentials / waiting-authorization）时调度，有限次数，禁用/关闭清理，并补测试 | check: `pnpm test`（含新测试） + `pnpm run check` — entry 1
- [x] 2. 新增 DeepWiki Provider（`providers/deepwiki`：global streamable-http、augment、无凭据 + skill），catalog/check 覆盖 | check: `pnpm run check && pnpm test` — entry 3
- [x] 3. 新增 Context7 Provider（`providers/context7`：global streamable-http、augment、API key 可选/headers 凭据说明 + skill） | deps: 2 | check: `pnpm run check && pnpm test` — entry 4
- [x] 4. Sidegraph 启用 `toolLoading: "on-demand"`，14 个技能/文档说明先 `load_tools`，记录真实宿主验证结果 | check: `pnpm run check && pnpm test` + 宿主探测 — entry 2
- [x] 5. 支持 skill-only Provider（无 MCP 声明）并加入 `context-engineering` skill pack，catalog/check 通过 | deps: 1 | check: `pnpm run check && pnpm test` — entry 6
- [x] 6. guard Provider：按上游可验证性在 Semgrep / ast-grep 中二选一实现，或记录上游不可验证并延后 | check: `pnpm run check && pnpm test` + 上游探测 — entry 5

## Dispatch

| child | 项 | 写范围 | gate |
|---|---|---|---|
| sidegraph-ondemand | 4 | `providers/sidegraph/provider.json`（可含 Sidegraph 说明；不碰 SDK/tests） | `node scripts/check.mjs` + `node --test packages/sdk/test/catalog.test.mjs` |
| guard-probe | 6（分析） | 只读，不写文件 | 输出带证据的上游探测结论 |

本波选择：只派发 4（写）和 6（只读分析）；1 由本 agent 直接做，2/3/5 共享 SDK/catalog 测试文件，留到后续串行。

## 1. 失败 MCP 连接自动退避重试

- Saw: `summaryStatus` 把 `failed`、`waiting-credentials`、`waiting-authorization` 都映成 `phase: failed`，无法区分是否可自动重试；Hub 只有手动 `retry(id)`，`mcpManager.watch` 只触发 `reconcile`，没有自动恢复路径；基线 `pnpm test` 129 项、`pnpm run check` 通过。
- Decided: 在 `summarize_status` 增加 `retryable`（只有真 `failed` 为 true；凭据/授权/closed 为 false）；global/project/session 的 view 仅在“失败 + 可重试 + 有活跃使用者 + 非 external”时暴露 `retryable`；Hub 按 `DEFAULT_AUTO_RETRY_DELAYS_MS = [2000, 5000, 15000]` 做有界退避重试（`createHub` 可用 `autoRetryDelaysMs` 注入测试延迟），成功/空闲/禁用/手动重试时重置，关闭时清空定时器；不重试 waiting-credentials / waiting-authorization。
- Did: 修改 `packages/sdk/src/scopes/shared.js`、`global.js`、`project.js`、`session.js`、`packages/sdk/src/hub.js`；在 `packages/sdk/test/hub.test.mjs` 增加 4 项测试（自动恢复、凭据不重试、禁用取消、次数上限与手动重置）；测试 harness 增加 `autoRetryDelaysMs` 与 register 计数。
- Evidence: `node --test packages/sdk/test/hub.test.mjs` → 31 tests / 31 pass / 0 fail；`pnpm test` → 133 pass / 0 fail；`pnpm run check` → exit 0，`OK: 4 providers, 17 skills`。
- Outcome: done（真实 DSH 宿主中的 failed 自动恢复仅由 fake mcpManager 单测覆盖，尚未真机触发；记入未验证项）。

## 2. Sidegraph 工具按需加载

- Saw: `providers/sidegraph/provider.json` 仍是 `toolLoading: "eager"`；所有 14 个技能共享的 `skillNote` 只写工具命名映射，不知道需要先加载工具。DSH `dsh-mcp-client` 的 `config.ts` 支持 `toolLoading: 'on-demand'`，`tool-loading.ts` 会注册 `mcp__<server>__load_tools` 并把可加载工具目录放进系统提示（从本机 `app.asar` 提取源码核对）。
- Decided: 仅改 Sidegraph 的 `toolLoading` 为 `on-demand`，并在共享 `skillNote` 里说明先 `mcp__{{server}}__load_tools`（`tools` 数组为原始工具名）；不逐个改 14 个 SKILL.md；README 的 Sidegraph 行同步说明按需加载。这样所有 Sidegraph 技能自动获得同一段运行说明。
- Did: 修改 `providers/sidegraph/provider.json`（`toolLoading` + `skillNote`）与 `README.md`（Sidegraph 行）；未改 SDK、测试或其他 provider。
- Evidence: `node scripts/check.mjs` → exit 0（4 providers, 17 skills）；`node --test packages/sdk/test/catalog.test.mjs` → 3/3 pass；`pnpm test` → 133/133 pass（与 entry 1 合并后）；`pnpm run check` → exit 0。
- Outcome: done（真实 DSH 会话中的 on-demand 工具加载未实跑，仅核对宿主源码与静态/单测门禁；记入未验证项）。

## 3. 新增 DeepWiki Provider

- Saw: 上一轮调研给出 `https://mcp.deepwiki.com/mcp`；为确认工具名/参数，直接向该端点发 `initialize` 与 `tools/list`：`serverInfo.name=DeepWiki`、`version=4.0.2`，工具为 `read_wiki_structure` / `read_wiki_contents` / `ask_wiki_question`；`repoName` 为 `owner/repo`，`ask_wiki_question` 还需 `question`；streamable HTTP 无需认证，公开仓库可用。本仓 catalog 测试与 `contracts.test` 硬编码了 provider 列表，需要同步。
- Decided: 新增 `providers/deepwiki/provider.json`（`scope: global`、`category: augment`、`mcp.transport: streamable-http`、`url`、`toolLoading: eager`，无凭据）与 `providers/deepwiki/skills/usage/SKILL.md`（`deepwiki-usage`）；技能强调先 `read_wiki_structure`、`repoName` 用 `owner/repo`、DeepWiki 为 AI 生成文档需对照源码验证，本地/私有仓库不用它。同步 README 与两处 provider 列表断言。
- Did: 新增 `providers/deepwiki/**`；更新 `packages/sdk/test/catalog.test.mjs`、`packages/sdk/test/contracts.test.mjs`、`README.md`。
- Evidence: `node tmp/probe-deepwiki-mcp.mjs` 返回上述工具与 schema（宿主 `initialize`/`tools/list` 成功）；`pnpm run check` → exit 0，`OK: 5 providers, 18 skills`；`pnpm test` → 133 pass / 0 fail。
- Outcome: done（真实 DSH 会话中的 DeepWiki 工具调用未跑；已直接验证远程 MCP 的 initialize/tools/list）。

## 4. 新增 Context7 Provider 与 hosted 凭据/占位符支持

- Saw: Context7 文档给出 `https://mcp.context7.com/mcp`（OAuth 可选 `/mcp/oauth`），工具 `resolve-library-id` / `query-docs`；直接向 `/mcp` 发 `initialize`/`tools/list` 返回 200、`serverInfo.version=4.9.20`，无凭据也能列出工具与 schema（`resolve-library-id`: `libraryName`+`query`；`query-docs`: `libraryId`+`query`，可选 `version`/`language`）。现有 `{{tool:...}}` 只匹配 `[A-Za-z0-9_]+`，不能处理带连字符的 Context7 工具名；`MCP_ENTRY_KEYS` 未透传 DSH mcp-client 的 `expandTemplates`，hosted 的 `${credential:REF}` headers 无法从 Provider manifest 生效。
- Decided: 新增 keyless 的 `providers/context7`（`global`、`augment`、`streamable-http`、`eager`、无 headers）与 `context7-usage` 技能；扩展占位符语法为 `[A-Za-z0-9_.-]+`；把 `expandTemplates` 加入 `MCP_ENTRY_KEYS`，并在 `docs/PROVIDERS.md` 说明 `${credential:REF}` 的凭据方式（凭据不进 `provider.json`，可选 key 不强制）。Context7 保持匿名可用，不把可选 key 变成必需条件。
- Did: 新增 `providers/context7/provider.json`、`providers/context7/skills/usage/SKILL.md`；改 `packages/sdk/src/skills.js`、`packages/sdk/src/scopes/shared.js`；更新 `README.md`、`docs/PROVIDERS.md`；更新 `catalog.test.mjs` / `contracts.test.mjs` 并新增连字符占位符与 `expandTemplates` 透传测试。
- Evidence: `node tmp/probe-context7-mcp.mjs` → init 200，工具 schema 与上述一致；`pnpm run check` → exit 0，`OK: 6 providers, 19 skills`；`pnpm test` → 134 pass / 0 fail。
- Outcome: done（Context7 仅直接验证 initialize/tools/list；未在真实 DSH 会话中调用 `query-docs`，也未配置 API key/OAuth；真实调用记入未验证项）。

## 5. Semgrep guard Provider

- Saw: `guard` 类别与样式已存在但无内置 Provider。只读探测确认本机有 `uv/uvx`，没有 `semgrep`/`ast-grep`/Python；PyPI `semgrep==1.190.0` 含 `mcp` 依赖并发布 win_amd64 wheel，官方 `semgrep mcp` 默认 stdio、本地扫描无需账号；`semgrep/mcp` 旧仓已 archived，`semgrep-mcp` 已 deprecated。`ast-grep/ast-grep-mcp` 仍是实验性独立仓、无 PyPI/npm 官方包、需另装 ast-grep CLI，暂不选。Semgrep 源码要求 workspace 为项目目录（否则拒绝扫描 home），因此用 `project` scope + `projectRoot: git`；9 个工具中本地扫描/规则/语言/AST 工具可用，平台工具需 token/daemon。
- Decided: 选 Semgrep 作为第一个 guard Provider：`providers/semgrep/provider.json`（`category: guard`、`risks: ["host-exec"]`、`scope: project`、`projectRoot: git`、`toolLoading: on-demand`、`uvx --from semgrep==1.190.0 --python 3.13 semgrep mcp`）；新增 `builtin/tools/semgrep.js` machine-only lifecycle（只要求 `uv`，不建项目产物、不加 bootstrap 阶段），在 `builtin/tools/index.js` 注册；新增 `semgrep-scan` 技能，说明先 `load_tools`、限制扫描在项目内、平台工具需 token、不要自动修代码。
- Did: 新增 `providers/semgrep/**`、`builtin/tools/semgrep.js`；改 `builtin/tools/index.js`；更新 `README.md`、`AGENTS.md`、`catalog.test.mjs`、`contracts.test.mjs`、`host-tools.test.mjs`、`lifecycle.test.mjs`。
- Evidence: `pnpm run check` → exit 0，`OK: 7 providers, 20 skills`；`pnpm test` → 134 pass / 0 fail（含 conformance 遍历全部 Provider、machine 前置检查与 catalog 断言）。上游探测记录：`semgrep==1.190.0` 的 `mcp` 依赖、`semgrep mcp` 子命令与 Windows wheel；未安装/未运行 semgrep 本身。
- Outcome: done（Semgrep 的 `uvx` 首次下载、真实 stdio 握手、工具列表与扫描调用未实跑；记入未验证项）。

## 6. skill-only Provider 与 Context Engineering

- Saw: catalog 要求每个 Provider 必须有 `mcp`，没有“只有 skills”的加载路径；`provider-pack` 的 scope 只有 global/project/session，`managed` 包强制要求 MCP；`conformance` 同样强制 managed 有 MCP；`AGENTS` 仍写着纯 skill 需先给 SDK 加支持。现有 global 卡片的文案与 `MCP connected` 语义也不适合无进程 Provider。
- Decided: 新增独立 `scope: "skills"` 策略（`packages/sdk/src/scopes/skills.js`）：只注册/注销 skills，不启动进程、不占 serverName、不建 idle timer；卡片 badge/ready 文案为「技能 / 技能可用」。`catalog` 允许 `scope: "skills"` 时省略 `mcp`，但禁止声明 MCP 与缺失 skills；`provider-pack` / `conformance` 增加 skills-only 形态（`kind: "managed"`、scope `skills`、必须有 skills、禁止 MCP）；新增 `providers/context-engineering`（provider.json + 原创 `context-engineering` 工作流 skill，不复制外部仓库正文）。
- Did: 新增 `packages/sdk/src/scopes/skills.js`、`providers/context-engineering/**`；改 `scopes/index.js`、`catalog.js`、`integration/provider-pack.js`、`testing/conformance.js`、`hub.test.mjs`、`catalog.test.mjs`、`contracts.test.mjs`、`README.md`、`docs/PROVIDERS.md`、`AGENTS.md`。
- Evidence: `pnpm run check` → exit 0，`OK: 8 providers, 21 skills`；`pnpm test` → 135 pass / 0 fail（新增 hub 测试确认启用只注册技能、无 MCP 注册，关闭后注销；conformance 现在遍历含 skills-only 的全部 Provider；catalog 断言 scope/无 mcp/技能名）。
- Outcome: done（真实 DSH 设置页中该纯技能 Provider 的卡片展示与开关未点验；单测覆盖注册/注销与无进程路径，记入未验证项）。

## Close

- Gate: `pnpm run check && pnpm test` → exit 0；`check` 输出 `OK: 8 providers, 21 skills; package files, locale, patch and metadata are consistent.`；`pnpm test` → 135 pass / 0 fail。
- Criteria:
  1. 失败连接自动重试：有界退避、跳过 waiting-credentials/waiting-authorization、禁用/关闭清理，fake-host 单测覆盖恢复、跳过、取消与轮次上限；通过。
  2. DeepWiki 与 Context7：均为 `augment` / `global` hosted Provider，带 `deepwiki-usage` / `context7-usage` 技能；catalog、contracts、conformance、README 已更新；通过。Context7 额外支持连字符工具名占位符与 `expandTemplates` 凭据模板透传。
  3. Sidegraph：`toolLoading: "on-demand"`，共享 `skillNote` 说明先 `mcp__{{server}}__load_tools`；README 同步；通过（真实会话未跑）。
  4. skill-only Provider：新增 `scope: "skills"` 策略（`packages/sdk/src/scopes/skills.js`），无 MCP/无进程，带 `context-engineering` 原创工作流 skill；catalog/pack conformance/hub 单测覆盖；通过。
  5. guard：实现 Semgrep Provider（1.190.0、uvx、project scope、on-demand、`semgrep-scan`、machine-only uv lifecycle）；ast-grep 因实验性/无官方发行而暂缓；通过。
  6. 未新增记忆/历史压缩逻辑，未越界到 context-forge；`AGENTS.md` 与两份项目边界保持一致；通过。
- Plan: 6/6 完成（entry 1–6，全部 `[x]`），无剩余 open / blocked 项；`git status` 干净。
- Dispatch: `sidegraph-ondemand` 产出 entry 2 的 manifest/skillNote 改动并由主 agent 复跑门禁；`guard-probe` 只读分析产出 entry 5 的 Semgrep 选择与上游证据。
- Dead ends: ast-grep MCP 未采纳——只读探测显示其为实验性独立仓、无 PyPI/npm 官方发行、需另装 ast-grep CLI 且无 git tag 可固定；未写入代码。
- Unverified:
  - 真实 DSH 宿主里的 failed MCP 自动恢复（单测用 fake mcpManager 覆盖；未真机触发）。
  - Sidegraph 在真实会话中的 on-demand 工具加载与 `load_tools` 调用（宿主源码确认支持，未实跑）。
  - DeepWiki/Context7 在 DSH 内的真实工具调用：已直接对远程 MCP 做 `initialize`/`tools/list` 探测；未在真实会话中调用 `ask_wiki_question`/`query-docs`，未配置 Context7 API key 或 OAuth。
  - Semgrep 的首次 `uvx` 下载、stdio 握手、工具列表与扫描调用（上游探测确认包/命令/Windows wheel；本机未安装、未启动）。
  - 纯技能 Provider 在 DSH 设置页的真实卡片/开关交互（单测覆盖注册、注销与无进程路径）。
- Commits: `1246c3b`（自动重试）、`2434ebb`（Sidegraph on-demand）、`141406d`（DeepWiki）、`4fcbe99`（Context7 + 凭据/占位符）、`200852b`（Semgrep）、`9c7f149`（skill-only + Context Engineering）；未改版本号、未打 tag、未推送。

## 7. 目标纠正：移除 Semgrep guard

- Saw: 用户纠正本仓目标是**上下文增强**，不是支持任意 MCP/skill；Guard/安全扫描、GitHub/Jira/数据库/浏览器自动化等业务工具不属于这个目标。Semgrep 虽然按当时 plan 完成，但属于 guard，不是上下文增益；GitHub MCP 从未写入代码。
- Decided: 删除 Semgrep Provider、`builtin/tools/semgrep.js` 生命周期与所有运行时/测试/README/AGENTS 引用；保留 DeepWiki、Context7、自动重连、Sidegraph on-demand 与 `context-engineering` 纯技能（都是上下文来源/形态/成本或生命周期），并在 AGENTS/README/PROVIDERS 写明“只接有上下文增益的能力；不收业务工具与 guard Provider”。
- Did: 删除 `providers/semgrep/**`、`builtin/tools/semgrep.js`；移除 `builtin/tools/index.js` 注册；清理 `catalog.test.mjs`、`contracts.test.mjs`、`host-tools.test.mjs`、`lifecycle.test.mjs`、README 的 Semgrep 断言/条目；收紧 AGENTS 与 README 的准入规则。
- Evidence: `pnpm run check` → exit 0，`OK: 7 providers, 20 skills`；`pnpm test` → 135 pass / 0 fail；`git grep -i semgrep`（排除本 ledger）无匹配。
- Outcome: done。当前内置 Provider：CodeGraph、Serena、Sidegraph、Context Mode、DeepWiki、Context7、Context Engineering；没有安装或启动过 Semgrep 进程，本次删除的是仓库内的 Provider 定义及引用。
