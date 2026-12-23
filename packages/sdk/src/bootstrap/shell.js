/**
 * Command helpers for provider auto-initialization.
 *
 * Everything here is deliberately small and side-effect free (except for the
 * spawned command itself): definitions pass fixed argv arrays, never a shell
 * string built from user input. `createExec()` accepts an injected `spawnImpl`
 * so tests can drive the bootstrap state machine without spawning anything.
 */
import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { delimiter, extname, isAbsolute, join } from 'node:path'

export const IS_WINDOWS = process.platform === 'win32'

const MAX_OUTPUT_CHARS = 16 * 1024

/** Read PATH from an env object regardless of the key's case on Windows. */
export function envPath(env) {
  if (env === null || typeof env !== 'object') return ''
  return env.PATH ?? env.Path ?? env.path ?? ''
}

/** Locate an executable on PATH (plus optional extra dirs). Synchronous, no shell. */
export function whichSync(command, { path, extraDirs = [], env = process.env } = {}) {
  if (typeof command !== 'string' || command === '') return undefined
  const searchPath = typeof path === 'string' ? path : envPath(env)
  const hasExt = extname(command) !== ''
  if (isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    return isExecutableFile(command) ? command : undefined
  }
  const dirs = [...extraDirs, ...String(searchPath).split(delimiter)].filter(Boolean)
  const exts = IS_WINDOWS
    ? (typeof env.PATHEXT === 'string' && env.PATHEXT !== '' ? env.PATHEXT : '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, hasExt ? command : command + ext)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return undefined
}

function isExecutableFile(path) {
  try { return statSync(path).isFile() } catch { return false }
}

/** Shell-safe display form of a command (for questions, status and logs). */
export function formatCommand(command, args = []) {
  const parts = [command, ...args].map(part => {
    const text = String(part)
    if (text === '') return '""'
    if (/[\s"'`$&|<>^()%;]/.test(text)) return `"${text.replace(/"/g, '\\"')}"`
    return text
  })
  return parts.join(' ')
}

function quoteWinArg(arg) {
  const text = String(arg)
  if (text === '') return '""'
  if (!/[\s"&|<>^()%!]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

/**
 * Windows cannot spawn a .cmd/.bat directly (npm/npx/uv shims are often .cmd).
 * Wrap those in cmd.exe with explicit quoting; everything else spawns directly.
 */
function spawnSpec(resolved, args, env) {
  if (IS_WINDOWS && /\.(cmd|bat)$/i.test(resolved)) {
    const comspec = env.ComSpec ?? env.COMSPEC ?? process.env.ComSpec ?? 'cmd.exe'
    const line = [resolved, ...args].map(quoteWinArg).join(' ')
    return { file: comspec, argv: ['/d', '/s', '/c', `"${line}"`], verbatim: true }
  }
  return { file: resolved, argv: args, verbatim: false }
}

function killTree(child, spawnImpl = spawn) {
  if (child === undefined || child === null || child.pid === undefined) return
  if (IS_WINDOWS) {
    try {
      const killer = spawnImpl('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
      if (killer !== undefined && typeof killer.on === 'function') killer.on('error', () => {})
    } catch { try { child.kill() } catch { /* ignore */ } }
    return
  }
  try { child.kill('SIGKILL') } catch { /* ignore */ }
}

function tail(text) {
  const value = String(text ?? '')
  return value.length > MAX_OUTPUT_CHARS ? value.slice(-MAX_OUTPUT_CHARS) : value
}

/**
 * @returns {{ exec: (spec: object) => Promise<object> }}
 */
export function createExec({
  spawnImpl = spawn,
  defaultTimeoutMs = 180_000,
  killGraceMs = 1500,
} = {}) {
  /**
   * @param {object} spec
   * @param {string} spec.command executable name or path
   * @param {string[]} [spec.args]
   * @param {string} [spec.cwd]
   * @param {object} [spec.env]
   * @param {number} [spec.timeoutMs]
   * @param {AbortSignal} [spec.signal]
   * @param {string[]} [spec.extraDirs] directories searched before PATH
   */
  async function exec(spec) {
    const {
      command, args = [], cwd, env = process.env, timeoutMs = defaultTimeoutMs,
      signal, extraDirs = [],
    } = spec ?? {}
    const startedAt = Date.now()
    const base = {
      command, args: [...args], cwd, ok: false, code: -1, stdout: '', stderr: '',
      timedOut: false, aborted: false, error: undefined, durationMs: 0,
    }
    if (signal?.aborted) return { ...base, aborted: true, durationMs: Date.now() - startedAt }

    const resolved = whichSync(command, { env, extraDirs })
    if (resolved === undefined) {
      return { ...base, error: `command not found: ${command}`, durationMs: Date.now() - startedAt }
    }
    const { file, argv, verbatim } = spawnSpec(resolved, args, env)
    return await new Promise(resolvePromise => {
      let child
      try {
        child = spawnImpl(file, argv, {
          cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
          windowsVerbatimArguments: verbatim,
        })
      } catch (error) {
        resolvePromise({ ...base, error: error instanceof Error ? error.message : String(error), durationMs: Date.now() - startedAt })
        return
      }
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let aborted = false
      let settled = false
      let timer = null
      let grace = null

      const onAbort = () => {
        if (settled || aborted) return
        aborted = true
        killTree(child, spawnImpl)
      }
      if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true })

      const finish = extra => {
        if (settled) return
        settled = true
        if (timer !== null) clearTimeout(timer)
        if (grace !== null) clearTimeout(grace)
        if (signal !== undefined) signal.removeEventListener('abort', onAbort)
        resolvePromise({
          ...base,
          stdout: tail(stdout),
          stderr: tail(stderr),
          timedOut,
          aborted,
          durationMs: Date.now() - startedAt,
          ...extra,
        })
      }

      if (child.stdout && typeof child.stdout.on === 'function') {
        child.stdout.setEncoding?.('utf8')
        child.stdout.on('data', chunk => { stdout = tail(stdout + String(chunk)) })
      }
      if (child.stderr && typeof child.stderr.on === 'function') {
        child.stderr.setEncoding?.('utf8')
        child.stderr.on('data', chunk => { stderr = tail(stderr + String(chunk)) })
      }
      child.on('error', error => {
        finish({ ok: false, code: -1, error: error instanceof Error ? error.message : String(error) })
      })
      child.on('close', (code, closeSignal) => {
        const finalCode = typeof code === 'number' ? code : -1
        const killedBySignal = closeSignal !== null && closeSignal !== undefined
        finish({
          ok: !timedOut && !aborted && !killedBySignal && finalCode === 0,
          code: finalCode,
          ...(killedBySignal && !timedOut && !aborted ? { error: `terminated by signal ${closeSignal}` } : {}),
        })
      })

      const limit = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : defaultTimeoutMs
      timer = setTimeout(() => {
        if (settled) return
        timedOut = true
        killTree(child, spawnImpl)
        // Last resort: do not hang forever even if the tree ignores the kill.
        grace = setTimeout(() => {
          finish({ ok: false, code: -1, timedOut: true })
        }, killGraceMs)
        if (typeof grace.unref === 'function') grace.unref()
      }, limit)
      if (typeof timer.unref === 'function') timer.unref()
    })
  }

  return { exec }
}
