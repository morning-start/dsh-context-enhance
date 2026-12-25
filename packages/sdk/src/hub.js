/**
 * Runtime of the Context Enhance hub.
 *
 * Providers are data (see providers/<id>/provider.json). What differs between
 * providers is their loading strategy, selected by `scope`:
 *
 *  - `global`  (src/scopes/global.js): one host-wide MCP instance, shared
 *    by every session; starts on the first model turn and idles out later.
 *  - `project` (src/scopes/project.js): one MCP instance per canonical
 *    project root, shared by sessions in that root, with agent-scoped skills
 *    and per-agent tool visibility.
 *
 * The hub itself knows nothing about a particular scope. It creates the
 * registered strategies, routes lifecycle events to them, and merges each
 * strategy's view (including its localized card labels) into the provider
 * state. A new loading policy is a new strategy module + registry entry; a new
 * provider only needs a manifest with an existing `scope`.
 */
import { HubError, ErrorCodes } from './errors.js'
import { LIMIT_SPECS, limitsOf as limitsFromConfig, validateLimits } from './limits.js'
import { defaultScopeDefinitions, resolveScope } from './scopes/index.js'
import { DEFAULT_IDLE_TTL_MS, buildMcpEntry, messageOf, readSessionId } from './scopes/shared.js'
import { categoryView, riskView } from './taxonomy.js'
import { createLifecycleService } from './lifecycle/service.js'
import { randomUUID } from 'node:crypto'
import { isProviderPack, packToProvider } from './integration/provider-pack.js'

export const ROW_ID = 'dsh-context-enhance'
export { HubError }
export { LIMIT_SPECS }

/** Delays before automatic reconnects of a failed MCP connection. */
export const DEFAULT_AUTO_RETRY_DELAYS_MS = Object.freeze([2000, 5000, 15000])

/** Message injected into the next model step (user role, own source kind). */
function injectedMessage(text, providerId) {
  return { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'context-enhance', provider: providerId } }
}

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
 * @param {Array<object>|Map<string, object>} [options.pipelines] Tool-pipeline
 *   adapters injected by the host bundle (keyed by `adapter.id`).
 * @param {Function} [options.runHook] Pipeline hook runner (host-injected);
 *   defaults to a no-op returning an empty string.
 * @param {object} [options.bootstrap] Provider auto-init service (src/bootstrap).
 *   When omitted (unit tests, older hosts) providers start exactly as before.
 * @param {object} [options.setupDomain] Domain spec from defineDomain(...), built
 *   by the host; omitted in tests/older hosts (in-memory ledger only).
 */
export function createHub({
  ctx,
  config,
  providers = [],
  problems = [],
  version = '0.0.0',
  idleTtlMs,
  createScope,
  scopeDefinitions = defaultScopeDefinitions,
  pipelines = [],
  runHook,
  bootstrap,
  setupDomain,
  autoRetryDelaysMs = DEFAULT_AUTO_RETRY_DELAYS_MS,
}) {
  /** Live agents and the scoped context created for them. */
  const agents = new Map()

  let closed = false
  let chain = Promise.resolve()
  let started = false
  const autoRetryDelays = (Array.isArray(autoRetryDelaysMs) ? autoRetryDelaysMs : DEFAULT_AUTO_RETRY_DELAYS_MS)
    .filter(delay => typeof delay === 'number' && Number.isFinite(delay) && delay > 0)
  const autoRetryTimers = new Map()
  const autoRetryAttempts = new Map()

  /**
   * Registered providers in display order. Mutated in place on runtime
   * registration because scopes and the lifecycle service hold this array.
   */
  const providerList = []
  const removedProviders = new Set()
  /** scope id -> live provider array handed to that scope's strategy (holds tombstones after unregister). */
  const scopeProviders = new Map()
  const pipelineRegistry = new Map()
  for (const adapter of pipelines instanceof Map ? pipelines.values() : pipelines) {
    if (adapter !== null && typeof adapter === 'object' && typeof adapter.id === 'string' && adapter.id !== '') {
      pipelineRegistry.set(adapter.id, adapter)
    }
  }
  const pipelineOf = id => pipelineRegistry.get(id)

  function warn(...args) {
    try {
      if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(...args)
      else console.warn(...args)
    } catch { /* logging must never break a toggle */ }
  }

  const enabledOf = id => !removedProviders.has(id) && readRef(config.enabled)?.[id] === true
  const providerOf = id => providerList.find(provider => provider.id === id)
  const limitsOf = () => limitsFromConfig(config)
  const effectiveIdleTtlMs = () => (typeof idleTtlMs === 'number' ? idleTtlMs : limitsOf().idleTtlMinutes * 60_000)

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
  for (const definition of definitions) scopeProviders.set(definition.id, [])

  /** Packs (from the integration layer) become provider records; plain manifests pass through. */
  function prepareProvider(input) {
    if (isProviderPack(input)) return packToProvider(input)
    return input
  }

  function addProvider(input) {
    const prepared = prepareProvider(input)
    if (prepared === null || typeof prepared !== 'object' || typeof prepared.id !== 'string' || prepared.id === '') {
      throw new TypeError('registerProvider expects a provider pack or manifest with an id')
    }
    if (providerList.some(candidate => candidate.id === prepared.id)) {
      throw new Error(`provider "${prepared.id}" is already registered`)
    }
    const scope = resolveScope(prepared.scope, prepared.id, definitions)
    if (!knownScopes.has(scope)) throw new Error(`provider "${prepared.id}" uses unregistered scope "${scope}"`)
    const provider = scope === prepared.scope ? prepared : { ...prepared, scope }
    providerList.push(provider)
    if (provider.runtime?.kind === 'external') return provider
    const scoped = scopeProviders.get(scope)
    const existing = scoped.findIndex(candidate => candidate.id === provider.id)
    if (existing >= 0) scoped[existing] = provider
    else scoped.push(provider)
    return provider
  }

  for (const input of providers ?? []) addProvider(input)

  // ------------------------------------------------------- tool pipelines

  /** agent -> Map(providerId -> attachment). */
  const pipelineAttachments = new Map()
  /** providerId -> counters folded from attachments that have been detached. */
  const pipelineTotals = new Map()
  /** Internal MCP calls made by an adapter; never intercepted by the pipeline. */
  const internalCallIds = new Set()
  let internalCallSeq = 0

  const STAT_KEYS = ['intercepted', 'indexed', 'indexedBytes', 'savedBytes', 'errors', 'prompts', 'compactions', 'resumed']

  function foldStats(providerId, state) {
    if (state === undefined || state === null) return
    let total = pipelineTotals.get(providerId)
    if (total === undefined) { total = {}; pipelineTotals.set(providerId, total) }
    for (const key of STAT_KEYS) {
      const value = state[key]
      if (typeof value === 'number' && Number.isFinite(value)) total[key] = (total[key] ?? 0) + value
    }
  }

  /** Aggregated counters for a provider: live attachments plus folded ones. */
  function pipelineStats(providerId) {
    const provider = providerOf(providerId)
    if (provider === undefined || typeof provider.toolPipeline !== 'string') return null
    const total = { ...(pipelineTotals.get(providerId) ?? {}) }
    for (const key of STAT_KEYS) if (total[key] === undefined) total[key] = 0
    for (const map of pipelineAttachments.values()) {
      const attachment = map.get(providerId)
      const state = attachment?.state
      if (state === undefined) continue
      for (const key of STAT_KEYS) {
        const value = state[key]
        if (typeof value === 'number' && Number.isFinite(value)) total[key] += value
      }
    }
    return total
  }

  function attachCapabilities(agent, provider, info) {
    if (typeof provider.toolPipeline !== 'string') return
    const adapter = pipelineOf(provider.toolPipeline)
    if (adapter === undefined) {
      warn(`[context-enhance] unknown tool pipeline "${provider.toolPipeline}" for ${provider.id}`)
      return
    }
    let map = pipelineAttachments.get(agent)
    if (map === undefined) { map = new Map(); pipelineAttachments.set(agent, map) }
    const signature = `${info.serverName}\0${info.cwd ?? ''}\0${info.scope ?? ''}\0${provider.toolPipeline}`
    const existing = map.get(provider.id)
    if (existing !== undefined && existing.signature === signature) return
    if (existing !== undefined) foldStats(provider.id, existing.state)
    map.set(provider.id, {
      provider,
      adapter,
      instance: { ...info },
      signature,
      state: typeof adapter.createState === 'function' ? adapter.createState() : undefined,
    })
  }

  function detachCapabilities(agent, providerId) {
    const map = pipelineAttachments.get(agent)
    if (map === undefined) return
    foldStats(providerId, map.get(providerId)?.state)
    map.delete(providerId)
    if (map.size === 0) pipelineAttachments.delete(agent)
  }

  function detachAllCapabilities(agent) {
    const map = pipelineAttachments.get(agent)
    if (map !== undefined) {
      for (const [providerId, attachment] of map) foldStats(providerId, attachment.state)
    }
    pipelineAttachments.delete(agent)
  }

  function attachmentsFor(agent) {
    const map = pipelineAttachments.get(agent)
    if (map === undefined) return []
    return [...map.values()].sort((a, b) => (a.adapter.priority ?? 100) - (b.adapter.priority ?? 100))
  }

  /** A hook runner bound to one attachment's cwd / session / MCP instance name. */
  function hookRunnerFor(agent, attachment, signal) {
    const cwd = attachment.instance.cwd
    const sessionId = readSessionId(agent)
    const serverName = attachment.instance.serverName
    const run = typeof runHook === 'function' ? runHook : async () => ''
    return (event, fields) => run({ event, fields, cwd, sessionId, serverName, signal })
  }

  function dispatchUserPrompt(agent, message) {
    if (closed || agent === undefined || agent === null || message === undefined || message === null) return
    for (const attachment of attachmentsFor(agent)) {
      const { adapter, provider, state } = attachment
      if (typeof adapter.onUserPrompt !== 'function') continue
      try {
        adapter.onUserPrompt({ state, message, runHook: hookRunnerFor(agent, attachment, undefined) })
      } catch (error) {
        if (state !== undefined) state.errors += 1
        warn(`[context-enhance] ${provider.id} prompt journal failed: ${messageOf(error)}`)
      }
    }
  }

  function dispatchCompaction(session) {
    if (closed || session === undefined || session === null) return
    for (const agent of agents.keys()) {
      if (agent?.session !== session) continue
      for (const attachment of attachmentsFor(agent)) {
        const { adapter, provider, state } = attachment
        if (typeof adapter.onCompaction !== 'function') continue
        try { adapter.onCompaction({ state, agent }) } catch (error) {
          warn(`[context-enhance] ${provider.id} compaction hook failed: ${messageOf(error)}`)
        }
      }
    }
  }

  /** Ask adapters for messages to add to an entering step (SessionStart / post-compaction). */
  async function preStepInjections(agent, decision, signal) {
    const messages = [...decision.messages]
    let changed = false
    for (const attachment of attachmentsFor(agent)) {
      const { adapter, provider, state } = attachment
      if (typeof adapter.preStepMessages !== 'function') continue
      try {
        const texts = await adapter.preStepMessages({
          state,
          runHook: hookRunnerFor(agent, attachment, signal),
          callTool: (raw, args) => callProviderTool({ agent, signal }, attachment, raw, args),
        })
        for (const text of texts ?? []) {
          if (typeof text !== 'string' || text === '') continue
          messages.push(injectedMessage(text, provider.id))
          changed = true
        }
      } catch (error) {
        if (state !== undefined) state.errors += 1
        warn(`[context-enhance] ${provider.id} pre-step adapter failed: ${messageOf(error)}`)
      }
    }
    return changed ? { ...decision, messages } : decision
  }

  function unwrapCallResult(callResult) {
    if (callResult !== null && typeof callResult === 'object'
      && callResult.result !== null && typeof callResult.result === 'object'
      && ('isError' in callResult.result || 'content' in callResult.result)) {
      return callResult.result
    }
    return callResult
  }

  function contentText(content) {
    if (!Array.isArray(content)) return ''
    return content
      .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
  }

  /**
   * Call one tool exposed by the provider's own MCP instance. The call uses
   * `ctx.tools.execute` without a session log, so it is a real tool dispatch
   * but never becomes a durable tool row of the conversation.
   */
  async function callProviderTool(exec, attachment, rawName, args) {
    let tools
    try { tools = ctx.get('tools') } catch { tools = undefined }
    if (tools === undefined || tools === null || typeof tools.execute !== 'function') {
      return { ok: false, error: 'tools service is unavailable' }
    }
    const callId = `context-enhance-internal-${++internalCallSeq}`
    internalCallIds.add(callId)
    try {
      const batch = await tools.execute({
        calls: [{
          type: 'tool-call',
          id: callId,
          name: `mcp__${attachment.instance.serverName}__${rawName}`,
          arguments: JSON.stringify(args ?? {}),
        }],
        signal: exec.signal,
        agent: exec.agent,
      })
      const raw = batch?.results?.[0]
      const outcome = unwrapCallResult(raw)
      if (outcome === null || typeof outcome !== 'object') {
        return { ok: false, error: 'provider tool returned no result' }
      }
      const text = contentText(outcome?.content)
      if (outcome?.isError === true) {
        return { ok: false, error: text || 'provider tool returned an error', text }
      }
      if (outcome?.error !== undefined && outcome?.error !== null) {
        return { ok: false, error: String(outcome.error.message ?? outcome.error), text }
      }
      return { ok: true, text }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    } finally {
      internalCallIds.delete(callId)
    }
  }

  async function handleToolsPreExecute(exec, next) {
    const decision = await next()
    if (closed || decision?.kind !== 'allow') return decision
    if (!exec || exec.agent === undefined || internalCallIds.has(exec.callId)) return decision
    for (const attachment of attachmentsFor(exec.agent)) {
      const { adapter, instance, provider, state } = attachment
      if (typeof adapter.preExecute !== 'function') continue
      try {
        const outcome = await adapter.preExecute({
          exec, instance, provider, state, limits: limitsOf(),
          callTool: (name, args) => callProviderTool(exec, attachment, name, args),
        })
        if (outcome !== null && typeof outcome === 'object' && ['deny', 'ask', 'cancel'].includes(outcome.kind)) return outcome
      } catch (error) {
        if (state !== undefined) state.errors += 1
        warn(`[context-enhance] ${provider.id} pre-execute adapter failed: ${messageOf(error)}`)
      }
    }
    return decision
  }

  async function handleToolsPostExecute(exec, result, next) {
    let decision = await next()
    if (closed || decision?.kind !== 'accept') return decision
    if (!exec || exec.agent === undefined || internalCallIds.has(exec.callId)) return decision
    for (const attachment of attachmentsFor(exec.agent)) {
      const { adapter, instance, provider, state } = attachment
      if (typeof adapter.postExecute !== 'function') continue
      try {
        const overridden = await adapter.postExecute({
          exec, result, decision, instance, provider, state, limits: limitsOf(),
          callTool: (name, args) => callProviderTool(exec, attachment, name, args),
        })
        if (overridden !== null && typeof overridden === 'object' && overridden.kind === 'accept') decision = overridden
      } catch (error) {
        if (state !== undefined) state.errors += 1
        warn(`[context-enhance] ${provider.id} post-execute adapter failed: ${messageOf(error)}`)
      }
    }
    return decision
  }

  function handleToolsResult(exec, result) {
    if (closed || !exec || exec.agent === undefined || internalCallIds.has(exec.callId)) return
    for (const attachment of attachmentsFor(exec.agent)) {
      const { adapter, instance, provider, state } = attachment
      if (typeof adapter.onResult !== 'function') continue
      try { adapter.onResult({ exec, result, instance, provider, state }) } catch (error) {
        if (state !== undefined) state.errors += 1
        warn(`[context-enhance] ${provider.id} result adapter failed: ${messageOf(error)}`)
      }
    }
  }

  const host = {
    ctx,
    get idleTtlMs() { return effectiveIdleTtlMs() },
    enabledOf,
    warn,
    toolNames,
    buildEntry: buildMcpEntry,
    agentState: agent => agents.get(agent),
    attachCapabilities,
    detachCapabilities,
  }

  // ------------------------------------------------------ provider bootstrap

  const hasBootstrap = bootstrap !== undefined && bootstrap !== null
  /** Project initialization service; created after the strategies below. */
  let projectInit

  /** Trigger (or reuse) the background initialization for one provider + root. */
  host.ensureBootstrap = hasBootstrap && typeof bootstrap.ensure === 'function'
    ? (provider, root, agent) => {
      try {
        if (projectInit !== undefined && typeof projectInit.ensure === 'function') {
          return projectInit.ensure(provider, root, agent)
        }
        return bootstrap.ensure(provider, root, agent)
      } catch (error) {
        warn(`[context-enhance] bootstrap start failed for ${provider.id}: ${messageOf(error)}`)
        return undefined
      }
    }
    : undefined
  host.cancelBootstrap = hasBootstrap && typeof bootstrap.cancel === 'function'
    ? providerId => {
      try { bootstrap.cancel(providerId) } catch (error) { warn(`[context-enhance] bootstrap cancel failed: ${messageOf(error)}`) }
    }
    : undefined

  function bootstrapView(providerId) {
    if (!hasBootstrap || typeof bootstrap.view !== 'function') return null
    try { return bootstrap.view(providerId) ?? null } catch (error) {
      warn(`[context-enhance] bootstrap view failed: ${messageOf(error)}`)
      return null
    }
  }

  /** scope id -> strategy instance (see src/scopes/index.js for the contract). */
  const strategies = new Map()
  for (const definition of definitions) {
    if (typeof definition.create !== 'function') {
      throw new Error(`scope "${definition.id}" has no strategy factory`)
    }
    const strategy = definition.create({
      host,
      providers: scopeProviders.get(definition.id),
    })
    if (strategy === null || typeof strategy !== 'object' || typeof strategy.view !== 'function') {
      throw new Error(`scope "${definition.id}" factory did not return a strategy with view()`)
    }
    strategies.set(definition.id, strategy)
  }

  /**
   * Project initialization service. `bootstrap` is undefined in unit tests and
   * older hosts that do not support initialization; `/enhance` then reports
   * INIT_UNAVAILABLE instead of registering a second task runner.
   */
  projectInit = hasBootstrap
    ? createLifecycleService({
      ctx,
      providers: providerList,
      bootstrap,
      isEnabled: enabledOf,
      getStorage: () => {
        try { return ctx.get('storageDomain') } catch { return undefined }
      },
      setupDomain,
      warn,
    })
    : undefined

  function requireProjectInit() {
    if (projectInit === undefined) {
      throw new HubError(ErrorCodes.INIT_UNAVAILABLE, '当前宿主没有可用的初始化服务', 503)
    }
    return projectInit
  }

  /**
   * Run one project-init operation, then warm the invoking session once with
   * the normal activation path. Only a full "all enabled tools" run preheats:
   * an explicit provider subset must not start unrelated providers.
   */
  async function runProjectInit(method, options) {
    const service = requireProjectInit()
    const result = await service[method](options ?? {})
    const explicit = Array.isArray(options?.providerIds) && options.providerIds.length > 0
    if (method === 'init' || method === 'retry') {
      if (!explicit && options?.agent && !closed) {
        try { activateAgent(options.agent) } catch (error) { warn(`[context-enhance] preheat failed: ${messageOf(error)}`) }
      }
    }
    return result
  }

  host.initProject = options => (
    options !== null && typeof options === 'object' && options.wait === false
      ? requireProjectInit().start(options)
      : runProjectInit('init', options)
  )
  host.retryProjectInit = options => runProjectInit('retry', options)
  host.projectInitStatus = options => requireProjectInit().status(options ?? {})
  host.cancelProjectInit = options => requireProjectInit().cancel(options ?? {})

  // storageDomain is an optional host service that may mount after this plugin
  // becomes active (notably during DSH start-up). Attach it when it appears so
  // the setup ledger really persists across restarts.
  if (projectInit !== undefined && typeof ctx.inject === 'function') {
    try {
      ctx.inject(['storageDomain'], storageCtx => {
        try {
          const facility = storageCtx?.storageDomain ?? (typeof storageCtx?.get === 'function' ? storageCtx.get('storageDomain') : undefined)
          if (facility !== undefined && facility !== null) {
            void projectInit.attachStorage(facility).catch(error => {
              warn(`[context-enhance] could not attach setup ledger storage: ${messageOf(error)}`)
            })
          } else {
            warn('[context-enhance] storageDomain service is not available on the injected context')
          }
        } catch (error) {
          warn(`[context-enhance] could not read storageDomain: ${messageOf(error)}`)
        }
      })
    } catch (error) {
      warn(`[context-enhance] could not inject storageDomain: ${messageOf(error)}`)
    }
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
    detachAllCapabilities(agent)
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

  function clearAutoRetryTimer(id) {
    const timer = autoRetryTimers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      autoRetryTimers.delete(id)
    }
  }

  function resetAutoRetry(id) {
    clearAutoRetryTimer(id)
    autoRetryAttempts.delete(id)
  }

  function resetAutoRetries() {
    for (const id of [...autoRetryTimers.keys()]) clearAutoRetryTimer(id)
    autoRetryAttempts.clear()
  }

  function currentProviderView(provider, byName, tools) {
    if (provider.runtime?.kind === 'external') return { phase: enabledOf(provider.id) ? 'ready' : 'off' }
    try {
      return strategyFor(provider).view(provider, { byName, tools })
    } catch (error) {
      warn(`[context-enhance] auto-retry view failed for ${provider.id}: ${messageOf(error)}`)
      return undefined
    }
  }

  /** Reconnect failed MCP instances with a bounded backoff; never retry credentials/authorization. */
  function scheduleAutoRetries() {
    if (closed || autoRetryDelays.length === 0) {
      resetAutoRetries()
      return
    }
    let list = []
    try { list = ctx.mcpManager.list() } catch (error) { warn(`[context-enhance] could not list MCP servers: ${messageOf(error)}`) }
    const byName = new Map(list.map(entry => [entry.name, entry]))
    const tools = toolNames()
    const enabled = new Set()
    for (const provider of providerList) {
      if (provider.runtime?.kind === 'external' || !enabledOf(provider.id)) continue
      const view = currentProviderView(provider, byName, tools)
      if (view === undefined) continue
      enabled.add(provider.id)
      if (view.phase === 'failed' && view.retryable === true) {
        const attempts = autoRetryAttempts.get(provider.id) ?? 0
        if (attempts >= autoRetryDelays.length) {
          clearAutoRetryTimer(provider.id)
          continue
        }
        if (!autoRetryTimers.has(provider.id)) {
          const delay = autoRetryDelays[attempts]
          const timer = setTimeout(() => { void runAutoRetry(provider) }, delay)
          if (typeof timer.unref === 'function') timer.unref()
          autoRetryTimers.set(provider.id, timer)
        }
        continue
      }
      clearAutoRetryTimer(provider.id)
      if (view.phase === 'ready' || view.phase === 'waiting' || view.phase === 'failed') {
        // Ready ends this failure streak. Idle/waiting or a non-retryable
        // failure (credentials/authorization) starts fresh on the next use.
        autoRetryAttempts.delete(provider.id)
      }
    }
    for (const id of [...autoRetryTimers.keys()]) if (!enabled.has(id)) clearAutoRetryTimer(id)
    for (const id of [...autoRetryAttempts.keys()]) if (!enabled.has(id)) autoRetryAttempts.delete(id)
  }

  async function runAutoRetry(provider) {
    autoRetryTimers.delete(provider.id)
    if (closed || !enabledOf(provider.id)) return
    let list = []
    try { list = ctx.mcpManager.list() } catch (error) { warn(`[context-enhance] could not list MCP servers: ${messageOf(error)}`) }
    const byName = new Map(list.map(entry => [entry.name, entry]))
    const view = currentProviderView(provider, byName, toolNames())
    if (view === undefined || view.phase !== 'failed' || view.retryable !== true) return
    const attempts = autoRetryAttempts.get(provider.id) ?? 0
    if (attempts >= autoRetryDelays.length) return
    autoRetryAttempts.set(provider.id, attempts + 1)
    warn(`[context-enhance] auto-retry ${provider.id} (${attempts + 1}/${autoRetryDelays.length})`)
    try {
      await strategyFor(provider).retry(provider)
    } catch (error) {
      warn(`[context-enhance] auto-retry failed for ${provider.id}: ${messageOf(error)}`)
    }
    scheduleAutoRetries()
  }

  async function reconcileOnce() {
    if (closed) return
    syncAgentsFromService()
    if (closed) return
    for (const strategy of strategies.values()) {
      await strategy.reconcile()
      if (closed) return
    }
    scheduleAutoRetries()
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
    const external = provider.runtime?.kind === 'external'
    const strategy = external ? undefined : strategyFor(provider)
    return {
      id: provider.id,
      scope: provider.scope,
      category: categoryView(provider.category ?? 'augment'),
      risks: (provider.risks ?? []).map(riskView),
      name: provider.name,
      description: provider.description,
      homepage: provider.homepage ?? null,
      upstreamVersion: provider.upstreamVersion ?? null,
      requirements: provider.requirements ?? null,
      mcpTransport: provider.mcp?.transport ?? null,
      skills: provider.skills.map(skill => ({ name: skill.name, description: skill.description })),
      enabled: enabledOf(provider.id),
      phase: 'off',
      toolCount: null,
      message: null,
      warnings: [],
      stats: pipelineStats(provider.id),
      // Badge + loading copy are owned by the scope strategy, so a new loading
      // mode (or a provider using it) gets its labels without Client edits.
      presentation: strategy?.presentation ?? null,
    }
  }

  const SETUP_PRIORITY = { asking: 0, failed: 1, 'needs-install': 2, running: 3, checking: 4, pending: 5, skipped: 6, ready: 7 }
  const SETUP_RANK_ACTIVE = 3

  /** One line per provider for the card; the per-root details are in `state.setups`. */
  function setupSummary(providerId, setups) {
    const entries = setups.filter(entry => entry.providerId === providerId)
    if (entries.length === 0) return null
    const rank = entry => (entry.refreshing === true ? SETUP_RANK_ACTIVE : (SETUP_PRIORITY[entry.state] ?? 9))
    const best = [...entries].sort((a, b) => rank(a) - rank(b))[0]
    return {
      state: best.state,
      step: best.step ?? best.state,
      message: best.message ?? null,
      command: best.command ?? null,
      updatedAt: best.updatedAt ?? null,
      ...(best.warning ? { warning: best.warning } : {}),
      ...(best.refreshing === true ? { refreshing: true } : {}),
      projects: {
        ready: entries.filter(entry => entry.state === 'ready').length,
        total: entries.length,
      },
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
    const setups = projectInit !== undefined ? projectInit.setups() : []
    const toolStates = hasBootstrap && bootstrap.tools !== undefined && typeof bootstrap.tools.states === 'function'
      ? bootstrap.tools.states()
      : []
    return {
      rowId: ROW_ID,
      version,
      defaultCwd,
      settingsWritable,
      limits: limitsOf(),
      storage: projectInit !== undefined && typeof projectInit.storageMode === 'function' ? projectInit.storageMode() : 'memory',
      setups,
      tools: toolStates,
      providers: providerList.map(provider => {
        const external = provider.runtime?.kind === 'external'
        const scopeView = external
          ? { phase: enabledOf(provider.id) ? 'ready' : 'off', toolCount: null, message: null }
          : strategyFor(provider).view(provider, { byName, tools })
        return {
          ...providerBase(provider),
          ...scopeView,
          bootstrap: enabledOf(provider.id) ? bootstrapView(provider.id) : null,
          setup: enabledOf(provider.id) ? setupSummary(provider.id, setups) : null,
        }
      }),
      problems: problems.map(problem => ({ id: problem.id, message: problem.message })),
    }
  }

  // --------------------------------------------------------------- commands

  function requireSettings() {
    let settings
    try { settings = ctx.get('settings') } catch { settings = undefined }
    if (settings === undefined || settings === null || typeof settings.update !== 'function') {
      throw new HubError(ErrorCodes.SETTINGS_UNAVAILABLE, '当前宿主没有可用的设置服务，无法保存', 503)
    }
    return settings
  }

  function requireProvider(id) {
    if (typeof id !== 'string' || id === '') throw new HubError(ErrorCodes.INVALID_PROVIDER, '缺少 provider id', 400)
    const provider = providerOf(id)
    if (provider === undefined) throw new HubError(ErrorCodes.UNKNOWN_PROVIDER, `未知的 provider：${id}`, 404)
    return provider
  }

  /**
   * Register a provider pack (or a plain provider manifest) at runtime. Returns
   * an idempotent disposer. Built-in providers in this bundle go through the
   * same path, so third-party packs are not a second-class route.
   */
  function registerProvider(input) {
    const provider = addProvider(input)
    removedProviders.delete(provider.id)
    if (started) void reconcile()
    return () => unregisterProvider(provider.id)
  }

  /**
   * Remove a provider registration. Its tasks are cancelled; the scope
   * strategies see a tombstone whose switch reads false, so reconcile/unload
   * releases its MCP instances and skills on the next pass.
   */
  function unregisterProvider(id) {
    const index = providerList.findIndex(provider => provider.id === id)
    if (index < 0) return false
    providerList.splice(index, 1)
    removedProviders.add(id)
    if (hasBootstrap && typeof bootstrap.cancel === 'function') {
      try { bootstrap.cancel(id) } catch (error) { warn(`[context-enhance] bootstrap cancel failed for ${id}: ${messageOf(error)}`) }
    }
    if (started) void reconcile()
    return true
  }

  /** Readiness gate for a provider + root (used by external integrations). */
  function ensureReady(providerId, root, agent) {
    const provider = requireProvider(providerId)
    return requireProjectInit().ensure(provider, root, agent)
  }

  /** Read-only setup state for one provider + root. */
  function setupStatus(providerId, root) {
    requireProvider(providerId)
    const result = requireProjectInit().status({ providerIds: [providerId], root })
    return result.results[0] ?? null
  }

  async function setEnabled(id, enabled) {
    requireProvider(id)
    if (typeof enabled !== 'boolean') throw new HubError(ErrorCodes.INVALID_ENABLED, 'enabled 必须是布尔值', 400)
    const settings = requireSettings()
    try {
      await settings.update(ROW_ID, { enabled: { [id]: enabled } })
    } catch (error) {
      throw new HubError(ErrorCodes.WRITE_FAILED, `保存失败：${messageOf(error)}`, 500)
    }
    await reconcile()
    return state()
  }

  async function retry(id) {
    const provider = requireProvider(id)
    if (!enabledOf(id)) throw new HubError(ErrorCodes.NOT_ENABLED, '该 provider 尚未开启', 400)
    resetAutoRetry(id)
    const external = provider.runtime?.kind === 'external'
    if (hasBootstrap && typeof bootstrap.retryProvider === 'function') {
      // Restart failed/skipped/manual-install initializations first; the
      // strategy's retry below re-activates sessions and picks the new gate up.
      let agent
      try { agent = external ? undefined : strategyFor(provider).primaryAgent?.(provider) } catch { agent = undefined }
      let routed = false
      if (projectInit !== undefined && typeof provider.bootstrap === 'string') {
        const roots = projectInit.knownRoots(provider.id)
        if (roots.length > 0) {
          routed = true
          for (const root of roots) {
            // Start (do not await) the per-root retry; the settings request must
            // return promptly while setup continues in the background.
            void projectInit.retry({ agent, root, providerIds: [provider.id] }).catch(error => {
              warn(`[context-enhance] bootstrap retry failed for ${provider.id}: ${messageOf(error)}`)
            })
          }
        }
      }
      if (!routed && !external) {
        try { bootstrap.retryProvider(provider.id, agent) } catch (error) {
          warn(`[context-enhance] bootstrap retry failed for ${provider.id}: ${messageOf(error)}`)
        }
      }
    }
    if (!external) {
      try {
        await strategyFor(provider).retry(provider)
      } catch (error) {
        if (error instanceof HubError) throw error
        throw new HubError(ErrorCodes.RETRY_FAILED, `重试失败：${messageOf(error)}`, 500)
      }
    }
    return state()
  }

  /** Persist tuning limits (thresholds + idle TTL). All keys are optional. */
  async function setLimits(patch) {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new HubError(ErrorCodes.INVALID_LIMITS, 'limits 必须是对象')
    }
    const checked = validateLimits(patch)
    if (!checked.ok) {
      if (checked.key === null) throw new HubError(ErrorCodes.INVALID_LIMITS, '没有可保存的设置项')
      const spec = LIMIT_SPECS[checked.key]
      throw new HubError(ErrorCodes.INVALID_LIMITS, `${checked.key} 必须是 ${spec.min} 到 ${spec.max} 之间的整数`)
    }
    const next = checked.value
    const settings = requireSettings()
    try {
      await settings.update(ROW_ID, next)
    } catch (error) {
      throw new HubError(ErrorCodes.WRITE_FAILED, `保存失败：${messageOf(error)}`, 500)
    }
    await reconcile()
    return state()
  }

  async function shutdown() {
    resetAutoRetries()
    for (const strategy of strategies.values()) {
      try { await strategy.shutdown() } catch (error) { warn(`[context-enhance] ${strategy.scope} shutdown failed: ${messageOf(error)}`) }
    }
    for (const state of [...agents.values()]) {
      if (state.scope !== undefined) {
        try { await state.scope.dispose() } catch { /* ignore */ }
      }
    }
    pipelineAttachments.clear()
    internalCallIds.clear()
    agents.clear()
    if (hasBootstrap && typeof bootstrap.shutdown === 'function') {
      try { await bootstrap.shutdown() } catch (error) { warn(`[context-enhance] bootstrap shutdown failed: ${messageOf(error)}`) }
    }
    if (projectInit !== undefined && typeof projectInit.close === 'function') {
      try { await projectInit.close() } catch (error) { warn(`[context-enhance] setup ledger close failed: ${messageOf(error)}`) }
    }
  }

  function start() {
    started = true
    if (projectInit !== undefined && typeof projectInit.hydrate === 'function') {
      try { void Promise.resolve(projectInit.hydrate()).catch(error => warn(`[context-enhance] setup ledger hydrate failed: ${messageOf(error)}`)) } catch (error) {
        warn(`[context-enhance] setup ledger hydrate failed: ${messageOf(error)}`)
      }
    }
    ctx.on('loader/volatile-update', () => { void reconcile() })
    ctx.on('agent/created', ({ agent }) => {
      try { handleAgentCreated(agent) } catch (error) { warn(`[context-enhance] agent/created handler failed: ${messageOf(error)}`) }
    })
    ctx.on('agent/disposed', ({ agent }) => {
      try { handleAgentDisposed(agent) } catch (error) { warn(`[context-enhance] agent/disposed handler failed: ${messageOf(error)}`) }
    })
    ctx.on('agent/inbox/claimed', (payload) => {
      const agent = payload?.agent
      try { activateAgent(agent) } catch (error) { warn(`[context-enhance] agent/inbox/claimed handler failed: ${messageOf(error)}`) }
      try { dispatchUserPrompt(agent, payload?.message) } catch (error) { warn(`[context-enhance] prompt journal dispatch failed: ${messageOf(error)}`) }
    })
    ctx.on('agent/pre-step', async (payload, next) => {
      try {
        if (!closed && payload && payload.agent) activateAgent(payload.agent)
      } catch (error) {
        warn(`[context-enhance] pre-step binding failed: ${messageOf(error)}`)
      }
      let decision = await next()
      try {
        if (!closed && payload?.agent && decision && decision.kind === 'enter') {
          decision = await preStepInjections(payload.agent, decision, payload.signal)
        }
      } catch (error) {
        warn(`[context-enhance] pre-step injection failed: ${messageOf(error)}`)
      }
      return decision
    })
    ctx.on('session/event', (session, event) => {
      if (event?.type === 'compaction/end') {
        try { dispatchCompaction(session) } catch (error) { warn(`[context-enhance] compaction dispatch failed: ${messageOf(error)}`) }
      }
    })
    if (providerList.some(provider => typeof provider.toolPipeline === 'string')) {
      ctx.on('tools/pre-execute', (exec, next) => handleToolsPreExecute(exec, next))
      ctx.on('tools/post-execute', (exec, result, next) => handleToolsPostExecute(exec, result, next))
      ctx.on('tools/result', (exec, result) => { handleToolsResult(exec, result) })
    }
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

  return {
    start,
    reconcile,
    state,
    registerProvider,
    unregisterProvider,
    ensureReady,
    setupStatus,
    shutdown,
    setEnabled,
    retry,
    setLimits,
    initProject: host.initProject,
    retryProjectInit: host.retryProjectInit,
    projectInitStatus: host.projectInitStatus,
    cancelProjectInit: host.cancelProjectInit,
  }
}
