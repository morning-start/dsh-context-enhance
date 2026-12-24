/**
 * Host-level tool manager.
 *
 * Machine prerequisites (uv, the CodeGraph CLI, Graphify, git, Node, npx) are
 * shared by every provider on this host, so they are owned here rather than by
 * one provider's recipe:
 *
 *  - one tool job at a time (a single FIFO lane): installs mutate machine-wide
 *    state (npm global prefix, uv tool dir) and must not overlap; it also means
 *    only one consent question is on screen at a time;
 *  - single-flight per tool key: every caller waiting for `uv` joins the same
 *    job and receives the same answer/result — one probe, one question, one
 *    install;
 *  - waiter refcounting: a waiter leaving (its task was cancelled or its
 *    provider was disabled) only drops that waiter; the job is aborted only
 *    when nobody is waiting any more;
 *  - a process-wide extra-directory overlay: after an install, every later
 *    `which` / `exec` of this host (and of the runner's recipes) sees the new
 *    bin directory without needing a DSH restart.
 *
 * A tool module implements only its own part (`defineHostTool`): probe,
 * command, question, install, afterInstall — or just `probe` with
 * `managed: false` for tools this plugin never installs (git / Node / npx).
 */
import { delimiter } from 'node:path'
import { askInstallChoice } from '../../bootstrap/questions.js'
import { createExec, formatCommand, whichSync } from '../../bootstrap/shell.js'
import { normalizeProbeResult } from '../contract.js'
import { hostToolDefinitions } from './index.js'

const MAX_LOG_CHARS = 4096
const MAX_STATE_LOG_CHARS = 2000

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function normalizeEnv(source) {
  const env = { ...(source ?? {}) }
  if (env.PATH === undefined || env.PATH === '') env.PATH = env.Path ?? env.path ?? ''
  delete env.Path
  return env
}

/** Same normalization the bootstrap runner applies to executor results. */
function normalizeExec(raw) {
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

function definitionFor(definitions, key) {
  if (definitions === null || definitions === undefined || typeof key !== 'string') return undefined
  if (definitions instanceof Map) return definitions.get(key)
  if (Array.isArray(definitions)) return definitions.find(definition => definition?.id === key)
  if (Object.prototype.hasOwnProperty.call(definitions, key)) return definitions[key]
  return undefined
}

function providerNamesOf(providers) {
  if (providers === undefined || providers === null) return []
  const list = Array.isArray(providers) ? providers : [providers]
  return list.map(name => (typeof name === 'string' ? name : String(name))).filter(name => name !== '')
}

/**
 * @param {object} [options]
 * @param {object|Map|Array} [options.definitions] host tool definitions keyed by tool id
 * @param {(spec: object) => Promise<object>} [options.exec] replaces the process executor (tests)
 * @param {(command: string, context: object) => string|undefined} [options.which] replaces PATH lookup (tests)
 * @param {object|(() => object|undefined)} [options.getUserQuestions]
 * @param {(key: string) => boolean} [options.consentOf]
 * @param {(key: string) => Promise<void>|void} [options.rememberConsent]
 * @param {() => number} [options.now]
 * @param {(...args: unknown[]) => void} [options.warn]
 * @param {object} [options.baseEnv]
 */
export function createHostToolManager(options = {}) {
  const {
    definitions = hostToolDefinitions,
    exec: execOption,
    which,
    getUserQuestions,
    consentOf = () => false,
    rememberConsent = async () => {},
    now = () => Date.now(),
    warn = () => {},
    baseEnv = process.env,
  } = options

  const execImpl = typeof execOption === 'function' ? execOption : createExec().exec

  /** Bin directories discovered by installs; shared by every task on this host. */
  const overlayDirs = []
  /** toolKey -> joined job (queued or running) */
  const jobs = new Map()
  /** toolKey -> last/active state shown to the UI via `states()` */
  const toolStates = new Map()
  let tail = Promise.resolve()
  let disposed = false

  function defFor(key) {
    return definitionFor(definitions, key)
  }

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

  function envWithOverlay() {
    const env = normalizeEnv(baseEnv)
    if (overlayDirs.length > 0) env.PATH = [...overlayDirs, env.PATH].filter(Boolean).join(delimiter)
    return env
  }

  function whichIn(command) {
    const env = envWithOverlay()
    const extraDirs = [...overlayDirs]
    if (typeof which === 'function') return which(command, { env, path: env.PATH, extraDirs })
    return whichSync(command, { env, path: env.PATH, extraDirs })
  }

  async function runExec(command, args = [], opts = {}, { signal, log } = {}) {
    const env = { ...envWithOverlay(), ...(opts.env ?? {}) }
    const spec = {
      command,
      args: [...args],
      cwd: opts.cwd,
      env,
      timeoutMs: opts.timeoutMs,
      signal,
      extraDirs: [...overlayDirs],
    }
    if (typeof log === 'function') log(`$ ${formatCommand(command, args)}`)
    let raw
    try {
      raw = await execImpl(spec)
    } catch (error) {
      raw = { ok: false, code: -1, error: messageOf(error) }
    }
    const result = normalizeExec(raw)
    if (typeof log === 'function') {
      if (result.stdout.trim() !== '') {
        const text = result.stdout.trim()
        log(text.length > 1600 ? text.slice(-1600) : text)
      }
      if (result.stderr.trim() !== '') {
        const text = result.stderr.trim()
        log(text.length > 1000 ? text.slice(-1000) : text)
      }
      if (typeof result.error === 'string' && result.error !== '') log(result.error)
    }
    return result
  }

  function setState(key, patch) {
    const previous = toolStates.get(key) ?? { key }
    const next = { ...previous, ...patch, key, updatedAt: now() }
    if (typeof next.log === 'string' && next.log.length > MAX_STATE_LOG_CHARS) next.log = next.log.slice(-MAX_STATE_LOG_CHARS)
    toolStates.set(key, next)
    return next
  }

  function makeToolContext(job) {
    const ctx = {
      platform: process.platform,
      label: job.waiters.find(waiter => typeof waiter.label === 'string' && waiter.label !== '')?.label,
      providers: [...new Set(job.waiters.flatMap(waiter => waiter.providers ?? []))],
      get signal() { return job.controller.signal },
      get env() { return envWithOverlay() },
      which(command) { return whichIn(command) },
      addPath(dir) {
        if (typeof dir !== 'string' || dir === '') return
        if (!overlayDirs.includes(dir)) overlayDirs.unshift(dir)
      },
      log(message) {
        const text = String(message ?? '').trim()
        if (text === '') return
        job.log += (job.log === '' ? '' : '\n') + text
        if (job.log.length > MAX_LOG_CHARS) job.log = job.log.slice(-MAX_LOG_CHARS)
        setState(job.key, { log: job.log })
      },
      step(label) {
        job.step = String(label ?? '')
        const state = toolStates.get(job.key)?.state
        if (state === 'queued' || state === 'checking' || state === 'asking' || state === 'installing' || state === 'running') {
          setState(job.key, { state: 'installing', step: job.step, log: job.log })
        }
      },
      async exec(command, args = [], opts = {}) {
        return await runExec(command, args, opts, { signal: job.controller.signal, log: message => ctx.log(message) })
      },
    }
    return ctx
  }

  async function probeTool(def, ctx) {
    try {
      return { result: normalizeProbeResult(await def.probe(ctx)) }
    } catch (error) {
      return { threw: true, error }
    }
  }

  function commandOf(def, ctx) {
    if (typeof def.command !== 'function') return ''
    try { return String(def.command(ctx) ?? '') } catch { return '' }
  }

  function cancelled(job) {
    setState(job.key, { state: 'cancelled', step: null, message: '已取消', command: job.command || null, log: job.log })
    return { ok: false, state: 'cancelled', message: '已取消', command: job.command || '' }
  }

  function failed(job, message) {
    setState(job.key, { state: 'failed', step: null, message, command: job.command || null, log: job.log })
    return { ok: false, state: 'failed', message, command: job.command || '' }
  }

  function terminal(job, state, message) {
    setState(job.key, { state, step: null, message, command: job.command || null, log: job.log })
    return { ok: false, state, message, command: job.command || '' }
  }

  function ready(job) {
    setState(job.key, { state: 'ready', step: null, message: null, command: null, log: '' })
    return { ok: true }
  }

  /**
   * Ask a consent question through one of the live waiters. If the asking
   * waiter disappears (its task cancelled) while other waiters are still
   * interested, the next waiter is asked instead.
   */
  async function askDecision(job, ctx, def, command) {
    const tried = new Set()
    for (;;) {
      if (job.controller.signal.aborted) return { action: 'cancelled' }
      const live = job.waiters.filter(waiter => !tried.has(waiter) && waiter.signal?.aborted !== true)
      const asker = live.find(waiter => waiter.agent !== undefined && waiter.agent !== null) ?? live[0]
      if (asker === undefined) return { action: 'cancelled' }
      tried.add(asker)

      const question = typeof def.question === 'function' ? (def.question(ctx) ?? {}) : {}
      const askController = new AbortController()
      const onJobAbort = () => askController.abort()
      job.controller.signal.addEventListener('abort', onJobAbort, { once: true })
      const onAskerAbort = () => askController.abort()
      asker.signal?.addEventListener('abort', onAskerAbort, { once: true })
      let choice
      try {
        choice = await askInstallChoice({
          userQuestions: resolveService(),
          agent: asker.agent,
          signal: askController.signal,
          ...question,
          command,
        })
      } finally {
        job.controller.signal.removeEventListener('abort', onJobAbort)
        asker.signal?.removeEventListener('abort', onAskerAbort)
      }

      if (job.controller.signal.aborted) return { action: 'cancelled' }
      if (asker.signal?.aborted === true && (choice?.unavailable === true || choice?.action === 'manual')) {
        // The asking waiter left while the question was open; ask the next live waiter if any.
        const remaining = job.waiters.some(waiter => !tried.has(waiter) && waiter.signal?.aborted !== true)
        if (remaining) continue
      }
      return choice
    }
  }

  function cleanupWaiters(job) {
    for (const waiter of job.waiters) {
      if (waiter.onAbort !== undefined && waiter.signal !== undefined && waiter.signal !== null) {
        try { waiter.signal.removeEventListener('abort', waiter.onAbort) } catch { /* ignore */ }
      }
    }
  }

  async function runJob(job) {
    const def = job.def
    try {
      if (job.waiters.length === 0) return cancelled(job)
      const ctx = makeToolContext(job)
      job.state = 'checking'
      setState(job.key, { state: 'checking', step: 'checking', message: null, command: null, log: job.log })

      const first = await probeTool(def, ctx)
      if (first.threw === true) return failed(job, `检查 ${def.title} 失败：${messageOf(first.error)}`)
      if (first.result.ok === true) return ready(job)

      job.command = commandOf(def, ctx)

      if (def.managed === false) {
        const detail = typeof first.result.detail === 'string' && first.result.detail !== '' ? `：${first.result.detail}` : ''
        return terminal(job, 'needs-install', `缺少 ${def.title}${detail}。请先安装后重试。`)
      }

      let decision
      if (safeConsent(def.rememberKey)) {
        decision = { action: 'agent', remembered: true, auto: true }
      } else {
        setState(job.key, { state: 'asking', step: 'asking', message: `等待安装 ${def.title} 的授权`, command: job.command, log: job.log })
        decision = await askDecision(job, ctx, def, job.command)
      }
      if (job.controller.signal.aborted || decision.action === 'cancelled') return cancelled(job)
      if (decision.action === 'skip') return terminal(job, 'skipped', `已跳过：未安装 ${def.title}。`)
      if (decision.action !== 'agent') {
        if (typeof decision.custom === 'string' && decision.custom !== '') ctx.log(`user note: ${decision.custom}`)
        return terminal(job, 'needs-install', `请先自行安装 ${def.title}，然后点击「重新检查」。`)
      }
      if (decision.remember === true) await safeRemember(def.rememberKey)

      setState(job.key, { state: 'installing', step: `正在安装 ${def.title}…`, command: job.command, log: job.log })
      ctx.step(`正在安装 ${def.title}…`)

      let installResult
      try {
        installResult = await def.install(ctx)
      } catch (error) {
        installResult = { ok: false, message: messageOf(error) }
      }
      if (job.controller.signal.aborted) return cancelled(job)
      if (installResult !== undefined && installResult !== null && installResult.ok === false) {
        return failed(job, typeof installResult.message === 'string' && installResult.message !== '' ? installResult.message : `安装 ${def.title} 失败。`)
      }
      if (typeof def.afterInstall === 'function') {
        try {
          await def.afterInstall(ctx)
        } catch (error) {
          return failed(job, `安装后检查 ${def.title} 失败：${messageOf(error)}`)
        }
      }
      if (job.controller.signal.aborted) return cancelled(job)

      const second = await probeTool(def, ctx)
      if (second.threw === true) return failed(job, `安装后检查 ${def.title} 失败：${messageOf(second.error)}`)
      if (second.result.ok !== true) {
        const detail = typeof second.result.detail === 'string' && second.result.detail !== '' ? `：${second.result.detail}` : '。请重新打开 DSH 或手动确认安装位置。'
        return failed(job, `安装了 ${def.title} 但仍不可用${detail}`)
      }
      return ready(job)
    } catch (error) {
      const message = messageOf(error)
      if (!job.controller.signal.aborted) warn(`[context-enhance] host tool ${job.key} failed: ${message}`)
      return job.controller.signal.aborted ? cancelled(job) : failed(job, message)
    } finally {
      cleanupWaiters(job)
      if (jobs.get(job.key) === job) jobs.delete(job.key)
    }
  }

  function enqueue(job) {
    const run = tail.then(() => runJob(job))
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  function detachWaiter(job, waiter) {
    const index = job.waiters.indexOf(waiter)
    if (index >= 0) job.waiters.splice(index, 1)
    if (job.waiters.length === 0) {
      try { job.controller.abort() } catch { /* ignore */ }
    }
  }

  function join(key, def, opts) {
    if (opts.signal?.aborted === true) {
      return Promise.resolve({ ok: false, state: 'cancelled', message: '已取消', command: '' })
    }
    let job = jobs.get(key)
    if (job === undefined) {
      job = {
        key,
        def,
        waiters: [],
        controller: new AbortController(),
        log: '',
        step: null,
        command: '',
        state: 'queued',
        promise: null,
      }
      jobs.set(key, job)
      job.promise = enqueue(job)
    }
    const waiter = {
      agent: opts.agent,
      signal: opts.signal,
      label: opts.label,
      providers: providerNamesOf(opts.providers),
      onAbort: undefined,
    }
    job.waiters.push(waiter)
    if (waiter.signal !== undefined && waiter.signal !== null) {
      const onAbort = () => { detachWaiter(job, waiter) }
      waiter.onAbort = onAbort
      waiter.signal.addEventListener('abort', onAbort, { once: true })
    }
    return job.promise
  }

  /**
   * Make sure `key` is available. Every missing prerequisite is asked about at
   * most once, installed at most once, and the same answer/result is shared by
   * all concurrent callers.
   *
   * @returns {Promise<{ ok: true } | { ok: false, state: 'needs-install'|'skipped'|'failed'|'cancelled', message: string, command: string }>}
   */
  async function acquire(key, options = {}) {
    if (disposed) return { ok: false, state: 'cancelled', message: '插件正在卸载', command: '' }
    const opts = options !== null && typeof options === 'object' ? options : {}
    const def = defFor(key)
    if (def === undefined) return { ok: false, state: 'failed', message: `未知的主机工具：${String(key)}`, command: '' }
    if (opts.signal?.aborted === true) return { ok: false, state: 'cancelled', message: '已取消', command: '' }
    for (const required of def.requires ?? []) {
      const result = await acquire(required, opts)
      if (result.ok !== true) return result
    }
    return await join(key, def, opts)
  }

  /** Read-only probes for planning/status; never installs or asks. */
  async function probeAll(keys = []) {
    const out = []
    const seen = new Set()
    for (const key of keys) {
      if (seen.has(key)) continue
      seen.add(key)
      const def = defFor(key)
      if (def === undefined) {
        out.push({ key, ok: false, detail: '未知的主机工具', managed: false, title: String(key), requires: [] })
        continue
      }
      const ctx = {
        platform: process.platform,
        which(command) { return whichIn(command) },
        async exec(command, args = [], opts = {}) { return await runExec(command, args, opts, {}) },
        addPath() {},
        log() {},
        step() {},
        get env() { return envWithOverlay() },
        providers: [],
      }
      const probed = await probeTool(def, ctx)
      const result = probed.threw === true ? { ok: false, detail: messageOf(probed.error) } : probed.result
      out.push({
        key,
        ok: result.ok === true,
        ...(typeof result.detail === 'string' ? { detail: result.detail } : {}),
        managed: def.managed !== false,
        title: def.title,
        requires: [...(def.requires ?? [])],
      })
    }
    return out
  }

  function pathDirs() {
    return [...overlayDirs]
  }

  function states() {
    return [...toolStates.values()].map(entry => ({ ...entry }))
  }

  function shutdown() {
    if (disposed) return
    disposed = true
    for (const job of jobs.values()) {
      try { job.controller.abort() } catch { /* ignore */ }
    }
  }

  return { acquire, probeAll, pathDirs, states, shutdown }
}
