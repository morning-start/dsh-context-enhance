/**
 * Building blocks shared by the built-in tool lifecycles.
 *
 * Each tool (provider) owns its lifecycle module under `tools/`. The helpers
 * here are the small reusable steps those modules call — fixed install
 * commands, exit-code formatting, the `.gitignore` line helper — not a second
 * lifecycle. State (single-flight, consent, logging, cancellation) belongs to
 * the runner that invokes the lifecycle hooks.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** A ready project is refreshed at most once per this interval on new activations. */
export const REFRESH_MS = 10 * 60 * 1000

/** Graphify engine version pinned with Sidegraph 0.41.0. */
export const GRAPHIFY_VERSION = '0.9.90'

export const CODEGRAPH_INIT_TIMEOUT_MS = 5 * 60 * 1000
export const CODEGRAPH_SYNC_TIMEOUT_MS = 3 * 60 * 1000
export const SERENA_INDEX_TIMEOUT_MS = 5 * 60 * 1000
export const SIDEGRAPH_INIT_TIMEOUT_MS = 5 * 60 * 1000
export const GRAPHIFY_UPDATE_TIMEOUT_MS = 10 * 60 * 1000
export const TOOL_INSTALL_TIMEOUT_MS = 10 * 60 * 1000
export const PROBE_TIMEOUT_MS = 30 * 1000

export const UV_INSTALL_PS = 'irm https://astral.sh/uv/install.ps1 | iex'
export const UV_INSTALL_SH = 'curl -LsSf https://astral.sh/uv/install.sh | sh'

export function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function abortError() {
  const error = new Error('provider initialization was cancelled')
  error.name = 'AbortError'
  error.code = 'BOOTSTRAP_ABORTED'
  return error
}

/** Stop a step when the task was cancelled (provider switched off / shutdown). */
export function throwIfAborted(ctx, result) {
  if (ctx.signal?.aborted === true || result?.aborted === true) throw abortError()
}

export function lastLine(text, max = 300) {
  const lines = String(text ?? '').split(/\r?\n/).map(line => line.trim()).filter(line => line !== '')
  if (lines.length === 0) return ''
  const line = lines[lines.length - 1]
  return line.length > max ? line.slice(-max) : line
}

export function failureText(label, result) {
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
export function uvCandidateBinDirs() {
  const home = homedir()
  const dirs = [join(home, '.local', 'bin')]
  if (process.platform === 'win32') dirs.push(join(home, '.cargo', 'bin'))
  if (typeof process.env.UV_INSTALL_DIR === 'string' && process.env.UV_INSTALL_DIR !== '') {
    dirs.unshift(process.env.UV_INSTALL_DIR)
  }
  return dirs
}

export function uvInstallCommand() {
  return process.platform === 'win32'
    ? `powershell -ExecutionPolicy ByPass -c "${UV_INSTALL_PS}"`
    : UV_INSTALL_SH
}

/** Add the directory where `uv tool install` placed its shims to this task's PATH. */
export async function addUvToolBin(ctx) {
  for (const dir of uvCandidateBinDirs()) ctx.addPath(dir)
  const result = await ctx.exec('uv', ['tool', 'dir', '--bin'], { timeoutMs: PROBE_TIMEOUT_MS })
  if (result.ok) {
    const dir = lastLine(result.stdout, 1024)
    if (dir !== '') ctx.addPath(dir)
  }
}

/** Add npm's global bin directory when a global install is not on PATH yet. */
export async function addNpmGlobalBin(ctx) {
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
export async function ensureUv(ctx, label) {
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
        message: '请先自行安装 uv 工具运行器，然后点击「重新检查」。',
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
export async function ensureCodegraphCli(ctx) {
  if (ctx.which('codegraph') !== undefined) return { command: 'codegraph' }
  const version = ctx.provider?.upstreamVersion ?? '1.6.7'
  const installCommand = `npm install -g @colbymchenry/codegraph@${version}`
  const decision = await ctx.ask({
    header: 'CodeGraph 命令行工具安装授权',
    question: 'CodeGraph 需要命令行工具 codegraph，但当前 PATH 中没有找到。是否让 Agent 安装？',
    detail: 'CodeGraph 使用本机命令 codegraph 提供 MCP 服务并建立索引。安装后会增加一个全局 npm 命令（不写入项目）。',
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
