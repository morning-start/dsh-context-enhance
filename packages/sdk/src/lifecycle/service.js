/**
 * Project initialization service behind `/enhance` (and later the settings
 * page / an agent tool).
 *
 * It does not keep task state of its own: every target is a `(provider, root)`
 * gate in the bootstrap runner, shared with the lazy activation path. This
 * module only:
 *   1. decides which tools participate (enabled, only the ones with a project
 *      stage — tools that have only machine/runtime parts are reported, not
 *      initialized),
 *   2. resolves each provider's project root with the same rule the runtime
 *      strategies use,
 *   3. starts or joins the corresponding runner task (explicit retry / refresh),
 *   4. waits for the terminal state and returns a compact per-tool summary.
 *
 * A tool only implements the lifecycle parts it has
 * (`src/lifecycle/tools/*.js` via `defineToolLifecycle`); nothing here knows
 * what CodeGraph, Serena or Sidegraph do.
 */
import { HubError } from '../errors.js'
import { rootKey } from '../bootstrap/runner.js'
import { canonicalDir, readSessionCwd } from '../scopes/shared.js'
import { providerRootFor } from '../scopes/root.js'
import { toolLifecycleOf } from './tools/index.js'

const ACTIVE_STATES = new Set(['checking', 'asking', 'running'])

/**
 * @param {object} options
 * @param {object} options.ctx Host context (only used to read a session cwd).
 * @param {Array<object>} options.providers Catalog providers.
 * @param {object} options.bootstrap Runner from createBootstrap().
 * @param {(id: string) => boolean} [options.isEnabled] Provider switch reader.
 * @param {(provider: object) => object|undefined} [options.lifecycleOf]
 * @param {(...args: unknown[]) => void} [options.warn]
 */
export function createLifecycleService({
  ctx,
  providers,
  bootstrap,
  isEnabled = () => false,
  lifecycleOf = toolLifecycleOf,
  warn = () => {},
}) {
  const enabledOf = id => isEnabled(id) === true
  const providerOf = id => providers.find(provider => provider.id === id)
  const displayName = provider => {
    const name = provider?.name
    if (typeof name === 'string' && name !== '') return name
    if (name !== null && typeof name === 'object') return name.zh ?? name.en ?? provider.id
    return provider?.id ?? 'unknown'
  }

  function readCwd(agent) {
    if (agent === undefined || agent === null) return undefined
    return readSessionCwd(ctx, agent)
  }

  function recordAt(providerId, root) {
    let list = []
    try { list = typeof bootstrap.roots === 'function' ? bootstrap.roots(providerId) : [] } catch (error) {
      warn(`[context-enhance] could not list init records for ${providerId}: ${String(error?.message ?? error)}`)
      return undefined
    }
    const key = rootKey(root)
    return list.find(entry => rootKey(entry.root) === key)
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
          throw new HubError('INVALID_PROVIDER', 'Provider id 必须是非空字符串', 400)
        }
        if (seen.has(id)) continue
        seen.add(id)
        const provider = providerOf(id)
        if (provider === undefined) throw new HubError('UNKNOWN_PROVIDER', `未知的 provider：${id}`, 404)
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
        throw new HubError('NOT_ENABLED', `provider「${displayName(provider)}」尚未开启`, 400)
      }
      if (lifecycle === undefined || lifecycle.hasProject !== true) {
        if (explicit && !forStatus) {
          throw new HubError('NOT_INITIALIZABLE', `provider「${displayName(provider)}」没有项目初始化阶段`, 400)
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
          throw new HubError('NO_WORKDIR', '当前会话没有工作目录，无法确定要初始化哪个项目', 400)
        }
        targetRoot = providerRootFor(provider, cwd)
      }
      if (targetRoot === undefined) {
        throw new HubError('NO_WORKDIR', `无法为「${displayName(provider)}」解析项目目录`, 400)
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

  function summaryOf(target, record, fallbackState) {
    const state = fallbackState ?? record?.state ?? 'pending'
    return {
      providerId: target.providerId,
      name: target.name,
      root: target.root,
      state,
      step: record?.step ?? state,
      message: record?.message ?? null,
      command: record?.command ?? null,
      updatedAt: record?.updatedAt ?? null,
    }
  }

  /**
   * Initialize every selected enabled tool for the current project. Already
   * ready targets are reused unless `refresh` is true; failed/skipped/
   * needs-install targets are retried because this is an explicit intent.
   *
   * Phase 1 runs targets one at a time: without a shared HostToolManager two
   * providers that both lack uv would otherwise raise two consent questions at
   * once. Parallel project lanes and once-per-tool installation arrive with
   * the tool manager (see docs/LIFECYCLE.md, phase 2); this loop only changes
   * the order, not the single-flight task registry.
   */
  async function init({ agent, root, providerIds, refresh = false } = {}) {
    const resolved = resolveTargets({ agent, root, providerIds })
    const results = []
    for (const target of resolved.targets) {
      const record = recordAt(target.providerId, target.root)
      const ready = record?.state === 'ready'
      if (ready && refresh !== true) {
        results.push({ ...summaryOf(target, record), reused: true })
        continue
      }
      const gate = bootstrap.ensure(
        target.provider,
        target.root,
        agent,
        refresh === true ? { refresh: true } : { retry: true },
      )
      if (gate === undefined) {
        results.push(summaryOf(target, record, 'failed'))
        continue
      }
      const finalState = await gate.settled
      const settled = recordAt(target.providerId, target.root)
      results.push(summaryOf(target, settled, finalState))
    }
    return { cwd: resolved.cwd, root: resolved.root, results, noSetup: resolved.noSetup }
  }

  /** Retry non-ready targets of the current project (an alias of init without refresh). */
  async function retry(options = {}) {
    return await init({ ...options, refresh: false })
  }

  /** Read-only status snapshot: never starts a task. */
  function status({ agent, root, providerIds } = {}) {
    const resolved = resolveTargets({ agent, root, providerIds }, { forStatus: true })
    const results = resolved.targets.map(target => {
      const record = recordAt(target.providerId, target.root)
      const enabled = enabledOf(target.providerId)
      if (!enabled) return { ...summaryOf(target, record), state: 'disabled', message: record?.message ?? null }
      return summaryOf(target, record, record?.state ?? 'pending')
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
        warn(`[context-enhance] could not cancel ${target.providerId}: ${String(error?.message ?? error)}`)
      }
    }
    return { cwd: resolved.cwd, root: resolved.root, cancelled, results: [], noSetup: [] }
  }

  return { plan: options => resolveTargets(options ?? {}), init, retry, status, cancel }
}
