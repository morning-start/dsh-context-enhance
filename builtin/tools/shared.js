/**
 * Building blocks shared by the built-in tool lifecycles.
 *
 * Each tool owns its own module under `tools/` (project stages) or `machine/`
 * (host-level prerequisites). What remains here is small and reusable:
 * version/timeout constants, exit-code formatting, `.gitignore` handling.
 * Install/ask/single-flight/PATH logic lives in `machine/manager.js` and the
 * tool modules, not here.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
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
