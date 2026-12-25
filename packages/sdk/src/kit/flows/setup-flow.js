/**
 * Setup flow (kit): single-flight, per-subject project provisioning.
 *
 * One task per `subject + project root`, single-flight: every activation for
 * the same key awaits the same promise. A ready task is reused until its
 * definition's refresh interval has passed. A task that failed, was skipped or
 * is waiting for a manual install is never retried automatically; the person
 * retries (or a later activation after switching the feature off and on).
 *
 * `subject` is any object the caller wants provisioned for a project root; it
 * is passed to the recipes as `ctx.subject` (and `ctx.provider` for hosts that
 * call them providers). Definitions are injected through `definitions` or a
 * `definitionOf(subject)` resolver, and every effect on the outside world goes
 * through ports (`exec`, `which`, `questioner`, `consentOf`, `rememberConsent`,
 * `now`, `warn`). This module imports only kit modules and node built-ins.
 */
import { existsSync } from 'node:fs'
import { delimiter, resolve } from 'node:path'
import { createExec, formatCommand, whichSync } from '../infra/shell.js'
import { rootKey } from '../infra/root.js'
import { normalizeExecResult } from '../contracts/ports.js'
import { askInstallChoice } from '../infra/questions.js'
import { createHostToolManager } from './host-tools.js'

const MAX_LOG_CHARS = 4096
const MAX_VIEW_LOG_CHARS = 2000
const FINAL_STATES = new Set(['ready', 'failed', 'needs-install', 'skipped'])
const ACTIVE_STATES = new Set(['checking', 'asking', 'running'])
const VIEW_PRIORITY = { asking: 0, failed: 1, 'needs-install': 2, running: 3, checking: 4, skipped: 5, ready: 6 }

/** Default ready-refresh interval (10 minutes). */
export const DEFAULT_REFRESH_MS = 10 * 60 * 1000

export function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

export { rootKey, normalizeExecResult }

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

function runnable(definition) {
  return definition !== undefined && definition !== null
    && (typeof definition.run === 'function' || typeof definition.setup === 'function')
}

/**
 * @param {object} [options]
 * @param {object|Map|Array} [options.definitions] definitions keyed by id
 * @param {(subject: object) => object|undefined} [options.definitionOf] custom resolver; defaults to `subject.lifecycle ?? definitions[subject.bootstrap ?? subject.id]`
 * @param {(subject: object) => string} [options.idOf] custom subject id; defaults to `subject.id`
 * @param {(spec: object) => Promise<object>} [options.exec] exec port
 * @param {(command: string, context: object) => string|undefined} [options.which] PATH lookup port
 * @param {(request: object) => Promise<object>} [options.questioner] install-consent port
 * @param {(key: string) => boolean} [options.consentOf] remembered "always allow" answers
 * @param {(key: string) => Promise<void>|void} [options.rememberConsent] persist an "always allow"
 * @param {() => number} [options.now]
 * @param {(...args: unknown[]) => void} [options.warn]
 * @param {number} [options.refreshMs]
 * @param {object} [options.baseEnv]
 * @param {object} [options.tools] HostToolManager
 * @param {object|Map|Array} [options.toolDefinitions] definitions used when `tools` is not provided
 */
export function createSetupFlow(options = {}) {
  const {
    definitions = {},
    definitionOf,
    idOf = subject => subject?.id ?? subject?.providerId,
    exec: execOption,
    which,
    questioner,
    consentOf = () => false,
    rememberConsent = async () => {},
    now = () => Date.now(),
    warn = () => {},
    refreshMs = DEFAULT_REFRESH_MS,
    baseEnv = process.env,
    tools: toolsOption,
    toolDefinitions,
    onEvent,
  } = options

  const execImpl = typeof execOption === 'function' ? execOption : createExec().exec

  function resolveDefinition(subject) {
    if (typeof definitionOf === 'function') return definitionOf(subject)
    if (subject?.lifecycle !== undefined) return subject.lifecycle
    return definitionFor(definitions, subject?.bootstrap ?? subject?.id)
  }

  /** Machine-level prerequisites, shared by every recipe. */
  const hostTools = toolsOption === undefined || toolsOption === null
    ? createHostToolManager({
      definitions: toolDefinitions ?? {},
      exec: execImpl,
      which,
      questioner,
      consentOf,
      rememberConsent,
      now,
      warn,
      baseEnv,
    })
    : toolsOption
  /** `${subjectId}\0${rootKey}` -> task record */
  const records = new Map()
  /**
   * Bin directories discovered during one task (for example `uv tool dir --bin`
   * after a tool was installed). They are process state, not task state:
   * a later refresh or retry of the same subject must still find the tool that
   * was just installed even when the directory is not on the inherited PATH.
   */
  const sharedDirs = []
  let disposed = false

  /** Optional structured event sink; a throwing listener never breaks the flow. */
  function emit(event) {
    if (typeof onEvent !== 'function') return
    try { onEvent(event) } catch { /* listeners never break the flow */ }
  }

  function safeConsent(key) {
    if (typeof key !== 'string' || key === '') return false
    try { return consentOf(key) === true } catch (error) { warn(`[context-enhance] consent lookup failed: ${messageOf(error)}`); return false }
  }

  async function safeRemember(key) {
    if (typeof key !== 'string' || key === '') return
    try { await rememberConsent(key) } catch (error) { warn(`[context-enhance] could not remember consent: ${messageOf(error)}`) }
  }

  function appendLog(record, chunk) {
    const text = String(chunk ?? '').trim()
    if (text === '') return
    record.log += (record.log === '' ? '' : '\n') + text
    if (record.log.length > MAX_LOG_CHARS) record.log = record.log.slice(-MAX_LOG_CHARS)
    record.updatedAt = now()
  }

  function buildContext(record) {
    const subject = record.subject
    const subjectId = record.subjectId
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
      // `provider` is the historical name; `subject` is the neutral one.
      provider: subject,
      subject,
      providerId: subjectId,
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
            questioner,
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
          // A pack may bring its own machine prerequisite definitions; the
          // host's definitions still win for a key it already provides.
          ...(subject?.hostTools !== undefined ? { definitions: subject.hostTools } : {}),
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
    const subject = record.subject
    const signal = record.controller.signal
    const definition = record.definition
    try {
      if (!runnable(definition)) {
        record.state = 'failed'
        record.message = `没有找到 "${String(record.subjectId)}" 的初始化定义`
        return record.state
      }
      const run = typeof definition.run === 'function' ? definition.run : definition.setup
      let outcome
      try {
        outcome = await run(buildContext(record))
      } catch (error) {
        if (signal.aborted) { record.state = 'cancelled'; return record.state }
        warn(`[context-enhance] bootstrap ${record.subjectId} failed: ${messageOf(error)}`)
        outcome = { state: 'failed', message: messageOf(error) }
      }
      if (signal.aborted) { record.state = 'cancelled'; return record.state }
      applyOutcome(record, outcome)
      return record.state
    } finally {
      record.done = true
      record.finishedAt = now()
      record.updatedAt = now()
      emit({ type: 'setup/settled', id: record.subjectId, providerId: record.subjectId, root: record.root, state: record.state, mode: record.mode })
    }
  }

  function startTask(subject, definition, root, agent, mode = 'init') {
    const subjectId = idOf(subject)
    const key = `${subjectId}\0${rootKey(root)}`
    const previous = records.get(key)
    if (previous !== undefined) {
      try { previous.controller.abort() } catch { /* ignore */ }
    }
    const controller = new AbortController()
    const startedAt = now()
    const record = {
      key,
      id: subjectId,
      subjectId,
      providerId: subjectId,
      subject,
      provider: subject,
      definition,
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
    emit({ type: 'setup/started', id: subjectId, providerId: subjectId, root, mode })
    record.promise = runRecord(record).catch(error => {
      if (!record.controller.signal.aborted) {
        record.state = 'failed'
        record.message = messageOf(error)
        warn(`[context-enhance] bootstrap ${subjectId} failed: ${messageOf(error)}`)
      }
      return record.state
    })
    return record
  }

  function gateFor(definition, record) {
    return {
      id: record.subjectId,
      providerId: record.subjectId,
      root: record.root,
      gated: definition.gated === true,
      get state() { return record.state },
      get mode() { return record.mode },
      /** Resolves with the terminal state ('ready'|'failed'|'needs-install'|'skipped'|'cancelled'); never rejects. */
      settled: record.promise,
    }
  }

  /**
   * Ensure the setup for `subject + root` has started (or reuse the
   * ready/running one) and return its gate. Fire-and-forget: the returned
   * `settled` promise never rejects.
   *
   * Optional explicit-intent flags (used by `/enhance init`, not by the lazy
   * activation path):
   *   retry    restart a task that ended failed / needs-install / skipped
   *   refresh  re-run even when the project is already ready (ignores refreshMs)
   * Active tasks (checking / asking / running) are always joined, never
   * restarted, so two callers can never run the same subject + root twice.
   */
  function ensure(subject, root, agent, opts = {}) {
    if (disposed || subject === null || typeof subject !== 'object') return undefined
    const definition = resolveDefinition(subject)
    if (!runnable(definition) || typeof root !== 'string' || root === '') return undefined
    const options = opts !== null && typeof opts === 'object' ? opts : {}
    const absoluteRoot = resolve(root)
    const subjectId = idOf(subject)
    const key = `${subjectId}\0${rootKey(absoluteRoot)}`
    let record = records.get(key)
    if (record === undefined) {
      record = startTask(subject, definition, absoluteRoot, agent, options.refresh === true ? 'refresh' : 'init')
      return gateFor(definition, record)
    }
    if (agent !== undefined && agent !== null) record.lastAgent = agent
    if (record.state === 'cancelled') {
      record = startTask(subject, definition, absoluteRoot, agent ?? record.lastAgent)
      return gateFor(definition, record)
    }
    if (record.state === 'ready') {
      if (options.refresh === true) {
        record = startTask(subject, definition, absoluteRoot, agent ?? record.lastAgent, 'refresh')
        return gateFor(definition, record)
      }
      const limit = typeof definition.refreshMs === 'number' ? definition.refreshMs : refreshMs
      if (limit > 0 && now() - (record.finishedAt ?? 0) >= limit) {
        record = startTask(subject, definition, absoluteRoot, agent ?? record.lastAgent, 'refresh')
      }
      return gateFor(definition, record)
    }
    if (!ACTIVE_STATES.has(record.state) && (options.retry === true || options.refresh === true)) {
      record = startTask(subject, definition, absoluteRoot, agent ?? record.lastAgent, options.refresh === true ? 'refresh' : 'init')
    }
    return gateFor(definition, record)
  }

  /**
   * Re-run every non-ready task of this subject (Settings "Retry" button).
   * Starts the new tasks; callers observe them through `view()` / `ensure()`.
   */
  function retrySubject(subjectId, fallbackAgent) {
    if (disposed) return
    for (const record of [...records.values()]) {
      if (record.subjectId !== subjectId) continue
      if (record.state === 'ready' || record.state === 'checking' || record.state === 'asking' || record.state === 'running') continue
      startTask(record.subject, record.definition, record.root, record.lastAgent ?? fallbackAgent)
    }
  }

  /**
   * Abort the tasks of one subject. With a root, only that project's task is
   * aborted; without one, every root of the subject.
   */
  function cancel(subjectId, root) {
    const onlyKey = typeof root === 'string' && root !== '' ? `${subjectId}\0${rootKey(root)}` : undefined
    for (const [key, record] of [...records.entries()]) {
      if (record.subjectId !== subjectId) continue
      if (onlyKey !== undefined && key !== onlyKey) continue
      try { record.controller.abort() } catch { /* ignore */ }
      emit({ type: 'setup/cancelled', id: record.subjectId, providerId: record.subjectId, root: record.root })
      records.delete(key)
    }
  }

  /** Aggregate setup state for one subject across project roots. */
  function view(subjectId) {
    if (disposed) return null
    const list = [...records.values()].filter(record => record.subjectId === subjectId)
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
  function roots(subjectId) {
    return [...records.values()]
      .filter(record => record.subjectId === subjectId)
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

  return { ensure, view, roots, retryProvider: retrySubject, retrySubject, cancel, shutdown, tools: hostTools }
}
