/**
 * Provider auto-initialization definitions.
 *
 * Turning a provider's switch on is the consent to initialize that provider
 * (index it, generate its project config, append its gitignore entry). The one
 * thing that still asks is a missing system-level tool: every such question
 * shows the exact install command and lets the person choose "let the Agent
 * install" or "I will install it myself" (or skip).
 *
 * A definition is data + one async `run(ctx)` function:
 *   - `gated`: the provider's MCP instance starts only once `run` returns ready
 *   - `refreshMs`: how long a ready project is left alone before a later
 *     activation refreshes it in the background
 *   - `run(ctx)`: returns `{ state: 'ready'|'failed'|'needs-install'|'skipped',
 *     message?, command? }`
 *
 * The runner (`runner.js`) owns state, logging, questions, consent memory and
 * cancellation; each definition only performs the fixed command sequence.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** A ready project is refreshed at most once per this interval on new activations. */
export const REFRESH_MS = 10 * 60 * 1000

/** Graphify engine version pinned with Sidegraph 0.41.0. */
export const GRAPHIFY_VERSION = '0.9.90'

const CODEGRAPH_INIT_TIMEOUT_MS = 5 * 60 * 1000
const CODEGRAPH_SYNC_TIMEOUT_MS = 3 * 60 * 1000
const SERENA_INDEX_TIMEOUT_MS = 5 * 60 * 1000
const SIDEGRAPH_INIT_TIMEOUT_MS = 5 * 60 * 1000
const GRAPHIFY_UPDATE_TIMEOUT_MS = 10 * 60 * 1000
const TOOL_INSTALL_TIMEOUT_MS = 10 * 60 * 1000
const PROBE_TIMEOUT_MS = 30 * 1000

const UV_INSTALL_PS = 'irm https://astral.sh/uv/install.ps1 | iex'
const UV_INSTALL_SH = 'curl -LsSf https://astral.sh/uv/install.sh | sh'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function abortError() {
  const error = new Error('provider initialization was cancelled')
  error.name = 'AbortError'
  error.code = 'BOOTSTRAP_ABORTED'
  return error
}

/** Stop a step when the task was cancelled (provider switched off / shutdown). */
function throwIfAborted(ctx, result) {
  if (ctx.signal?.aborted === true || result?.aborted === true) throw abortError()
}

function lastLine(text, max = 300) {
  const lines = String(text ?? '').split(/\r?\n/).map(line => line.trim()).filter(line => line !== '')
  if (lines.length === 0) return ''
  const line = lines[lines.length - 1]
  return line.length > max ? line.slice(-max) : line
}

function failureText(label, result) {
  const reason = result.timedOut === true
    ? '超时'
    : result.aborted === true
      ? '已取消'
      : typeof result.error === 'string' && result.error !== ''
        ? result.error
        : `退出码 ${result.code}`
  const detail = lastLine(result.stderr) || lastLine(result.stdout)
  return `${label}失败（${reason}）${detail === '' ? '' : `：${detail}`}`
}

/** Where the official uv installer puts uv / uvx. */
function uvCandidateBinDirs() {
  const home = homedir()
  const dirs = [join(home, '.local', 'bin')]
  if (process.platform === 'win32') dirs.push(join(home, '.cargo', 'bin'))
  if (typeof process.env.UV_INSTALL_DIR === 'string' && process.env.UV_INSTALL_DIR !== '') {
    dirs.unshift(process.env.UV_INSTALL_DIR)
  }
  return dirs
}

function uvInstallCommand() {
  return process.platform === 'win32'
    ? `powershell -ExecutionPolicy ByPass -c "${UV_INSTALL_PS}"`
    : UV_INSTALL_SH
}

/** Add the directory where `uv tool install` placed its shims to this task's PATH. */
async function addUvToolBin(ctx) {
  for (const dir of uvCandidateBinDirs()) ctx.addPath(dir)
  const result = await ctx.exec('uv', ['tool', 'dir', '--bin'], { timeoutMs: PROBE_TIMEOUT_MS })
  if (result.ok) {
    const dir = lastLine(result.stdout, 1024)
    if (dir !== '') ctx.addPath(dir)
  }
}

/** Add npm's global bin directory when a global install is not on PATH yet. */
async function addNpmGlobalBin(ctx) {
  const result = await ctx.exec('npm', ['prefix', '-g'], { timeoutMs: PROBE_TIMEOUT_MS })
  if (!result.ok) return
  const prefix = lastLine(result.stdout, 1024)
  if (prefix === '') return
  ctx.addPath(process.platform === 'win32' ? prefix : join(prefix, 'bin'))
}

/**
 * Make sure uv + uvx exist. A missing runner asks first; the agent installs it
 * with the official installer only after an explicit "let the Agent install".
 * Returns `{ outcome }` when initialization must stop, `{ command: 'uvx' }` otherwise.
 */
async function ensureUv(ctx, label) {
  if (ctx.which('uv') !== undefined && ctx.which('uvx') !== undefined) return { command: 'uvx' }
  const installCommand = uvInstallCommand()
  const decision = await ctx.ask({
    header: 'uv 工具运行器安装授权',
    question: `${label} 需要 uv 工具运行器，但当前 PATH 中没有找到 uv / uvx。是否让 Agent 安装 uv？`,
    detail: 'uv 由 Astral 提供，安装后会在用户目录增加 uv 与 uvx 命令（不写入项目，也不需要管理员权限）。',
    command: installCommand,
    rememberKey: 'uv',
  })
  if (decision.action === 'skip') {
    return { outcome: { state: 'skipped', message: `已跳过 ${label} 初始化：未安装 uv / uvx。`, command: installCommand } }
  }
  if (decision.action !== 'agent') {
    if (decision.custom !== undefined) ctx.log(`user note: ${decision.custom}`)
    return {
      outcome: {
        state: 'needs-install',
        message: `请先自行安装 uv 工具运行器，然后点击「重新检查」。`,
        command: installCommand,
      },
    }
  }
  ctx.step(`正在安装 uv 工具运行器（${label}）…`)
  const result = process.platform === 'win32'
    ? await ctx.exec('powershell', ['-NoProfile', '-ExecutionPolicy', 'ByPass', '-Command', UV_INSTALL_PS], { timeoutMs: TOOL_INSTALL_TIMEOUT_MS })
    : await ctx.exec('sh', ['-c', UV_INSTALL_SH], { timeoutMs: TOOL_INSTALL_TIMEOUT_MS })
  throwIfAborted(ctx, result)
  if (!result.ok) return { outcome: { state: 'failed', message: failureText('uv 安装', result), command: installCommand } }
  for (const dir of uvCandidateBinDirs()) ctx.addPath(dir)
  if (ctx.which('uv') === undefined || ctx.which('uvx') === undefined) {
    return {
      outcome: {
        state: 'failed',
        message: 'uv 安装命令已结束，但仍未找到 uv / uvx。请重新打开 DSH 或手动确认安装位置。',
        command: installCommand,
      },
    }
  }
  return { command: 'uvx' }
}

/**
 * Make sure the CodeGraph CLI exists. PATH first; when missing, ask: the Agent
 * installs the pinned package globally, or the person installs it themselves.
 */
async function ensureCodegraphCli(ctx) {
  if (ctx.which('codegraph') !== undefined) return { command: 'codegraph' }
  const version = ctx.provider?.upstreamVersion ?? '1.6.7'
  const installCommand = `npm install -g @colbymchenry/codegraph@${version}`
  const decision = await ctx.ask({
    header: 'CodeGraph 命令行工具安装授权',
    question: 'CodeGraph 需要命令行工具 codegraph，但当前 PATH 中没有找到。是否让 Agent 安装？',
    detail: `CodeGraph 使用本机命令 codegraph 提供 MCP 服务并建立索引。安装后会增加一个全局 npm 命令（不写入项目）。`,
    command: installCommand,
    rememberKey: 'codegraph-cli',
  })
  if (decision.action === 'skip') {
    return { outcome: { state: 'skipped', message: '已跳过 CodeGraph 初始化：未安装 codegraph 命令行工具。', command: installCommand } }
  }
  if (decision.action !== 'agent') {
    if (decision.custom !== undefined) ctx.log(`user note: ${decision.custom}`)
    return {
      outcome: {
        state: 'needs-install',
        message: '请先自行安装 CodeGraph 命令行工具，然后点击「重新检查」。',
        command: installCommand,
      },
    }
  }
  ctx.step('正在安装 CodeGraph 命令行工具…')
  const install = await ctx.exec('npm', ['install', '-g', `@colbymchenry/codegraph@${version}`], {
    cwd: ctx.root, timeoutMs: TOOL_INSTALL_TIMEOUT_MS,
  })
  throwIfAborted(ctx, install)
  if (!install.ok) return { outcome: { state: 'failed', message: failureText('CodeGraph 命令行工具安装', install), command: installCommand } }
  if (ctx.which('codegraph') === undefined) await addNpmGlobalBin(ctx)
  if (ctx.which('codegraph') === undefined) {
    return {
      outcome: {
        state: 'failed',
        message: 'CodeGraph 安装命令已结束，但仍未在 PATH 中找到 codegraph。请重新打开 DSH 或手动确认安装位置。',
        command: installCommand,
      },
    }
  }
  return { command: 'codegraph' }
}

/** Append one entry to `<root>/.gitignore` when no line already covers it. */
export function ensureGitignoreEntry(root, entry) {
  const file = join(root, '.gitignore')
  let text = ''
  try { text = existsSync(file) ? readFileSync(file, 'utf8') : '' } catch { text = '' }
  const wanted = entry.replace(/^\/+/, '').replace(/\/+$/, '')
  const present = text.split(/\r?\n/).some(line => {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('!')) return false
    const cleaned = trimmed.replace(/^\/+/, '').replace(/\/+$/, '')
    return cleaned === wanted
  })
  if (present) return false
  const prefix = text === '' || text.endsWith('\n') ? '' : '\n'
  appendFileSync(file, `${prefix}${entry}\n`, 'utf8')
  return true
}

// ------------------------------------------------------------------ providers

const codegraphDefinition = {
  id: 'codegraph',
  gated: true,
  refreshMs: REFRESH_MS,
  async run(ctx) {
    const cli = await ensureCodegraphCli(ctx)
    if (cli.outcome !== undefined) return cli.outcome
    const indexDir = join(ctx.root, '.codegraph')
    const initialized = ctx.exists(indexDir)
    if (initialized) {
      ctx.step('正在同步 CodeGraph 索引…')
      const result = await ctx.exec('codegraph', ['sync', ctx.root], { cwd: ctx.root, timeoutMs: CODEGRAPH_SYNC_TIMEOUT_MS })
      throwIfAborted(ctx, result)
      if (!result.ok) return { state: 'failed', message: failureText('CodeGraph 索引同步', result), command: 'codegraph sync <project>' }
    } else {
      ctx.step('正在建立 CodeGraph 索引…')
      // -y: non-interactive; defaults only, no git hooks are installed.
      const result = await ctx.exec('codegraph', ['init', '-y', ctx.root], { cwd: ctx.root, timeoutMs: CODEGRAPH_INIT_TIMEOUT_MS })
      throwIfAborted(ctx, result)
      if (!result.ok) return { state: 'failed', message: failureText('CodeGraph 初始化', result), command: 'codegraph init -y <project>' }
    }
    if (!ctx.exists(indexDir)) {
      return { state: 'failed', message: 'CodeGraph 命令已结束，但没有生成 .codegraph/ 目录。', command: initialized ? 'codegraph sync <project>' : 'codegraph init -y <project>' }
    }
    return { state: 'ready' }
  },
}

const serenaDefinition = {
  id: 'serena',
  gated: false,
  refreshMs: REFRESH_MS,
  async run(ctx) {
    const uv = await ensureUv(ctx, 'Serena')
    if (uv.outcome !== undefined) return uv.outcome
    const version = ctx.provider?.upstreamVersion ?? '2.1.0'
    const shown = `uvx --from serena-agent==${version} --python 3.13 serena project index .`
    ctx.step('正在建立 Serena 符号索引…')
    // `serena project index` also auto-creates .serena/project.yml,
    // project.local.yml, .gitignore and memories/ when the project is new.
    const result = await ctx.exec('uvx', [
      '--from', `serena-agent==${version}`, '--python', '3.13', 'serena', 'project', 'index', '.',
    ], { cwd: ctx.root, timeoutMs: SERENA_INDEX_TIMEOUT_MS })
    throwIfAborted(ctx, result)
    const marker = join(ctx.root, '.serena', 'project.yml')
    if (!result.ok) {
      if (ctx.exists(marker)) {
        return { state: 'ready', message: 'Serena 符号索引未完成，但项目配置已生成；MCP 仍可按需启动语言服务器。' }
      }
      return { state: 'failed', message: failureText('Serena 项目索引', result), command: shown }
    }
    if (!ctx.exists(marker)) {
      return { state: 'failed', message: 'Serena 命令已结束，但没有生成 .serena/project.yml。', command: shown }
    }
    return { state: 'ready' }
  },
}

const sidegraphDefinition = {
  id: 'sidegraph',
  gated: true,
  refreshMs: REFRESH_MS,
  async run(ctx) {
    const version = ctx.provider?.upstreamVersion ?? '0.41.0'
    const storeDir = join(ctx.root, '.sidegraph')
    const graphFile = join(ctx.root, 'graphify-out', 'graph.json')
    const initShown = `uvx --from sidegraph==${version} --python 3.13 sidegraph-init --no-hooks --no-settings`

    // 1. Graphify engine (system-level tool: always ask before installing).
    if (ctx.which('graphify') === undefined) {
      const installCommand = `uv tool install "graphifyy==${GRAPHIFY_VERSION}"`
      const decision = await ctx.ask({
        header: 'Sidegraph 需要 Graphify 引擎',
        question: 'Sidegraph 需要 Graphify 引擎来构建代码图谱，但本机 PATH 中没有找到 graphify。是否让 Agent 安装？',
        detail: 'Graphify 用来生成 graphify-out/graph.json。安装会在 uv 的用户工具目录增加 graphify 命令（不写入项目，也不需要管理员权限）。',
        command: installCommand,
        rememberKey: 'graphify',
      })
      if (decision.action === 'skip') {
        return { state: 'skipped', message: '已跳过 Sidegraph 初始化：未安装 Graphify 引擎。', command: installCommand }
      }
      if (decision.action !== 'agent') {
        if (decision.custom !== undefined) ctx.log(`user note: ${decision.custom}`)
        return {
          state: 'needs-install',
          message: '请先安装 Graphify 引擎，然后点击「重新检查」。',
          command: installCommand,
        }
      }
      const uv = await ensureUv(ctx, 'Sidegraph')
      if (uv.outcome !== undefined) return uv.outcome
      ctx.step('正在安装 Graphify 引擎…')
      const install = await ctx.exec('uv', ['tool', 'install', `graphifyy==${GRAPHIFY_VERSION}`], {
        cwd: ctx.root, timeoutMs: TOOL_INSTALL_TIMEOUT_MS,
      })
      throwIfAborted(ctx, install)
      if (!install.ok) return { state: 'failed', message: failureText('Graphify 引擎安装', install), command: installCommand }
      await addUvToolBin(ctx)
      if (ctx.which('graphify') === undefined) {
        return {
          state: 'failed',
          message: 'Graphify 安装命令已结束，但仍未在 PATH 中找到 graphify。请重新打开 DSH 或手动确认安装位置。',
          command: installCommand,
        }
      }
    }

    // 2. Build / refresh the code graph.
    ctx.step('正在构建代码图谱（graphify update）…')
    const update = await ctx.exec('graphify', ['update', '.'], {
      cwd: ctx.root, timeoutMs: GRAPHIFY_UPDATE_TIMEOUT_MS, env: { GRAPHIFY_NO_AUTO_REFRESH: '1' },
    })
    throwIfAborted(ctx, update)
    let warning
    if (!update.ok) {
      if (!ctx.exists(graphFile)) {
        return { state: 'failed', message: failureText('代码图谱构建（graphify update）', update), command: 'graphify update .' }
      }
      warning = 'Graphify 更新失败，继续使用已有的 graphify-out/graph.json。'
    }

    // 3. Keep the generated graph out of git.
    ensureGitignoreEntry(ctx.root, 'graphify-out/')

    // 4. Store. --no-hooks: never write host/git hooks. --no-settings: never
    //    touch .claude/settings.json and never hit its interactive prompt.
    if (!ctx.exists(storeDir)) {
      const uv = await ensureUv(ctx, 'Sidegraph')
      if (uv.outcome !== undefined) return uv.outcome
      ctx.step('正在初始化 Sidegraph 决策库（sidegraph-init）…')
      const init = await ctx.exec('uvx', [
        '--from', `sidegraph==${version}`, '--python', '3.13',
        'sidegraph-init', '--no-hooks', '--no-settings',
      ], { cwd: ctx.root, timeoutMs: SIDEGRAPH_INIT_TIMEOUT_MS, env: { GRAPHIFY_NO_AUTO_REFRESH: '1' } })
      throwIfAborted(ctx, init)
      if (!init.ok) return { state: 'failed', message: failureText('Sidegraph 决策库初始化（sidegraph-init）', init), command: initShown }
    }

    // 5. Verify both artifacts exist before the MCP instance starts.
    if (!ctx.exists(storeDir)) {
      return { state: 'failed', message: 'sidegraph-init 已结束，但没有生成 .sidegraph/ 目录。', command: initShown }
    }
    if (!ctx.exists(graphFile)) {
      return { state: 'failed', message: '没有找到 graphify-out/graph.json，代码图谱尚未生成。', command: 'graphify update .' }
    }
    return warning === undefined ? { state: 'ready' } : { state: 'ready', message: warning }
  },
}

/** Built-in definitions, keyed by the `bootstrap` id used in provider.json. */
export const bootstrapDefinitions = Object.freeze({
  codegraph: codegraphDefinition,
  serena: serenaDefinition,
  sidegraph: sidegraphDefinition,
})

export const bootstrapIds = Object.freeze(Object.keys(bootstrapDefinitions))

export { messageOf as bootstrapMessageOf }
