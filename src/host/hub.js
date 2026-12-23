/**
 * Runtime of the Context Enhance hub.
 *
 * A provider is either:
 *  - GLOBAL  (scope: "global"): one MCP server + its skills, registered when the
 *    provider is switched on. CodeGraph works this way: its tools accept a
 *    projectPath, so one process serves every repository.
 *  - PROJECT (scope: "project"): one MCP server per canonical project root.
 *    Nothing starts from the settings page; an instance is created when a live
 *    agent (session) works in a project root, and every session in that root
 *    shares it. The session's own agent scope gets the provider's skills and
 *    tool visibility: tools of other projects' instances are denied for it.
 *
 * Global and project instances are pooled separately. The MCP server itself is
 * always registered through `ctx.mcpManager.register()` (host-wide), so for
 * project scope the per-agent part is done with `agent.ctx.tools.restrict()`
 * and agent-scoped skill registrations. An idle project instance is kept for
 * IDLE_TTL_MS after its last session goes away, then unmounted.
 */
import { createHash } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { buildSkillRegistration } from './skills.js'

export const ROW_ID = 'dsh-context-enhance'

/** How long a project instance stays warm after its last session is gone. */
const DEFAULT_IDLE_TTL_MS = 5 * 60 * 1000
const MAX_INSTANCE_NAME = 32

export class HubError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'HubError'
    this.code = code
    this.status = status
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Volatile references expose get(); plain values (tests, older hosts) pass through. */
function readRef(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

function isDirectory(path) {
  try { return statSync(path).isDirectory() } catch { return false }
}

function fallbackServerName(preferred, taken) {
  for (let i = 1; i < 1000; i++) {
    const suffix = i === 1 ? '-enhance' : `-enhance${i}`
    const room = Math.max(1, MAX_INSTANCE_NAME - suffix.length)
    const candidate = `${preferred.slice(0, room)}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
  throw new Error(`no free MCP server name for "${preferred}"`)
}

function summarizeStatus(status) {
  if (!status || typeof status !== 'object') return { phase: 'starting', message: null }
  switch (status.state) {
    case 'connected':
      return { phase: 'ready', toolCount: typeof status.toolCount === 'number' ? status.toolCount : null }
    case 'connecting':
      return { phase: 'starting', message: null }
    case 'reconnecting':
      return { phase: 'reconnecting', message: status.lastError ?? null }
    case 'failed':
      return { phase: 'failed', message: status.lastError ?? (status.reason === 'load' ? '加载失败' : status.reason) ?? '连接失败' }
    case 'disabled':
      return { phase: 'error', message: 'MCP 服务处于禁用状态' }
    case 'waiting-credentials':
      return { phase: 'failed', message: status.lastError ?? '等待凭据' }
    case 'waiting-authorization':
      return { phase: 'failed', message: status.lastError ?? '等待授权' }
    case 'closed':
      return { phase: 'failed', message: 'MCP 连接已关闭' }
    default:
      return { phase: 'starting', message: null }
  }
}

/** Canonical absolute path; tolerant of a directory that vanished. */
function canonicalDir(path) {
  const absolute = resolve(path)
  try { return realpathSync.native(absolute) } catch { return absolute }
}

/** Walk up from `start` until a directory containing any marker exists. */
function findMarkerDir(start, markers) {
  let current = start
  for (;;) {
    for (const marker of markers) {
      if (existsSync(join(current, marker))) return current
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

function resolveProjectRoot(provider, cwd) {
  const base = canonicalDir(cwd)
  if (provider.projectRoot === 'serena') {
    const found = findMarkerDir(base, [join('.serena', 'project.yml'), '.git'])
    if (found !== undefined) return canonicalDir(found)
  } else if (provider.projectRoot === 'git') {
    const found = findMarkerDir(base, ['.git'])
    if (found !== undefined) return canonicalDir(found)
  }
  return base
}

function poolKey(root) {
  return process.platform === 'win32' ? root.toLowerCase() : root
}

/** A unique, stable MCP serverName for one provider + project root. */
function projectServerName(provider, key) {
  const digest = createHash('sha256').update(`${provider.id}\0${key}`).digest('hex').slice(0, 12)
  const suffix = `-${digest}`
  const room = Math.max(1, MAX_INSTANCE_NAME - suffix.length)
  const prefix = provider.serverName.slice(0, room).replace(/[-_]+$/, '') || 'mcp'
  return `${prefix}${suffix}`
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
 */
export function createHub({
  ctx, config, providers, problems = [], version = '0.0.0', idleTtlMs = DEFAULT_IDLE_TTL_MS, createScope,
}) {
  /** Global providers: provider id -> registration record. */
  const globalRegistrations = new Map()
  /** Project providers: provider id -> Map(pool key -> instance). */
  const instances = new Map()
  /** Live agents and what each of them is bound to. */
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
  const globalProviders = () => providers.filter(provider => provider.scope === 'global')
  const projectProviders = () => providers.filter(provider => provider.scope === 'project')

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

  function hasServerTools(names, serverName) {
    const prefix = `mcp__${serverName}__`
    return names.some(name => name.startsWith(prefix))
  }

  /** Build the MCP registration entry from the manifest, never mutating it. */
  function buildEntry(provider, cwd) {
    const mcp = provider.mcp
    const entry = {}
    for (const key of [
      'transport', 'command', 'args', 'env', 'cwd', 'url', 'headers',
      'toolCallTimeoutMs', 'startupTimeoutMs', 'closeTimeoutMs', 'toolLoading',
      'catalogDescriptionMaxLength', 'reconnect',
    ]) {
      if (mcp[key] !== undefined) entry[key] = structuredClone(mcp[key])
    }
    if (provider.scope === 'project') {
      if (cwd) entry.cwd = cwd
      else delete entry.cwd
    }
    return entry
  }

  // ------------------------------------------------------------------ global

  /**
   * Is another MCP server already serving this name?
   *
   * Two kinds must be detected:
   *  - an entry the manager knows (`mcpManager.list()`): a configured row
   *    (connectors / a `dsh-mcp-manager` servers config) or a registration by
   *    another plugin;
   *  - a standalone `@deepseek-ai/dsh-mcp-client` row, which the manager does
   *    NOT list. Its live tools (`mcp__<name>__*`) are the reliable evidence.
   *
   * Disabled rows and retained records after removal do not count as serving.
   */
  function isReusableExternal(serverName) {
    let entry
    try { entry = ctx.mcpManager.list().find(candidate => candidate.name === serverName) } catch { entry = undefined }
    if (entry !== undefined) {
      if (entry.configured === true) return entry.status?.state !== 'disabled'
      if (['connected', 'connecting', 'reconnecting', 'waiting-credentials', 'waiting-authorization'].includes(entry.status?.state)) return true
    }
    return hasServerTools(toolNames(), serverName)
  }

  /**
   * Register a global provider's skills and choose its MCP name, but do NOT
   * start the MCP server: a global instance starts lazily on the first session
   * turn that needs the provider.
   */
  function planGlobalProvider(provider) {
    const rec = {
      id: provider.id,
      serverName: provider.serverName,
      source: 'hub',
      mcpDisposer: undefined,
      skillDisposers: [],
      error: null,
      warnings: [],
      users: new Set(),
      idleTimer: null,
    }
    globalRegistrations.set(provider.id, rec)

    try {
      if (isReusableExternal(provider.serverName)) {
        // Already served by another MCP row/process: reuse it when a turn needs it.
        rec.source = 'external'
        rec.serverName = provider.serverName
      } else {
        let list = []
        try { list = ctx.mcpManager.list() } catch (error) { warn(`[context-enhance] could not list MCP servers: ${messageOf(error)}`) }
        const taken = new Set(list.map(entry => entry.name))
        if (taken.has(provider.serverName)) {
          // The preferred name is occupied by something we cannot reuse (for
          // example a disabled configured row or a retained record). Leave it
          // alone and register under a free neighbour instead.
          rec.serverName = fallbackServerName(provider.serverName, taken)
        }
      }
    } catch (error) {
      rec.error = `MCP 注册失败：${messageOf(error)}`
    }

    for (const skill of provider.skills) {
      try {
        const dispose = ctx.skills.register(buildSkillRegistration(provider, skill, rec.serverName))
        rec.skillDisposers.push(dispose)
      } catch (error) {
        rec.warnings.push(`技能 ${skill.name} 注册失败：${messageOf(error)}`)
      }
    }
    return rec
  }

  function scheduleGlobalIdle(rec) {
    if (rec.users.size > 0 || rec.source === 'external' || rec.mcpDisposer === undefined) return
    if (rec.idleTimer !== null && rec.idleTimer !== undefined) return
    rec.idleTimer = setTimeout(() => {
      rec.idleTimer = null
      if (rec.users.size === 0 && !closed && rec.mcpDisposer !== undefined) void stopGlobalInstance(rec)
    }, idleTtlMs)
    if (typeof rec.idleTimer.unref === 'function') rec.idleTimer.unref()
  }

  async function stopGlobalInstance(rec) {
    if (rec.idleTimer !== null && rec.idleTimer !== undefined) {
      clearTimeout(rec.idleTimer)
      rec.idleTimer = null
    }
    if (rec.mcpDisposer !== undefined) {
      const dispose = rec.mcpDisposer
      rec.mcpDisposer = undefined
      try { await dispose() } catch (error) { warn(`[context-enhance] MCP unmount failed for ${rec.id}: ${messageOf(error)}`) }
    }
  }

  /** First use: start the single global instance (or reuse the external one) and count this session. */
  function ensureGlobalInstance(provider, agent) {
    let rec = globalRegistrations.get(provider.id)
    if (rec === undefined) rec = planGlobalProvider(provider)
    if (agent !== undefined) rec.users.add(agent)
    if (rec.idleTimer !== null && rec.idleTimer !== undefined) {
      clearTimeout(rec.idleTimer)
      rec.idleTimer = null
    }
    if (rec.source === 'external' && !isReusableExternal(rec.serverName)) {
      // The external server vanished while idle: fall back to our own instance.
      rec.source = 'hub'
      rec.serverName = provider.serverName
      rec.mcpDisposer = undefined
    }
    if (rec.error === null && rec.source !== 'external' && rec.mcpDisposer === undefined) {
      try {
        rec.mcpDisposer = ctx.mcpManager.register(rec.serverName, buildEntry(provider, undefined))
      } catch (error) {
        rec.error = `MCP 注册失败：${messageOf(error)}`
      }
    }
    return rec
  }

  async function stopGlobalProvider(id) {
    const rec = globalRegistrations.get(id)
    if (rec === undefined) return
    globalRegistrations.delete(id)
    await stopGlobalInstance(rec)
    rec.users.clear()
    for (const dispose of rec.skillDisposers.reverse()) {
      try { await dispose() } catch (error) { warn(`[context-enhance] skill unmount failed for ${id}: ${messageOf(error)}`) }
    }
  }

  async function reconcileGlobalOnce() {
    for (const provider of globalProviders()) {
      if (closed) return
      const want = enabledOf(provider.id)
      const rec = globalRegistrations.get(provider.id)
      if (!want) {
        if (rec !== undefined) await stopGlobalProvider(provider.id)
        continue
      }
      if (rec === undefined) {
        planGlobalProvider(provider)
        continue
      }
      if (rec.source === 'external' && !isReusableExternal(rec.serverName)) {
        await stopGlobalProvider(provider.id)
        planGlobalProvider(provider)
      }
    }
  }

  // ---------------------------------------------------------------- project

  function agentStateOf(agent) {
    let state = agents.get(agent)
    if (state === undefined) {
      // A registration scope keyed by the agent object: registrations made
      // through this context land in that agent's layer, while this hub keeps
      // ownership of their lifetime. `agent.ctx` itself does not expose every
      // service to third-party plugins, so the hub's injected API is used.
      const scope = typeof createScope === 'function' ? createScope(ctx, agent) : undefined
      state = {
        agent,
        scope,
        assignments: new Map(),
        restrictDispose: undefined,
        denyKey: '',
      }
      agents.set(agent, state)
    }
    return state
  }

  function readCwd(agent) {
    try {
      const service = ctx.get('workingDirectory')
      if (service && typeof service.get === 'function') {
        const cwd = service.get(agent.session)
        if (typeof cwd === 'string' && cwd !== '') return cwd
      }
    } catch { /* fall through to the session header */ }
    try {
      const cwd = agent?.session?.header?.cwd
      if (typeof cwd === 'string' && cwd !== '') return cwd
    } catch { /* ignore */ }
    return undefined
  }

  function disposeSkillDisposers(assignment) {
    for (const dispose of assignment.skillDisposers.reverse()) {
      try { dispose() } catch (error) { warn(`[context-enhance] skill unmount failed: ${messageOf(error)}`) }
    }
    assignment.skillDisposers = []
  }

  function scheduleIdle(inst) {
    if (inst.users.size > 0 || (inst.idleTimer !== null && inst.idleTimer !== undefined)) return
    inst.idleTimer = setTimeout(() => {
      inst.idleTimer = null
      if (inst.users.size === 0 && !closed) void disposeInstance(inst)
    }, idleTtlMs)
    if (typeof inst.idleTimer.unref === 'function') inst.idleTimer.unref()
  }

  function ensureInstanceFor(provider, root) {
    let map = instances.get(provider.id)
    if (map === undefined) { map = new Map(); instances.set(provider.id, map) }
    const key = poolKey(root)
    let inst = map.get(key)
    if (inst !== undefined) {
      if (inst.idleTimer !== null && inst.idleTimer !== undefined) {
        clearTimeout(inst.idleTimer)
        inst.idleTimer = null
      }
      return inst
    }
    inst = {
      providerId: provider.id,
      key,
      root,
      serverName: projectServerName(provider, key),
      mcpDisposer: undefined,
      error: null,
      warnings: [],
      users: new Set(),
      idleTimer: null,
    }
    map.set(key, inst)
    try {
      inst.mcpDisposer = ctx.mcpManager.register(inst.serverName, buildEntry(provider, root))
    } catch (error) {
      inst.error = `MCP 注册失败：${messageOf(error)}`
    }
    return inst
  }

  function unbindAssignment(state, providerId) {
    const assignment = state.assignments.get(providerId)
    if (assignment === undefined) return undefined
    state.assignments.delete(providerId)
    assignment.instance.users.delete(state.agent)
    disposeSkillDisposers(assignment)
    if (assignment.instance.users.size === 0) scheduleIdle(assignment.instance)
    return assignment
  }

  function assignAgentProvider(state, provider) {
    const cwd = readCwd(state.agent)
    if (cwd === undefined) return
    let root
    try { root = resolveProjectRoot(provider, cwd) } catch (error) { warn(`[context-enhance] could not resolve project root for ${provider.id}: ${messageOf(error)}`); return }
    const inst = ensureInstanceFor(provider, root)
    const existing = state.assignments.get(provider.id)
    if (existing !== undefined && existing.instance === inst) {
      inst.users.add(state.agent)
      return
    }
    if (existing !== undefined) unbindAssignment(state, provider.id)

    const assignment = { providerId: provider.id, instance: inst, skillDisposers: [], warnings: [] }
    try {
      const skillApi = state.scope?.ctx?.skills
      if (skillApi === undefined || typeof skillApi.register !== 'function') {
        throw new Error('skills service is unavailable in the agent scope')
      }
      for (const skill of provider.skills) {
        try {
          const dispose = skillApi.register(buildSkillRegistration(provider, skill, inst.serverName))
          assignment.skillDisposers.push(dispose)
        } catch (error) {
          assignment.warnings.push(`技能 ${skill.name} 注册失败：${messageOf(error)}`)
        }
      }
    } catch (error) {
      assignment.warnings.push(`技能注册失败：${messageOf(error)}`)
    }
    inst.users.add(state.agent)
    state.assignments.set(provider.id, assignment)
  }

  async function disposeInstance(inst) {
    // Only remove the exact live instance; a replacement under the same key must stay.
    const map = instances.get(inst.providerId)
    if (map !== undefined && map.get(inst.key) === inst) map.delete(inst.key)
    if (map !== undefined && map.size === 0) instances.delete(inst.providerId)
    if (inst.idleTimer !== null && inst.idleTimer !== undefined) {
      clearTimeout(inst.idleTimer)
      inst.idleTimer = null
    }
    // A forced stop may race a still-assigned agent; unbind defensively.
    for (const state of [...agents.values()]) {
      const assignment = state.assignments.get(inst.providerId)
      if (assignment !== undefined && assignment.instance === inst) {
        state.assignments.delete(inst.providerId)
        disposeSkillDisposers(assignment)
      }
    }
    inst.users.clear()
    if (inst.mcpDisposer !== undefined) {
      try { await inst.mcpDisposer() } catch (error) { warn(`[context-enhance] project MCP unmount failed for ${inst.serverName}: ${messageOf(error)}`) }
      inst.mcpDisposer = undefined
    }
    refreshRestrictions()
  }

  async function stopProjectProvider(providerId) {
    for (const state of [...agents.values()]) unbindAssignment(state, providerId)
    const map = instances.get(providerId)
    if (map !== undefined) {
      const list = [...map.values()]
      for (const inst of list) {
        if (inst.idleTimer !== null && inst.idleTimer !== undefined) {
          clearTimeout(inst.idleTimer)
          inst.idleTimer = null
        }
        inst.users.clear()
        if (inst.mcpDisposer !== undefined) {
          try { await inst.mcpDisposer() } catch (error) { warn(`[context-enhance] project MCP unmount failed for ${inst.serverName}: ${messageOf(error)}`) }
          inst.mcpDisposer = undefined
        }
      }
      if (instances.get(providerId) === map) instances.delete(providerId)
    }
    refreshRestrictions()
  }

  function instanceSummary(inst, byName, tools) {
    if (inst.error !== null) return { phase: 'error', message: inst.error, toolCount: null }
    const entry = byName.get(inst.serverName)
    if (entry !== undefined) {
      const summary = summarizeStatus(entry.status)
      if (summary.phase === 'ready') {
        const prefix = `mcp__${inst.serverName}__`
        const count = tools.filter(name => name.startsWith(prefix)).length
        return { phase: 'ready', toolCount: summary.toolCount ?? count, message: null }
      }
      return { phase: summary.phase, message: summary.message ?? null, toolCount: null }
    }
    // The manager may not list the entry for a moment, or a standalone-shaped
    // registration can be visible only through its tools.
    const prefix = `mcp__${inst.serverName}__`
    const count = tools.filter(name => name.startsWith(prefix)).length
    if (count > 0) return { phase: 'ready', toolCount: count, message: null }
    return { phase: 'starting', message: null, toolCount: null }
  }

  /**
   * Per-agent visibility: hide every project MCP tool that does not belong to
   * the agent's own assignments. Tool names are exact, so the deny list is
   * rebuilt whenever a server connects or assignments change.
   */
  function refreshRestrictions() {
    if (closed) return
    const tools = toolNames()
    const allInstances = []
    for (const provider of projectProviders()) {
      const map = instances.get(provider.id)
      if (map !== undefined) allInstances.push(...map.values())
    }
    for (const state of [...agents.values()]) {
      if (!agents.has(state.agent)) continue
      const own = new Set()
      for (const assignment of state.assignments.values()) own.add(assignment.instance.serverName)
      let deny = []
      for (const inst of allInstances) {
        if (own.has(inst.serverName)) continue
        const prefix = `mcp__${inst.serverName}__`
        deny.push(...tools.filter(name => name.startsWith(prefix)))
      }
      deny = [...new Set(deny)].sort()
      const deniedKey = deny.join('\n')
      if (deniedKey === state.denyKey) continue
      if (state.restrictDispose !== undefined) {
        try { state.restrictDispose() } catch (error) { warn(`[context-enhance] could not lift a tool restriction: ${messageOf(error)}`) }
        state.restrictDispose = undefined
      }
      state.denyKey = ''
      if (deny.length === 0) continue
      try {
        const toolsApi = state.scope?.ctx?.tools
        if (toolsApi === undefined || typeof toolsApi.restrict !== 'function') {
          throw new Error('tools service is unavailable in the agent scope')
        }
        state.restrictDispose = toolsApi.restrict({ deny })
        state.denyKey = deniedKey
      } catch (error) {
        warn(`[context-enhance] could not restrict project tools: ${messageOf(error)}`)
      }
    }
  }

  function handleAgentCreated(agent) {
    if (closed || agent === undefined || agent === null) return
    // Create state only. Processes are lazy: they start on agent/inbox/claimed
    // or the fallback agent/pre-step when this session actually takes a turn.
    agentStateOf(agent)
    refreshRestrictions()
  }

  /** The session is about to run a model step: start/reuse what its enabled providers need. */
  function activateAgent(agent) {
    if (closed || agent === undefined || agent === null) return
    const state = agentStateOf(agent)
    for (const provider of globalProviders()) {
      if (enabledOf(provider.id)) ensureGlobalInstance(provider, agent)
    }
    for (const provider of projectProviders()) {
      if (enabledOf(provider.id)) assignAgentProvider(state, provider)
    }
    refreshRestrictions()
  }

  function handleAgentDisposed(agent) {
    for (const rec of globalRegistrations.values()) {
      if (rec.users.delete(agent)) scheduleGlobalIdle(rec)
    }
    const state = agents.get(agent)
    if (state === undefined) return
    agents.delete(agent)
    if (state.restrictDispose !== undefined) {
      try { state.restrictDispose() } catch (error) { warn(`[context-enhance] could not lift a tool restriction: ${messageOf(error)}`) }
      state.restrictDispose = undefined
    }
    state.denyKey = ''
    const involved = []
    for (const providerId of [...state.assignments.keys()]) {
      const assignment = unbindAssignment(state, providerId)
      if (assignment !== undefined) involved.push(assignment.instance)
    }
    for (const inst of involved) {
      if (inst.users.size === 0) scheduleIdle(inst)
    }
    if (state.scope !== undefined) {
      void Promise.resolve(state.scope.dispose()).catch(error => { warn(`[context-enhance] agent scope disposal failed: ${messageOf(error)}`) })
    }
    refreshRestrictions()
  }

  function syncAgentsFromService() {
    let service
    try { service = ctx.get('agents') } catch { service = undefined }
    if (service === undefined || service === null || typeof service.list !== 'function') return
    let live = []
    try { live = service.list() } catch { live = [] }
    for (const agent of live) {
      if (agent !== undefined && agent !== null) agentStateOf(agent)
    }
  }

  async function reconcileProjectOnce() {
    // Track every live agent, but do not bind project providers here: binding
    // (and starting a process) is lazy and happens on the session's turn.
    syncAgentsFromService()
    for (const provider of projectProviders()) {
      if (closed) return
      if (!enabledOf(provider.id)) {
        const hasInstances = instances.has(provider.id)
        let hasAssignment = false
        for (const state of agents.values()) if (state.assignments.has(provider.id)) { hasAssignment = true; break }
        if (hasInstances || hasAssignment) await stopProjectProvider(provider.id)
      }
    }
    refreshRestrictions()
  }

  // ------------------------------------------------------------- reconcile

  async function reconcileOnce() {
    if (closed) return
    await reconcileGlobalOnce()
    if (closed) return
    await reconcileProjectOnce()
  }

  /** Serialize every reconciliation; return a promise for this turn's pass. */
  function reconcile() {
    if (closed) return Promise.resolve()
    const run = chain.then(() => reconcileOnce())
    chain = run.catch(error => { warn(`[context-enhance] reconcile failed: ${messageOf(error)}`) })
    return run
  }

  // ---------------------------------------------------------------- views

  function providerBase(provider) {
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
    }
  }

  function providerViewGlobal(provider, byName, tools) {
    const view = providerBase(provider)
    const rec = globalRegistrations.get(provider.id)
    view.serverName = rec?.serverName ?? provider.serverName
    view.mcpSource = rec === undefined ? null : (rec.source === 'external' ? 'external' : (rec.mcpDisposer !== undefined ? 'hub' : null))
    if (!view.enabled) return view
    if (rec === undefined) { view.phase = 'waiting'; return view }
    view.warnings = [...rec.warnings]
    if (rec.error !== null) {
      view.phase = 'error'
      view.message = rec.error
      return view
    }
    if (rec.source !== 'external' && rec.mcpDisposer === undefined) {
      // Enabled and ready to start, but no session has used it yet (or the idle
      // grace period ended). Nothing is running for this provider right now.
      view.phase = 'waiting'
      return view
    }
    const entry = byName.get(rec.serverName)
    if (entry === undefined && rec.source === 'external') {
      // A standalone mcp-client row is not in mcpManager.list(); its tools are
      // the only status source we have for it.
      const prefix = `mcp__${rec.serverName}__`
      const count = tools.filter(name => name.startsWith(prefix)).length
      if (count > 0) { view.phase = 'ready'; view.toolCount = count } else view.phase = 'reconnecting'
      return view
    }
    const summary = summarizeStatus(entry?.status)
    view.phase = summary.phase
    if (summary.toolCount !== undefined) view.toolCount = summary.toolCount
    if (summary.message !== undefined) view.message = summary.message
    return view
  }

  function providerViewProject(provider, byName, tools) {
    const view = providerBase(provider)
    view.serverName = provider.serverName
    view.mcpSource = null
    view.instances = []
    if (!view.enabled) return view
    const map = instances.get(provider.id)
    const list = map === undefined ? [] : [...map.values()].sort((a, b) => a.root.localeCompare(b.root))
    if (list.length === 0) {
      view.phase = 'waiting'
      return view
    }
    const entries = list.map(inst => {
      const summary = instanceSummary(inst, byName, tools)
      return {
        root: inst.root,
        serverName: inst.serverName,
        phase: summary.phase,
        toolCount: summary.toolCount ?? null,
        message: summary.message ?? null,
        agents: inst.users.size,
      }
    })
    view.instances = entries
    view.toolCount = entries.reduce((sum, entry) => sum + (entry.toolCount ?? 0), 0)
    const failed = entries.find(entry => entry.phase === 'failed' || entry.phase === 'error')
    const reconnecting = entries.find(entry => entry.phase === 'reconnecting')
    if (failed !== undefined) {
      view.phase = 'failed'
      view.message = failed.message
    } else if (reconnecting !== undefined) {
      view.phase = 'reconnecting'
      view.message = reconnecting.message
    } else if (entries.some(entry => entry.phase === 'starting')) {
      view.phase = 'starting'
    } else {
      view.phase = 'ready'
    }
    view.warnings = [...new Set(entries.map(entry => entry.message).filter(message => typeof message === 'string' && message !== ''))]
    return view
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
      providers: providers.map(provider => (
        provider.scope === 'project'
          ? providerViewProject(provider, byName, tools)
          : providerViewGlobal(provider, byName, tools)
      )),
      problems: problems.map(problem => ({ id: problem.id, message: problem.message })),
    }
  }

  // ------------------------------------------------------------- commands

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
    if (provider.scope === 'project') {
      const usingAgents = [...agents.values()].filter(state => state.assignments.has(id)).map(state => state.agent)
      await stopProjectProvider(id)
      for (const agent of usingAgents) {
        try { activateAgent(agent) } catch (error) { warn(`[context-enhance] retry rebind failed: ${messageOf(error)}`) }
      }
      await reconcile()
      return state()
    }
    const rec = globalRegistrations.get(id)
    if (rec?.source === 'external') {
      try { await ctx.mcpManager.restart(rec.serverName) } catch (error) {
        throw new HubError('RETRY_FAILED', `重试失败：${messageOf(error)}`, 500)
      }
      return state()
    }
    const users = rec === undefined ? [] : [...rec.users]
    await stopGlobalProvider(id)
    await reconcile()
    for (const agent of users) {
      try { activateAgent(agent) } catch (error) { warn(`[context-enhance] retry rebind failed: ${messageOf(error)}`) }
    }
    return state()
  }

  async function shutdown() {
    for (const id of [...globalRegistrations.keys()]) await stopGlobalProvider(id)
    for (const provider of projectProviders()) await stopProjectProvider(provider.id)
    for (const state of [...agents.values()]) {
      if (state.restrictDispose !== undefined) {
        try { state.restrictDispose() } catch { /* ignore */ }
        state.restrictDispose = undefined
      }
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
