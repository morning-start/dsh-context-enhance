/**
 * Project initialization service behind `/enhance`, the Settings page and the
 * (optional) agent tool.
 *
 * It does not keep task state of its own: every target is a `(provider, root)`
 * gate in the bootstrap runner, shared with the lazy activation path. This
 * module adds:
 *   1. target selection — enabled tools that actually have a project stage,
 *   2. per-provider project root resolution (same rule as the runtime),
 *   3. readiness inspection — artifact probe AND a fresh ledger record
 *      (definition revision + pins) decide `ready`, live tasks decide the rest,
 *   4. starting / joining tasks (retry/refresh), awaiting the terminal state,
 *   5. durable ledger writes when an observed task settles, and the logical
 *      `refresh` semantics (a failed refresh keeps `ready` + warning while the
 *      artifacts are still valid),
 *   6. snapshots for the Settings page (`setups()`).
 *
 * A tool only implements the lifecycle parts it has (`defineToolLifecycle`,
 * carried on `provider.lifecycle` for packs registered through the
 * integration layer); nothing here knows what any concrete provider does.
 */
import { HubError, ErrorCodes } from '../errors.js'
import { rootKey } from '../bootstrap/runner.js'
import { canonicalDir, readSessionCwd } from '../scopes/shared.js'
import { providerRootFor } from '../scopes/root.js'
import { normalizeProbeResult } from './contract.js'
import { createSetupLedger } from './ledger.js'

const ACTIVE_STATES = new Set(['checking', 'asking', 'running'])

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function revisionOf(lifecycle) {
  return lifecycle?.revision === undefined || lifecycle?.revision === null ? '' : String(lifecycle.revision)
}

function samePins(left, right) {
  const a = left ?? {}
  const b = right ?? {}
  const keysA = Object.keys(a).sort()
  const keysB = Object.keys(b).sort()
  if (keysA.length !== keysB.length) return false
  for (let index = 0; index < keysA.length; index += 1) {
    if (keysA[index] !== keysB[index] || a[keysA[index]] !== b[keysB[index]]) return false
  }
  return true
}

/**
 * @param {object} options
 * @param {object} options.ctx Host context (only used to read a session cwd).
 * @param {Array<object>} options.providers Catalog providers.
 * @param {object} options.bootstrap Runner from createBootstrap().
 * @param {(id: string) => boolean} [options.isEnabled] Provider switch reader.
 * @param {(provider: object) => object|undefined} [options.lifecycleOf]
 * @param {object} [options.getStorage] returns ctx.get('storageDomain') (host wires it)
 * @param {object} [options.setupDomain] domain spec from defineDomain(...) (host builds it)
 * @param {() => number} [options.now]
 * @param {(...args: unknown[]) => void} [options.warn]
 */
export function createLifecycleService({
  ctx,
  providers,
  bootstrap,
  isEnabled = () => false,
  lifecycleOf = provider => provider?.lifecycle,
  getStorage,
  setupDomain,
  now = () => Date.now(),
  warn = () => {},
  initConcurrency = 2,
}) {
  const enabledOf = id => isEnabled(id) === true
  const providerOf = id => providers.find(provider => provider.id === id)
  const displayName = provider => {
    const name = provider?.name
    if (typeof name === 'string' && name !== '') return name
    if (name !== null && typeof name === 'object') return name.zh ?? name.en ?? provider.id
    return provider?.id ?? 'unknown'
  }

  let storage
  try { storage = typeof getStorage === 'function' ? getStorage() : undefined } catch { storage = undefined }
  const ledger = createSetupLedger({ storage, spec: setupDomain, warn, now })
  const ledgerReady = ledger.open()
  /** gate.settled promises whose outcome was already observed (ledger written once). */
  const observed = new WeakSet()

  function readCwd(agent) {
    if (agent === undefined || agent === null) return undefined
    return readSessionCwd(ctx, agent)
  }

  function recordAt(providerId, root) {
    let list = []
    try { list = typeof bootstrap.roots === 'function' ? bootstrap.roots(providerId) : [] } catch (error) {
      warn(`[context-enhance] could not list init records for ${providerId}: ${messageOf(error)}`)
      return undefined
    }
    const key = rootKey(root)
    return list.find(entry => rootKey(entry.root) === key)
  }

  function probeOf(target) {
    const lifecycle = target.lifecycle
    if (typeof lifecycle.probe !== 'function') return { ok: true }
    try {
      return normalizeProbeResult(lifecycle.probe({ root: target.root, provider: target.provider }))
    } catch (error) {
      return { ok: false, detail: messageOf(error) }
    }
  }

  function recordMatches(lifecycle, record) {
    if (record === undefined || record === null) return false
    if (record.state !== 'ready') return false
    if (record.definitionRevision !== revisionOf(lifecycle)) return false
    return samePins(record.pins, lifecycle.pins)
  }

  /**
   * Combine the live task (if any), the artifact probe and the ledger into one
   * user-facing view. A failed *refresh* of valid artifacts stays `ready` with
   * a warning; a failed first setup is `failed`.
   */
  function inspectTarget(target) {
    const task = recordAt(target.providerId, target.root)
    const probe = probeOf(target)
    const stored = ledger.get(target.providerId, target.root)
    const fresh = probe.ok === true && recordMatches(target.lifecycle, stored)

    if (task !== undefined && ACTIVE_STATES.has(task.state)) {
      if (task.mode === 'refresh' && fresh) {
        return {
          state: 'ready', refreshing: true, step: task.step ?? 'running',
          message: null, command: task.command ?? null, updatedAt: task.updatedAt ?? null,
          warning: stored.warning || null,
        }
      }
      return {
        state: task.state, step: task.step ?? task.state, message: task.message ?? null,
        command: task.command ?? null, updatedAt: task.updatedAt ?? null,
      }
    }

    if (task !== undefined && task.state === 'ready') {
      if (probe.ok !== true) {
        // The recipe finished earlier, but the artifacts are gone now: the
        // project is no longer initialized even though the in-process record
        // still says ready.
        return {
          state: 'pending', step: 'pending',
          message: typeof probe.detail === 'string' && probe.detail !== '' ? `产物检查失败：${probe.detail}` : null,
          command: null, updatedAt: task.updatedAt ?? null,
        }
      }
      return {
        state: 'ready', step: 'ready', message: null, command: null,
        updatedAt: task.updatedAt ?? null,
        warning: stored?.state === 'ready' && stored.warning !== '' ? stored.warning : null,
      }
    }

    if (fresh) {
      const warning = task !== undefined && !['ready', 'cancelled'].includes(task.state)
        ? (task.message || stored.warning || null)
        : (stored.warning || null)
      return {
        state: 'ready', step: 'ready', message: null, command: null,
        updatedAt: task?.updatedAt ?? stored.checkedAt ?? null, warning,
      }
    }

    if (task !== undefined) {
      return {
        state: task.state, step: task.step ?? task.state, message: task.message ?? null,
        command: task.command ?? null, updatedAt: task.updatedAt ?? null,
      }
    }

    return {
      state: 'pending', step: 'pending',
      message: stored?.message || null, command: stored?.command || null,
      updatedAt: stored?.checkedAt ?? null,
      lastError: stored?.lastError || null,
    }
  }

  function resultOf(target, viewed, extra = {}) {
    return {
      providerId: target.providerId,
      name: target.name,
      root: target.root,
      state: viewed.state,
      step: viewed.step ?? viewed.state,
      message: viewed.message ?? null,
      command: viewed.command ?? null,
      updatedAt: viewed.updatedAt ?? null,
      ...(viewed.warning ? { warning: viewed.warning } : {}),
      ...(viewed.refreshing === true ? { refreshing: true } : {}),
      ...(viewed.lastError ? { lastError: viewed.lastError } : {}),
      ...extra,
    }
  }

  function observe(target, gate) {
    if (gate === undefined || gate === null || gate.settled === undefined || gate.settled === null) return
    if (typeof gate.settled.then !== 'function') return
    if (observed.has(gate.settled)) return
    observed.add(gate.settled)
    void gate.settled.then(finalState => {
      void persistOutcome(target, finalState, gate).catch(error => warn(`[context-enhance] could not record setup outcome: ${messageOf(error)}`))
    })
  }

  async function persistOutcome(target, finalState, gate) {
    const lifecycle = target.lifecycle
    const task = recordAt(target.providerId, target.root)
    const mode = typeof gate.mode === 'string' ? gate.mode : task?.mode
    if (finalState === 'cancelled') return // a cancelled refresh keeps the stored ready record; a first setup stays pending/unrecorded

    const base = {
      providerId: target.providerId,
      root: target.root,
      definitionRevision: revisionOf(lifecycle),
      pins: { ...(lifecycle.pins ?? {}) },
      checkedAt: now(),
    }

    if (finalState === 'ready') {
      await ledger.put(target.providerId, target.root, {
        ...base, state: 'ready', readyAt: now(), message: '', command: '', lastError: '', warning: '',
      })
      return
    }

    const stored = ledger.get(target.providerId, target.root)
    if (mode === 'refresh' && stored !== undefined && recordMatches(lifecycle, stored) && probeOf(target).ok === true) {
      // Refresh of valid artifacts failed: stay ready, keep the previous record, add a warning.
      await ledger.put(target.providerId, target.root, {
        ...stored,
        checkedAt: now(),
        warning: task?.message || `刷新未完成（${finalState}）`,
        lastError: task?.message ?? '',
        command: task?.command ?? '',
        message: '',
      })
      return
    }

    await ledger.put(target.providerId, target.root, {
      ...base, state: 'pending', readyAt: 0,
      message: task?.message ?? '', command: task?.command ?? '', lastError: task?.message ?? '', warning: '',
    })
  }

  /**
   * Work out the targets of one operation. Read-only: no runner call here.
   * Throws HubError with a user-facing message for invalid selections or a
   * missing cwd.
   */
  function resolveTargets(options = {}, { forStatus = false } = {}) {
    const { agent, root, providerIds } = options ?? {}
    const cwd = readCwd(agent)
    const explicit = Array.isArray(providerIds) && providerIds.length > 0

    let candidates = []
    if (explicit) {
      const seen = new Set()
      for (const id of providerIds) {
        if (typeof id !== 'string' || id === '') {
          throw new HubError(ErrorCodes.INVALID_PROVIDER, 'Provider id 必须是非空字符串', 400)
        }
        if (seen.has(id)) continue
        seen.add(id)
        const provider = providerOf(id)
        if (provider === undefined) throw new HubError(ErrorCodes.UNKNOWN_PROVIDER, `未知的 provider：${id}`, 404)
        candidates.push(provider)
      }
    } else {
      candidates = providers.filter(provider => enabledOf(provider.id))
    }

    const targets = []
    const noSetup = []
    for (const provider of candidates) {
      const lifecycle = lifecycleOf(provider)
      if (!explicit && !enabledOf(provider.id)) continue
      if (!forStatus && !enabledOf(provider.id)) {
        throw new HubError(ErrorCodes.NOT_ENABLED, `provider「${displayName(provider)}」尚未开启`, 400)
      }
      if (lifecycle === undefined || lifecycle.hasProject !== true) {
        if (explicit && !forStatus) {
          throw new HubError(ErrorCodes.NOT_INITIALIZABLE, `provider「${displayName(provider)}」没有项目初始化阶段`, 400)
        }
        noSetup.push({
          providerId: provider.id,
          name: displayName(provider),
          enabled: enabledOf(provider.id),
          requires: lifecycle?.requires ?? [],
        })
        continue
      }

      let targetRoot
      if (typeof root === 'string' && root !== '') {
        targetRoot = canonicalDir(root)
      } else {
        if (cwd === undefined) {
          throw new HubError(ErrorCodes.NO_WORKDIR, '当前会话没有工作目录，无法确定要初始化哪个项目', 400)
        }
        targetRoot = providerRootFor(provider, cwd)
      }
      if (targetRoot === undefined) {
        throw new HubError(ErrorCodes.NO_WORKDIR, `无法为「${displayName(provider)}」解析项目目录`, 400)
      }
      targets.push({
        provider,
        providerId: provider.id,
        name: displayName(provider),
        root: targetRoot,
        lifecycle,
      })
    }

    return {
      cwd,
      root: typeof root === 'string' && root !== '' ? canonicalDir(root) : (cwd === undefined ? undefined : cwd),
      targets,
      noSetup,
    }
  }

  /**
   * Initialize every selected enabled tool for the current project. Already
   * ready targets are reused unless `refresh` is true; failed/skipped/
   * needs-install targets are retried because this is an explicit intent.
   *
   * A small worker pool (default 2) starts targets concurrently. Host tool
   * asks/installs are already single-flight and serialised by HostToolManager,
   * so two projects sharing a missing uv raise one question and install once.
   */
  async function init({ agent, root, providerIds, refresh = false } = {}) {
    const resolved = resolveTargets({ agent, root, providerIds })
    const targets = resolved.targets
    const results = new Array(targets.length)

    async function processTarget(target) {
      const before = inspectTarget(target)
      if (before.state === 'ready' && before.refreshing !== true && refresh !== true) {
        return resultOf(target, before, { reused: true })
      }
      const currentTask = recordAt(target.providerId, target.root)
      // The runner may still hold an in-process `ready` record whose artifacts
      // are gone (or whose revision changed): force a refresh in that case.
      const staleReady = currentTask !== undefined && currentTask.state === 'ready' && before.state !== 'ready'
      const gate = bootstrap.ensure(
        target.provider,
        target.root,
        agent,
        refresh === true || staleReady ? { refresh: true } : { retry: true },
      )
      if (gate === undefined) {
        return resultOf(target, before, { state: 'failed', message: '初始化没有启动（生命周期定义缺失或已关闭）' })
      }
      observe(target, gate)
      const finalState = await gate.settled
      let after = inspectTarget(target)
      if (finalState === 'cancelled') after = { ...after, state: 'cancelled', step: 'cancelled', message: null, command: null }
      return resultOf(target, after)
    }

    const workers = Math.max(1, Math.min(Number.isInteger(initConcurrency) && initConcurrency > 0 ? initConcurrency : 2, targets.length || 1))
    let next = 0
    await Promise.all(new Array(workers).fill(null).map(async () => {
      for (;;) {
        const index = next
        next += 1
        if (index >= targets.length) return
        const target = targets[index]
        try {
          results[index] = await processTarget(target)
        } catch (error) {
          results[index] = resultOf(target, { state: 'failed', step: 'failed', message: messageOf(error) })
        }
      }
    }))

    return { cwd: resolved.cwd, root: resolved.root, results, noSetup: resolved.noSetup }
  }

  /** Retry non-ready targets of the current project (an alias of init without refresh). */
  async function retry(options = {}) {
    return await init({ ...options, refresh: false })
  }

  /**
   * Start (or join) the same work as `init`, but return immediately with a
   * snapshot instead of waiting for terminal states. Used by `POST /init` from
   * the Settings page, where the UI polls `state` while tasks run in the
   * background. `/enhance init` keeps awaiting `init()` so the command can
   * print a final summary.
   */
  function start({ agent, root, providerIds, refresh = false } = {}) {
    const resolved = resolveTargets({ agent, root, providerIds })
    for (const target of resolved.targets) {
      const before = inspectTarget(target)
      if (before.state === 'ready' && before.refreshing !== true && refresh !== true) continue
      const currentTask = recordAt(target.providerId, target.root)
      const staleReady = currentTask !== undefined && currentTask.state === 'ready' && before.state !== 'ready'
      const gate = bootstrap.ensure(
        target.provider,
        target.root,
        agent,
        refresh === true || staleReady ? { refresh: true } : { retry: true },
      )
      if (gate !== undefined) observe(target, gate)
    }
    return {
      cwd: resolved.cwd,
      root: resolved.root,
      results: resolved.targets.map(target => resultOf(target, inspectTarget(target))),
      noSetup: resolved.noSetup,
    }
  }

  /** Read-only status snapshot: never starts a task. */
  function status({ agent, root, providerIds } = {}) {
    const resolved = resolveTargets({ agent, root, providerIds }, { forStatus: true })
    const results = resolved.targets.map(target => {
      const viewed = inspectTarget(target)
      if (!enabledOf(target.providerId)) return { ...resultOf(target, viewed), state: 'disabled' }
      return resultOf(target, viewed)
    })
    return { cwd: resolved.cwd, root: resolved.root, results, noSetup: resolved.noSetup }
  }

  /** Abort in-flight tasks for the selected targets. Returns what was cancelled. */
  function cancel({ agent, root, providerIds } = {}) {
    const resolved = resolveTargets({ agent, root, providerIds })
    const cancelled = []
    for (const target of resolved.targets) {
      const record = recordAt(target.providerId, target.root)
      if (record === undefined || !ACTIVE_STATES.has(record.state)) continue
      try {
        bootstrap.cancel(target.providerId, target.root)
        cancelled.push({ providerId: target.providerId, name: target.name, root: target.root })
      } catch (error) {
        warn(`[context-enhance] could not cancel ${target.providerId}: ${messageOf(error)}`)
      }
    }
    return { cwd: resolved.cwd, root: resolved.root, cancelled, results: [], noSetup: [] }
  }

  /**
   * Runtime-facing gate for `(provider, root)` (called by host.ensureBootstrap
   * from the scope strategies). If the ledger+probe say the project is already
   * initialized, a synthetic ready gate is returned without starting a task;
   * otherwise the runner's single-flight task is joined and observed.
   */
  function ensure(provider, root, agent) {
    const lifecycle = lifecycleOf(provider)
    if (lifecycle === undefined || lifecycle.hasProject !== true) {
      // No project stage (a runtime-only tool, or an external pack without
      // per-project work): there is nothing to wait for.
      return {
        providerId: provider.id,
        root,
        gated: false,
        get state() { return 'ready' },
        settled: Promise.resolve('ready'),
      }
    }
    const target = { provider, providerId: provider.id, name: displayName(provider), root, lifecycle }
    const task = recordAt(provider.id, root)
    const viewed = inspectTarget(target)

    if (viewed.state === 'ready' && viewed.refreshing !== true) {
      // The gate is ready. Refresh-due bookkeeping stays with the runner only
      // when it still has a ready record in this process; after a restart the
      // ledger says ready, so do not re-run a recipe just to refresh.
      if (task === undefined || task.state !== 'ready') return readyGate(target)
      const gate = bootstrap.ensure(provider, root, agent)
      if (gate !== undefined && gate.state !== 'ready') observe(target, gate)
      return gate
    }

    const currentTask = task
    const staleReady = currentTask !== undefined && currentTask.state === 'ready' && viewed.state !== 'ready'
    const gate = bootstrap.ensure(provider, root, agent, staleReady ? { refresh: true } : undefined)
    if (gate !== undefined) observe(target, gate)
    return gate
  }

  function readyGate(target) {
    return {
      providerId: target.providerId,
      root: target.root,
      gated: target.lifecycle.gated === true,
      get state() { return 'ready' },
      settled: Promise.resolve('ready'),
    }
  }

  /** Known project roots for a provider: ledger records + live task roots. */
  function knownRoots(providerId) {
    const seen = new Set()
    const roots = []
    for (const record of ledger.records()) {
      if (record.providerId !== providerId) continue
      const key = rootKey(record.root)
      if (seen.has(key)) continue
      seen.add(key)
      roots.push(record.root)
    }
    let list = []
    try { list = typeof bootstrap.roots === 'function' ? bootstrap.roots(providerId) : [] } catch { list = [] }
    for (const item of list) {
      const key = rootKey(item.root)
      if (seen.has(key)) continue
      seen.add(key)
      roots.push(item.root)
    }
    return roots
  }

  /**
   * Every enabled project with a setup state, for the Settings page (`setups`
   * array) and the per-provider aggregate. Read-only.
   */
  function setups({ enabledOnly = true } = {}) {
    const entries = new Map()
    for (const record of ledger.records()) {
      entries.set(`${record.providerId}\0${rootKey(record.root)}`, { providerId: record.providerId, root: record.root })
    }
    for (const provider of providers) {
      let list = []
      try { list = typeof bootstrap.roots === 'function' ? bootstrap.roots(provider.id) : [] } catch { list = [] }
      for (const item of list) entries.set(`${provider.id}\0${rootKey(item.root)}`, { providerId: provider.id, root: item.root })
    }
    const out = []
    for (const entry of entries.values()) {
      const provider = providerOf(entry.providerId)
      if (provider === undefined) continue
      if (enabledOnly && !enabledOf(provider.id)) continue
      const lifecycle = lifecycleOf(provider)
      if (lifecycle === undefined || lifecycle.hasProject !== true) continue
      const target = { provider, providerId: provider.id, name: displayName(provider), root: entry.root, lifecycle }
      const viewed = inspectTarget(target)
      const result = resultOf(target, viewed)
      const task = recordAt(provider.id, entry.root)
      if (task !== undefined) {
        if (typeof task.log === 'string' && task.log !== '') result.log = task.log
        if (typeof task.mode === 'string') result.mode = task.mode
      }
      out.push(result)
    }
    out.sort((a, b) => a.root.localeCompare(b.root) || a.name.localeCompare(b.name))
    return out
  }

  function hydrate() {
    return ledgerReady
  }

  /** The host may find the storageDomain service after the plugin activated. */
  async function attachStorage(storageFacility) {
    return await ledger.attach(storageFacility)
  }

  function storageMode() {
    return ledger.storageMode()
  }

  async function close() {
    await ledger.close()
  }

  return {
    plan: options => resolveTargets(options ?? {}),
    init,
    retry,
    start,
    status,
    cancel,
    ensure,
    setups,
    knownRoots,
    hydrate,
    attachStorage,
    storageMode,
    close,
    ledger,
  }
}
