/**
 * Runs one upstream context-mode hook call for a DSH session.
 *
 * Upstream exposes `context-mode hook --agent <id>`: a JSON payload on stdin,
 * one JSON answer on stdout. The Claude Code shape is the most complete one
 * (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure)
 * and is what the hub drives for journal + post-compaction resume. The answer
 * is advisory: any failure yields '' so the model turn is never blocked.
 */
import { spawn } from 'node:child_process'

/** Upstream pinned command for one hook call (same version as the MCP entry). */
export const CONTEXT_MODE_HOOK_ARGS = ['--yes', 'context-mode@2.2.24', 'hook', '--agent', 'claude-code']
/** The same fixed command as one Windows shell line; no runtime value is ever interpolated. */
const WINDOWS_HOOK_COMMAND = 'npx.cmd --yes context-mode@2.2.24 hook --agent claude-code'

/** Tool-name prefixes upstream prints for other hosts; DSH uses mcp__<serverName>__. */
const FOREIGN_PREFIX = /mcp__plugin_context-mode_context-mode__|mcp__context-mode__|mcp_context-mode_/g

export function rewriteToolPrefix(text, serverName) {
  if (typeof text !== 'string' || text === '' || typeof serverName !== 'string' || serverName === '') return text
  return text.replace(FOREIGN_PREFIX, 'mcp__' + serverName + '__')
}

/** Pull `additionalContext` out of a hook answer (plain text is tolerated). */
export function extractAdditionalContext(stdout) {
  const raw = String(stdout ?? '').trim()
  if (raw === '') return ''
  let parsed
  try { parsed = JSON.parse(raw) } catch { return raw }
  if (parsed === null || typeof parsed !== 'object') return ''
  const specific = parsed.hookSpecificOutput
  if (specific && typeof specific === 'object' && typeof specific.additionalContext === 'string') return specific.additionalContext
  if (typeof parsed.additionalContext === 'string') return parsed.additionalContext
  return ''
}

/**
 * @param {object} options
 * @param {string} options.cwd Session working directory (also the project root upstream sees).
 * @param {string} [options.sessionId] DSH session id; the MCP instance gets the same id via env.
 * @param {string} options.event Hook event name: SessionStart | UserPromptSubmit | PreToolUse | ...
 * @param {object} [options.fields] Event-specific payload fields.
 * @param {string} options.serverName MCP instance name used to rewrite foreign tool prefixes.
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<string>} additional context text, or '' on any failure.
 */
export function runContextModeHook({
  cwd,
  sessionId,
  event,
  fields = {},
  serverName,
  signal,
  timeoutMs = 15_000,
}) {
  return new Promise(resolve => {
    if (typeof cwd !== 'string' || cwd === '') { resolve(''); return }
    if (signal?.aborted) { resolve(''); return }
    const payload = JSON.stringify({ session_id: sessionId ?? '', cwd, hook_event_name: event, ...fields })
    let child
    try {
      const stdio = ['pipe', 'pipe', 'ignore']
      // npx is a .cmd shim on Windows: run it through the shell as one fixed,
      // argument-free command line (the payload travels on stdin only).
      child = process.platform === 'win32'
        ? spawn(WINDOWS_HOOK_COMMAND, { cwd, stdio, windowsHide: true, shell: true })
        : spawn('npx', CONTEXT_MODE_HOOK_ARGS, { cwd, stdio, windowsHide: true })
    } catch { resolve(''); return }

    let stdout = ''
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      resolve(value)
    }
    const onAbort = () => { try { child.kill() } catch { /* ignore */ } finish('') }
    const timer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } finish('') }, timeoutMs)
    timer.unref?.()
    signal?.addEventListener?.('abort', onAbort, { once: true })

    child.stdout?.on('data', chunk => { stdout += String(chunk) })
    child.on('error', () => finish(''))
    child.on('close', () => finish(rewriteToolPrefix(extractAdditionalContext(stdout), serverName)))
    try { child.stdin?.end(payload) } catch { finish('') }
  })
}
