/**
 * Runtime of the Context Enhance hub.
 *
 * Providers are data (see providers/<id>/provider.json). What differs between
 * providers is their loading strategy, selected by `scope`:
 *
 *  - `global`  (src/host/scopes/global.js): one host-wide MCP instance, shared
 *    by every session; starts on the first model turn and idles out later.
 *  - `project` (src/host/scopes/project.js): one MCP instance per canonical
 *    project root, shared by sessions in that root, with agent-scoped skills
 *    and per-agent tool visibility.
 *
 * The hub itself knows nothing about a particular scope. It creates the
 * registered strategies, routes lifecycle events to them, and merges each
 * strategy's view (including its localized card labels) into the provider
 * state. A new loading policy is a new strategy module + registry entry; a new
 * provider only needs a manifest with an existing `scope`.
 */
import { HubError } from './errors.js'
import { defaultScopeDefinitions, resolveScope } from './scopes/index.js'
import { DEFAULT_IDLE_TTL_MS, buildMcpEntry, messageOf } from './scopes/shared.js'

export const ROW_ID = 'dsh-context-enhance'
export { HubError }

/** Volatile references expose get(); plain values (tests, older hosts) pass through. */
function readRef(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

/**
 * @param {object} options
 * @param {object} options.ctx Host plugin context (skills + mcpManager injected).
 * @param {object} options.config Validated Config (volatile `enabled`).
 * @param {Array<object>} options.providers Catalog providers.
 * @param {Array<object>} [options.problems] Catalog entries that failed to load.
 * @param {string} [options.version] Hub package version.
 * @param {number} [options.idleTtlMs] Override idle reclamation time (tests).
 * @param {(ctx: object, key: object) => { ctx: object, dispose: () => Promise<void> | void }} options.createScope
 *   DSH's scoped-context minter (`createScope` from @deepseek-ai/dsh-scope).
 * @param {Array<{id: string, create: Function}>} [options.scopeDefinitions]
 *   Loading strategies available to this hub. Defaults to the built-ins.
 */
export function createHub({
  ctx,
  config,
  providers,
  problems = [],
  version = '0.0.0',
  idleTtlMs = DEFAULT_IDLE_TTL_MS,
  createScope,
  scopeDefinitions = defaultScopeDefinitions,
}) {
  /** Live agents and the scoped context created for them. */
  const agents = new Map()

  let closed = false
  let chain = Promise.resolve()

  function warn(...args) {
    try {
      if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(...args)
      else console.warn(...args)
    } catch { /* logging must never break a toggle */ }
  }

  const enabledOf = id => readRef(config.enabled)?.[id] === true
  const providerOf = id => providers.find(provider => provider.id === id)

  /** Names of the tools currently visible from the global (unscoped) tool registry. */
  function toolNames() {
    try {
      const tools = ctx.get('tools')
      if (tools === undefined || tools === null || typeof tools.getAll !== 'function') return []
      return tools.getAll().map(tool => tool?.name).filter(name => typeof name === 'string')
    } catch {
      return []
    }
  }

  /**
   * A registration scope keyed by the agent object: registrations made through
   * this context land in that agent's layer. Strategies own their registrations'
   * lifetime; the hub owns this scope and disposes it when the agent goes away.
   */
  function agentStateOf(agent) {
    let state = agents.get(agent)
    if (state === undefined) {
      state = {
        agent,
        scope: typeof createScope === 'function' ? createScope(ctx, agent) : undefined,
      }
      agents.set(agent, state)
    }
    return state
  }

  // ---------------------------------------------------------- loading scopes

  const definitions = [...scopeDefinitions]
  const knownScopes = new Map(definitions.map(definition => [definition.id, definition]))
  providers = providers.map(provider => {
    const scope = resolveScope(provider.scope, provider.id, definitions)
    if (!knownScopes.has(scope)) throw new Error(`provider "${provider.id}" uses unregistered scope "${scope}"`)
    return scope === provider.scope ? provider : { ...provider, scope }
  })

  const host = {
    ctx,
    idleTtlMs,
    enabledOf,
    warn,
    toolNames,
    buildEntry: buildMcpEntry,
    agentState: agent => agents.get(agent),
  }

  /** scope id -> strategy instance (see src/host/scopes/index.js for the contract). */
  const strategies = new Map()
  for (const definition of definitions) {
    if (typeof definition.create !== 'function') {
      throw new Error(`scope "${definition.id}" has no strategy factory`)
    }
    const strategy = definition.create({
      host,
      providers: providers.filter(provider => provider.scope === definition.id),
    })
    if (strategy === null || typeof strategy !== 'object' || typeof strategy.view !== 'function') {
      throw new Error(`scope "${definition.id}" factory did not return a strategy with view()`)
    }
    strategies.set(definition.id, strategy)
  }

  function strategyFor(provider) {
    return strategies.get(provider.scope)
  }

  // ------------------------------------------------------------- lifecycle

  function handleAgentCreated(agent) {
    if (closed || agent === undefined || agent === null) return
    // Create state only. Processes are lazy: they start on agent/inbox/claimed
    // or the fallback agent/pre-step when this session actually takes a turn.
    const state = agentStateOf(agent)
    for (const strategy of strategies.values()) {
      try { strategy.onAgentCreated?.(agent, state) } catch (error) { warn(`[context-enhance] ${strategy.scope} agent/created handler failed: ${messageOf(error)}`) }
    }
  }

  /** The session is about to run a model step: let each scope start/reuse what it needs. */
  function activateAgent(agent) {
    if (closed || agent === undefined || agent === null) return
    const state = agentStateOf(agent)
    for (const strategy of strategies.values()) {
      try {
        strategy.activate(agent, state)
      } catch (error) {
        warn(`[context-enhance] ${strategy.scope} activation failed: ${messageOf(error)}`)
      }
    }
  }

  function handleAgentDisposed(agent) {
    if (agent === undefined || agent === null) return
    const state = agents.get(agent)
    for (const strategy of strategies.values()) {
      try { strategy.onAgentDisposed?.(agent, state) } catch (error) { warn(`[context-enhance] ${strategy.scope} agent/disposed handler failed: ${messageOf(error)}`) }
    }
    if (state === undefined) return
    agents.delete(agent)
    if (state.scope !== undefined) {
      void Promise.resolve(state.scope.dispose()).catch(error => { warn(`[context-enhance] agent scope disposal failed: ${messageOf(error)}`) })
    }
  }

  /** Register sessions that already existed when the plugin started or reloaded. */
  function syncAgentsFromService() {
    if (closed) return
    let service
    try { service = ctx.get('agents') } catch { service = undefined }
    if (service === undefined || service === null || typeof service.list !== 'function') return
    let live = []
    try { live = service.list() } catch { live = [] }
    for (const agent of live) {
      if (agent !== undefined && agent !== null && !agents.has(agent)) handleAgentCreated(agent)
    }
  }

  async function reconcileOnce() {
    if (closed) return
    syncAgentsFromService()
    if (closed) return
    for (const strategy of strategies.values()) {
      await strategy.reconcile()
      if (closed) return
    }
  }

  /** Serialize every reconciliation; return a promise for this turn's pass. */
  function reconcile() {
    if (closed) return Promise.resolve()
    const run = chain.then(() => reconcileOnce())
    chain = run.catch(error => { warn(`[context-enhance] reconcile failed: ${messageOf(error)}`) })
    return run
  }

  // ------------------------------------------------------------------ views

  function providerBase(provider) {
    const strategy = strategyFor(provider)
    return {
      id: provider.id,
      scope: provider.scope,
      name: provider.name,
      description: provider.description,
      homepage: provider.homepage ?? null,
      upstreamVersion: provider.upstreamVersion ?? null,
      requirements: provider.requirements ?? null,
      skills: provider.skills.map(skill => ({ name: skill.name, description: skill.description })),
      enabled: enabledOf(provider.id),
      phase: 'off',
      toolCount: null,
      message: null,
      warnings: [],
      // Badge + loading copy are owned by the scope strategy, so a new loading
      // mode (or a provider using it) gets its labels without Client edits.
      presentation: strategy.presentation ?? null,
    }
  }

  function state() {
    const defaultCwd = process.cwd()
    let list = []
    try { list = ctx.mcpManager.list() } catch (error) { warn(`[context-enhance] could not list MCP servers: ${messageOf(error)}`) }
    const byName = new Map(list.map(entry => [entry.name, entry]))
    const tools = toolNames()
    let settingsWritable = false
    try {
      const settings = ctx.get('settings')
      settingsWritable = settings !== undefined && settings !== null && typeof settings.update === 'function'
    } catch { settingsWritable = false }
    return {
      rowId: ROW_ID,
      version,
      defaultCwd,
      settingsWritable,
      providers: providers.map(provider => ({
        ...providerBase(provider),
        ...strategyFor(provider).view(provider, { byName, tools }),
      })),
      problems: problems.map(problem => ({ id: problem.id, message: problem.message })),
    }
  }

  // --------------------------------------------------------------- commands

  function requireSettings() {
    let settings
    try { settings = ctx.get('settings') } catch { settings = undefined }
    if (settings === undefined || settings === null || typeof settings.update !== 'function') {
      throw new HubError('SETTINGS_UNAVAILABLE', '当前宿主没有可用的设置服务，无法保存', 503)
    }
    return settings
  }

  function requireProvider(id) {
    if (typeof id !== 'string' || id === '') throw new HubError('INVALID_PROVIDER', '缺少 provider id', 400)
    const provider = providerOf(id)
    if (provider === undefined) throw new HubError('UNKNOWN_PROVIDER', `未知的 provider：${id}`, 404)
    return provider
  }

  async function setEnabled(id, enabled) {
    requireProvider(id)
    if (typeof enabled !== 'boolean') throw new HubError('INVALID_ENABLED', 'enabled 必须是布尔值', 400)
    const settings = requireSettings()
    try {
      await settings.update(ROW_ID, { enabled: { [id]: enabled } })
    } catch (error) {
      throw new HubError('WRITE_FAILED', `保存失败：${messageOf(error)}`, 500)
    }
    await reconcile()
    return state()
  }

  async function retry(id) {
    const provider = requireProvider(id)
    if (!enabledOf(id)) throw new HubError('NOT_ENABLED', '该 provider 尚未开启', 400)
    try {
      await strategyFor(provider).retry(provider)
    } catch (error) {
      if (error instanceof HubError) throw error
      throw new HubError('RETRY_FAILED', `重试失败：${messageOf(error)}`, 500)
    }
    return state()
  }

  async function shutdown() {
    for (const strategy of strategies.values()) {
      try { await strategy.shutdown() } catch (error) { warn(`[context-enhance] ${strategy.scope} shutdown failed: ${messageOf(error)}`) }
    }
    for (const state of [...agents.values()]) {
      if (state.scope !== undefined) {
        try { await state.scope.dispose() } catch { /* ignore */ }
      }
    }
    agents.clear()
  }

  function start() {
    ctx.on('loader/volatile-update', () => { void reconcile() })
    ctx.on('agent/created', ({ agent }) => {
      try { handleAgentCreated(agent) } catch (error) { warn(`[context-enhance] agent/created handler failed: ${messageOf(error)}`) }
    })
    ctx.on('agent/disposed', ({ agent }) => {
      try { handleAgentDisposed(agent) } catch (error) { warn(`[context-enhance] agent/disposed handler failed: ${messageOf(error)}`) }
    })
    ctx.on('agent/inbox/claimed', ({ agent }) => {
      try { activateAgent(agent) } catch (error) { warn(`[context-enhance] agent/inbox/claimed handler failed: ${messageOf(error)}`) }
    })
    ctx.on('agent/pre-step', async (payload, next) => {
      try {
        if (!closed && payload && payload.agent) activateAgent(payload.agent)
      } catch (error) {
        warn(`[context-enhance] pre-step binding failed: ${messageOf(error)}`)
      }
      return next()
    })
    ctx.effect(() => async () => {
      closed = true
      try { await chain } catch { /* already logged */ }
      await shutdown()
    }, 'context-enhance: providers')
    if (typeof ctx.mcpManager.watch === 'function') {
      ctx.effect(() => {
        const controller = new AbortController()
        void (async () => {
          try {
            for await (const _views of ctx.mcpManager.watch(controller.signal)) {
              if (closed) break
              void reconcile()
            }
          } catch (error) {
            if (!controller.signal.aborted && !closed) {
              warn(`[context-enhance] MCP status stream ended: ${messageOf(error)}`)
            }
          }
        })()
        return () => { controller.abort() }
      }, 'context-enhance: mcp status watch')
    }
    void reconcile()
  }

  return { start, reconcile, state, setEnabled, retry }
}
