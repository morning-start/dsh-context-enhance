/**
 * Provider auto-initialization runner.
 *
 * One task per `provider + project root`, single-flight: every activation for
 * the same key awaits the same promise. A ready task is reused until its
 * definition's refresh interval has passed. A task that failed, was skipped or
 * is waiting for a manual install is never retried automatically; the person
 * retries from the Settings card (or a later activation after switching the
 * provider off and on).
 *
 * The runner talks to the outside world only through injected functions
 * (`exec`, `which`, `getUserQuestions`, consent callbacks), which is what makes
 * the whole state machine unit-testable without spawning a process.
 */
import { existsSync } from 'node:fs'
import { delimiter, resolve } from 'node:path'
import { bootstrapDefinitions, REFRESH_MS } from './definitions.js'
import { askInstallChoice } from './questions.js'
import { createExec, formatCommand, whichSync } from './shell.js'
import { createHostToolManager } from '../lifecycle/machine/manager.js'

const MAX_LOG_CHARS = 4096
const MAX_VIEW_LOG_CHARS = 2000
const FINAL_STATES = new Set(['ready', 'failed', 'needs-install', 'skipped'])
const ACTIVE_STATES = new Set(['checking', 'asking', 'running'])
const VIEW_PRIORITY = { asking: 0, failed: 1, 'needs-install': 2, running: 3, checking: 4, skipped: 5, ready: 6 }

export function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Normalize a project root for the single-flight key. */
export function rootKey(root) {
  const absolute = resolve(root)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

function definitionFor(definitions, id) {
  if (definitions === null || definitions === undefined || typeof id !== 'string') return undefined
  if (definitions instanceof Map) return definitions.get(id)
  if (Array.isArray(definitions)) return definitions.find(definition => definition?.id === id)
  if (Object.prototype.hasOwnProperty.call(definitions, id)) return definitions[id]
  return undefined
}

function normalizeEnv(source) {
  const env = { ...(source ?? {}) }
  if (env.PATH === undefined || env.PATH === '') env.PATH = env.Path ?? env.path ?? ''
  delete env.Path
  return env
}

/** Accept the shapes a fake or real executor may return. */
export function normalizeExecResult(raw) {
  const value = raw !== null && typeof raw === 'object' ? raw : {}
  const timedOut = value.timedOut === true
  const aborted = value.aborted === true
  const error = typeof value.error === 'string'
    ? value.error
    : value.error instanceof Error
      ? value.error.message
      : undefined
  const code = typeof value.code === 'number' ? value.code : (value.ok === true ? 0 : (error !== undefined ? -1 : 0))
  const ok = value.ok === false ? false : (!timedOut && !aborted && error === undefined && code === 0)
  return {
    ok,
    code,
    stdout: typeof value.stdout === 'string' ? value.stdout : String(value.stdout ?? ''),
    stderr: typeof value.stderr === 'string' ? value.stderr : String(value.stderr ?? ''),
    timedOut,
    aborted,
    error,
  }
}

/**
 * @param {object} [options]
 * @param {object|Map|Array} [options.definitions] built-in or custom definitions keyed by id
 * @param {(spec: object) => Promise<object>} [options.exec] replaces the process executor (tests)
 * @param {(command: string, context: object) => string|undefined} [options.which] replaces PATH lookup (tests)
 * @param {object|(() => object|undefined)} [options.getUserQuestions] `ctx.userQuestions` or a getter
 * @param {(key: string) => boolean} [options.consentOf] remembered "always allow" answers
 * @param {(key: string) => Promise<void>|void} [options.rememberConsent] persist an "always allow"
 * @param {() => number} [options.now]
 * @param {(...args: unknown[]) => void} [options.warn]
 * @param {number} [options.refreshMs]
 * @param {object} [options.baseEnv]
 * @param {object} [options.tools] HostToolManager (defaults to a manager over the
 *   built-in host tools, sharing this runner's exec/which/questions/consent).
 */
export function createBootstrap(options = {}) {
  const {
    definitions = bootstrapDefinitions,
    exec: execOption,
    which,
    getUserQuestions,
    consentOf = () => false,
    rememberConsent = async () => {},
    now = () => Date.now(),
    warn = () => {},
    refreshMs = REFRESH_MS,
    baseEnv = process.env,
    tools: toolsOption,
  } = options

  const execImpl = typeof execOption === 'function' ? execOption : createExec().exec
  /** Machine-level prerequisites (uv, CLIs, runtimes), shared by every recipe. */
  const hostTools = toolsOption === undefined || toolsOption === null
    ? createHostToolManager({
      exec: execImpl,
      which,
      getUserQuestions,
      consentOf,
      rememberConsent,
      now,
      warn,
      baseEnv,
    })
    : toolsOption
  /** `${providerId}\0${rootKey}` -> task record */
  const records = new Map()
  /**
   * Bin directories discovered during one task (for example `uv tool dir --bin`
   * after `uv tool install graphifyy`). They are process state, not task state:
   * a later refresh or retry of the same provider must still find the tool that
   * was just installed even when the directory is not on the inherited PATH.
   */
  const sharedDirs = []
  let disposed = false

  function safeConsent(key) {
    if (typeof key !== 'string' || key === '') return false
    try { return consentOf(key) === true } catch (error) { warn(`[context-enhance] consent lookup failed: ${messageOf(error)}`); return false }
  }

  async function safeRemember(key) {
    if (typeof key !== 'string' || key === '') return
    try { await rememberConsent(key) } catch (error) { warn(`[context-enhance] could not remember consent: ${messageOf(error)}`) }
  }

  function resolveService() {
    try {
      const value = typeof getUserQuestions === 'function' ? getUserQuestions() : getUserQuestions
      return value === null ? undefined : value
    } catch { return undefined }
  }

  function appendLog(record, chunk) {
    const text = String(chunk ?? '').trim()
    if (text === '') return
    record.log += (record.log === '' ? '' : '\n') + text
    if (record.log.length > MAX_LOG_CHARS) record.log = record.log.slice(-MAX_LOG_CHARS)
    record.updatedAt = now()
  }

  function buildContext(record) {
    const provider = record.provider
    const root = record.root
    const signal = record.controller.signal

    /** Bin dirs installed by host tools + dirs added by custom recipes, read per call. */
    function toolDirs() {
      const fromTools = typeof hostTools.pathDirs === 'function' ? hostTools.pathDirs() : []
      return [...new Set([...fromTools, ...sharedDirs])]
    }

    function envNow() {
      const env = normalizeEnv(baseEnv)
      const extraDirs = toolDirs()
      if (extraDirs.length > 0) env.PATH = [...extraDirs, env.PATH].filter(Boolean).join(delimiter)
      return { env, extraDirs }
    }

    function resolveCommand(command, context) {
      if (typeof which === 'function') return which(command, context)
      return whichSync(command, context)
    }

    return {
      provider,
      root,
      signal,
      now,
      log(message) { appendLog(record, message) },
      step(label) {
        if (record.state === 'checking' || record.state === 'asking' || record.state === 'running') record.state = 'running'
        record.step = String(label ?? '')
        record.updatedAt = now()
      },
      which(command) {
        const { env, extraDirs } = envNow()
        return resolveCommand(command, { env, path: env.PATH, extraDirs: [...extraDirs] })
      },
      addPath(dir) {
        if (typeof dir !== 'string' || dir === '') return
        if (!sharedDirs.includes(dir)) sharedDirs.unshift(dir)
      },
      async exec(command, args = [], opts = {}) {
        const { env, extraDirs } = envNow()
        const spec = {
          command,
          args: [...args],
          cwd: opts.cwd ?? root,
          env: { ...env, ...(opts.env ?? {}) },
          timeoutMs: opts.timeoutMs,
          signal,
          extraDirs: [...extraDirs],
        }
        appendLog(record, `$ ${formatCommand(command, args)}`)
        let raw
        try {
          raw = await execImpl(spec)
        } catch (error) {
          raw = { ok: false, code: -1, error: messageOf(error) }
        }
        const result = normalizeExecResult(raw)
        if (result.stdout.trim() !== '') {
          const text = result.stdout.trim()
          appendLog(record, text.length > 1600 ? text.slice(-1600) : text)
        }
        if (result.stderr.trim() !== '') {
          const text = result.stderr.trim()
          appendLog(record, text.length > 1000 ? text.slice(-1000) : text)
        }
        if (typeof result.error === 'string' && result.error !== '') appendLog(record, result.error)
        return result
      },
      async ask(spec) {
        const request = spec !== null && typeof spec === 'object' ? spec : {}
        if (typeof request.rememberKey === 'string' && safeConsent(request.rememberKey)) {
          return { action: 'agent', remembered: true, auto: true }
        }
        record.state = 'asking'
        record.updatedAt = now()
        try {
          const choice = await askInstallChoice({
            userQuestions: resolveService(),
            agent: record.lastAgent,
            signal,
            ...request,
          })
          if (choice.remember === true && typeof request.rememberKey === 'string') {
            await safeRemember(request.rememberKey)
          }
          return choice
        } finally {
          if (record.state === 'asking') record.state = 'running'
          record.updatedAt = now()
        }
      },
      async remember(key) { await safeRemember(key) },
      consent(key) { return safeConsent(key) },
      exists(path) { return existsSync(resolve(root, path)) },
      /**
       * Ask the host tool manager for a machine prerequisite. Single-flight and
       * the serial install lane live there; this task only waits for the shared
       * result and maps it into the recipe outcome.
       */
      async requireTool(key, options = {}) {
        return await hostTools.acquire(key, {
          agent: record.lastAgent,
          signal,
          label: options?.label,
          providers: options?.providers,
          cwd: options?.cwd,
        })
      },
      formatCommand,
    }
  }

  function applyOutcome(record, outcome) {
    const value = outcome !== null && typeof outcome === 'object' ? outcome : {}
    const state = FINAL_STATES.has(value.state) ? value.state : 'failed'
    record.state = state
    record.message = typeof value.message === 'string' && value.message !== '' ? value.message : null
    record.command = typeof value.command === 'string' && value.command !== '' ? value.command : null
    record.step = state
  }

  async function runRecord(record) {
    const provider = record.provider
    const signal = record.controller.signal
    const definition = definitionFor(definitions, provider.bootstrap)
    try {
      if (definition === undefined || typeof definition.run !== 'function') {
        record.state = 'failed'
        record.message = `没有找到 "${String(provider.bootstrap)}" 的初始化定义`
        return record.state
      }
      let outcome
      try {
        outcome = await definition.run(buildContext(record))
      } catch (error) {
        if (signal.aborted) { record.state = 'cancelled'; return record.state }
        warn(`[context-enhance] bootstrap ${provider.id} failed: ${messageOf(error)}`)
        outcome = { state: 'failed', message: messageOf(error) }
      }
      if (signal.aborted) { record.state = 'cancelled'; return record.state }
      applyOutcome(record, outcome)
      return record.state
    } finally {
      record.done = true
      record.finishedAt = now()
      record.updatedAt = now()
    }
  }

  function startTask(provider, root, agent, mode = 'init') {
    const key = `${provider.id}\0${rootKey(root)}`
    const previous = records.get(key)
    if (previous !== undefined) {
      try { previous.controller.abort() } catch { /* ignore */ }
    }
    const controller = new AbortController()
    const startedAt = now()
    const record = {
      key,
      providerId: provider.id,
      provider,
      root,
      lastAgent: agent ?? undefined,
      state: 'checking',
      step: 'checking',
      message: null,
      command: null,
      log: '',
      mode,
      startedAt,
      finishedAt: null,
      updatedAt: startedAt,
      controller,
      promise: null,
      done: false,
    }
    records.set(key, record)
    record.promise = runRecord(record).catch(error => {
      if (!record.controller.signal.aborted) {
        record.state = 'failed'
        record.message = messageOf(error)
        warn(`[context-enhance] bootstrap ${provider.id} failed: ${messageOf(error)}`)
      }
      return record.state
    })
    return record
  }

  function gateFor(definition, record) {
    return {
      providerId: record.providerId,
      root: record.root,
      gated: definition.gated === true,
      get state() { return record.state },
      get mode() { return record.mode },
      /** Resolves with the terminal state ('ready'|'failed'|'needs-install'|'skipped'|'cancelled'); never rejects. */
      settled: record.promise,
    }
  }

  /**
   * Ensure the initialization for `provider + root` has started (or reuse the
   * ready/running one) and return its gate. Fire-and-forget: the returned
   * `settled` promise never rejects.
   *
   * Optional explicit-intent flags (used by `/enhance init`, not by the lazy
   * activation path):
   *   retry    restart a task that ended failed / needs-install / skipped
   *   refresh  re-run even when the project is already ready (ignores refreshMs)
   * Active tasks (checking / asking / running) are always joined, never
   * restarted, so two callers can never run the same provider + root twice.
   */
  function ensure(provider, root, agent, options = {}) {
    if (disposed || provider === null || typeof provider !== 'object') return undefined
    const definition = definitionFor(definitions, provider.bootstrap)
    if (definition === undefined || typeof root !== 'string' || root === '') return undefined
    const opts = options !== null && typeof options === 'object' ? options : {}
    const absoluteRoot = resolve(root)
    const key = `${provider.id}\0${rootKey(absoluteRoot)}`
    let record = records.get(key)
    if (record === undefined) {
      record = startTask(provider, absoluteRoot, agent, opts.refresh === true ? 'refresh' : 'init')
      return gateFor(definition, record)
    }
    if (agent !== undefined && agent !== null) record.lastAgent = agent
    if (record.state === 'cancelled') {
      record = startTask(provider, absoluteRoot, agent ?? record.lastAgent)
      return gateFor(definition, record)
    }
    if (record.state === 'ready') {
      if (opts.refresh === true) {
        record = startTask(provider, absoluteRoot, agent ?? record.lastAgent, 'refresh')
        return gateFor(definition, record)
      }
      const limit = typeof definition.refreshMs === 'number' ? definition.refreshMs : refreshMs
      if (limit > 0 && now() - (record.finishedAt ?? 0) >= limit) {
        record = startTask(provider, absoluteRoot, agent ?? record.lastAgent, 'refresh')
      }
      return gateFor(definition, record)
    }
    if (!ACTIVE_STATES.has(record.state) && (opts.retry === true || opts.refresh === true)) {
      record = startTask(provider, absoluteRoot, agent ?? record.lastAgent, opts.refresh === true ? 'refresh' : 'init')
    }
    return gateFor(definition, record)
  }

  /**
   * Re-run every non-ready task of this provider (Settings "Retry" button).
   * Starts the new tasks; callers observe them through `view()` / `ensure()`.
   */
  function retryProvider(providerId, fallbackAgent) {
    if (disposed) return
    for (const record of [...records.values()]) {
      if (record.providerId !== providerId) continue
      if (record.state === 'ready' || record.state === 'checking' || record.state === 'asking' || record.state === 'running') continue
      startTask(record.provider, record.root, record.lastAgent ?? fallbackAgent)
    }
  }

  /**
   * Abort the tasks of one provider. With a root, only that project's task is
   * aborted (the settings card / `/enhance cancel` per project); without one,
   * every root of the provider (switch turned off).
   */
  function cancel(providerId, root) {
    const onlyKey = typeof root === 'string' && root !== '' ? `${providerId}\0${rootKey(root)}` : undefined
    for (const [key, record] of [...records.entries()]) {
      if (record.providerId !== providerId) continue
      if (onlyKey !== undefined && key !== onlyKey) continue
      try { record.controller.abort() } catch { /* ignore */ }
      records.delete(key)
    }
  }

  /** Aggregate bootstrap state for one provider across project roots. */
  function view(providerId) {
    if (disposed) return null
    const list = [...records.values()].filter(record => record.providerId === providerId)
    if (list.length === 0) return null
    list.sort((a, b) => (VIEW_PRIORITY[a.state] ?? 9) - (VIEW_PRIORITY[b.state] ?? 9))
    const record = list[0]
    return {
      state: record.state,
      step: record.step,
      message: record.message,
      command: record.command,
      root: record.root,
      log: record.log.length > MAX_VIEW_LOG_CHARS ? record.log.slice(-MAX_VIEW_LOG_CHARS) : record.log,
      updatedAt: record.updatedAt,
    }
  }

  /** Per-root summary (tests, diagnostics). */
  function roots(providerId) {
    return [...records.values()]
      .filter(record => record.providerId === providerId)
      .sort((a, b) => a.root.localeCompare(b.root))
      .map(record => ({
        root: record.root, state: record.state, step: record.step,
        message: record.message, command: record.command,
        mode: record.mode, updatedAt: record.updatedAt,
        log: record.log.length > MAX_VIEW_LOG_CHARS ? record.log.slice(-MAX_VIEW_LOG_CHARS) : record.log,
      }))
  }

  function shutdown() {
    disposed = true
    for (const record of records.values()) {
      try { record.controller.abort() } catch { /* ignore */ }
    }
    records.clear()
    try { hostTools.shutdown?.() } catch { /* ignore */ }
  }

  return { ensure, view, roots, retryProvider, cancel, shutdown, tools: hostTools }
}
