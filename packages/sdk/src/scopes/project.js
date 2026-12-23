/**
 * Project loading strategy.
 *
 * One MCP instance is pooled per canonical project root. Nothing starts from
 * the switch or from opening a session: a live agent's first model turn binds
 * it to its project's instance. Sessions in the same root share that instance
 * (reference counted); each session receives the provider's skills through its
 * own agent scope and can only see its own project's MCP tools.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { buildSkillRegistration } from '../skills.js'
import { canonicalDir, loc, MAX_INSTANCE_NAME, messageOf, readSessionCwd, summarizeStatus } from './shared.js'

export const projectScopeId = 'project'

export const projectPresentation = {
  badge: loc('Project-level', '项目级'),
  waiting: loc('Enabled · starts for a session workspace', '已开启 · 按会话项目根启动'),
  detail: loc(
    'One MCP process per project root; sessions in the same project share it. Instances start when a session takes a model turn.',
    '每个项目根目录一个 MCP 进程，同一项目的会话共享它；会话发起模型回合时启动。',
  ),
  ready: loc(
    'MCP connected · {projects} project(s) · {count} tools',
    'MCP 已连接 · {projects} 个项目 · {count} 个工具',
  ),
  showDetailWhenActive: true,
  showSkillsLoaded: false,
}

/** Validate and extract project-scope-only manifest fields during catalog load. */
export function normalizeProjectManifest(manifest, id) {
  if (manifest.mcp.transport !== 'stdio') {
    throw new Error(`provider "${id}" uses project scope, which requires the stdio transport`)
  }
  const projectRoot = typeof manifest.projectRoot === 'string' ? manifest.projectRoot : 'cwd'
  if (!['cwd', 'git', 'serena'].includes(projectRoot)) {
    throw new Error(`provider "${id}" projectRoot must be "cwd", "git" or "serena"`)
  }
  return { projectRoot }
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

export function createProjectScope({ host, providers }) {
  const { ctx } = host

  /** provider id -> Map(pool key -> instance). */
  const instances = new Map()
  /** live agent -> its per-project bindings and tool visibility state. */
  const bindings = new Map()
  let disposed = false

  const warn = host.warn
  const enabledOf = id => host.enabledOf(id)

  function bindingOf(agent, state) {
    let binding = bindings.get(agent)
    if (binding === undefined) {
      // `state.scope` is a registration scope keyed by the agent object:
      // registrations made through it land in that agent's layer, while this
      // strategy keeps ownership of their lifetime.
      binding = {
        agent,
        scope: state?.scope,
        assignments: new Map(),
        restrictDispose: undefined,
        denyKey: '',
      }
      bindings.set(agent, binding)
    } else if (state !== undefined) {
      binding.scope = state.scope
    }
    return binding
  }

  function disposeSkillDisposers(assignment) {
    for (const dispose of assignment.skillDisposers.reverse()) {
      try { dispose() } catch (error) { warn(`[context-enhance] skill unmount failed: ${messageOf(error)}`) }
    }
    assignment.skillDisposers = []
  }

  function scheduleIdle(inst) {
    if (disposed || inst.users.size > 0 || (inst.idleTimer !== null && inst.idleTimer !== undefined)) return
    inst.idleTimer = setTimeout(() => {
      inst.idleTimer = null
      if (inst.users.size === 0 && !disposed) void disposeInstance(inst)
    }, host.idleTtlMs)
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
    return inst
  }

  /** Register the project MCP instance; gated providers postpone this until ready. */
  function startInstance(provider, inst) {
    if (inst.error !== null || inst.mcpDisposer !== undefined) return
    try {
      inst.mcpDisposer = ctx.mcpManager.register(inst.serverName, host.buildEntry(provider, { cwd: inst.root }))
    } catch (error) {
      inst.error = `MCP 注册失败：${messageOf(error)}`
    }
  }

  /**
   * Trigger (or reuse) the provider's background initialization for this
   * project and start the MCP instance when its gate allows it.
   */
  function ensureBootstrapFor(provider, inst, agent) {
    const gate = host.ensureBootstrap === undefined || typeof provider.bootstrap !== 'string'
      ? undefined
      : host.ensureBootstrap(provider, inst.root, agent)
    if (gate !== undefined && gate.gated === true && gate.state !== 'ready') {
      void gate.settled.then(finalState => {
        if (finalState !== 'ready') return
        if (disposed || !enabledOf(provider.id)) return
        if (instances.get(provider.id)?.get(inst.key) !== inst) return
        startInstance(provider, inst)
        refreshRestrictions()
      })
      return
    }
    startInstance(provider, inst)
  }

  function unbindAssignment(binding, providerId) {
    const assignment = binding.assignments.get(providerId)
    if (assignment === undefined) return undefined
    binding.assignments.delete(providerId)
    assignment.instance.users.delete(binding.agent)
    disposeSkillDisposers(assignment)
    host.detachCapabilities?.(binding.agent, providerId)
    if (assignment.instance.users.size === 0) scheduleIdle(assignment.instance)
    return assignment
  }

  function assignAgentProvider(binding, provider) {
    const cwd = readSessionCwd(ctx, binding.agent)
    if (cwd === undefined) return
    let root
    try {
      root = resolveProjectRoot(provider, cwd)
    } catch (error) {
      warn(`[context-enhance] could not resolve project root for ${provider.id}: ${messageOf(error)}`)
      return
    }
    const inst = ensureInstanceFor(provider, root)
    const existing = binding.assignments.get(provider.id)
    if (existing !== undefined && existing.instance === inst) {
      inst.users.add(binding.agent)
      ensureBootstrapFor(provider, inst, binding.agent)
      return
    }
    if (existing !== undefined) unbindAssignment(binding, provider.id)

    const assignment = { providerId: provider.id, instance: inst, skillDisposers: [], warnings: [] }
    try {
      const skillApi = binding.scope?.ctx?.skills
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
    inst.users.add(binding.agent)
    binding.assignments.set(provider.id, assignment)
    host.attachCapabilities?.(binding.agent, provider, { serverName: inst.serverName, cwd: root, scope: 'project' })
    ensureBootstrapFor(provider, inst, binding.agent)
  }

  function disposeRestriction(binding) {
    if (binding.restrictDispose !== undefined) {
      try { binding.restrictDispose() } catch (error) { warn(`[context-enhance] could not lift a tool restriction: ${messageOf(error)}`) }
      binding.restrictDispose = undefined
    }
    binding.denyKey = ''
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
    for (const binding of [...bindings.values()]) {
      const assignment = binding.assignments.get(inst.providerId)
      if (assignment !== undefined && assignment.instance === inst) {
        binding.assignments.delete(inst.providerId)
        disposeSkillDisposers(assignment)
        host.detachCapabilities?.(binding.agent, inst.providerId)
      }
    }
    inst.users.clear()
    if (inst.mcpDisposer !== undefined) {
      try { await inst.mcpDisposer() } catch (error) { warn(`[context-enhance] project MCP unmount failed for ${inst.serverName}: ${messageOf(error)}`) }
      inst.mcpDisposer = undefined
    }
    refreshRestrictions()
  }

  async function stopProvider(providerId) {
    for (const binding of [...bindings.values()]) unbindAssignment(binding, providerId)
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
    if (inst.mcpDisposer === undefined) {
      // Enabled and assigned, but its initialization gate has not let the
      // instance start yet (the bootstrap card explains the state).
      return { phase: 'waiting', message: null, toolCount: null }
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
    if (disposed) return
    const tools = host.toolNames()
    const allInstances = []
    for (const provider of providers) {
      const map = instances.get(provider.id)
      if (map !== undefined) allInstances.push(...map.values())
    }
    for (const binding of [...bindings.values()]) {
      if (!bindings.has(binding.agent)) continue
      const own = new Set()
      for (const assignment of binding.assignments.values()) own.add(assignment.instance.serverName)
      let deny = []
      for (const inst of allInstances) {
        if (own.has(inst.serverName)) continue
        const prefix = `mcp__${inst.serverName}__`
        deny.push(...tools.filter(name => name.startsWith(prefix)))
      }
      for (const assignment of binding.assignments.values()) {
        const provider = providers.find(candidate => candidate.id === assignment.providerId)
        for (const raw of provider?.tools?.deny ?? []) deny.push(`mcp__${assignment.instance.serverName}__${raw}`)
      }
      deny = [...new Set(deny)].sort()
      const deniedKey = deny.join('\n')
      if (deniedKey === binding.denyKey) continue
      disposeRestriction(binding)
      if (deny.length === 0) continue
      try {
        const toolsApi = binding.scope?.ctx?.tools
        if (toolsApi === undefined || typeof toolsApi.restrict !== 'function') {
          throw new Error('tools service is unavailable in the agent scope')
        }
        binding.restrictDispose = toolsApi.restrict({ deny })
        binding.denyKey = deniedKey
      } catch (error) {
        warn(`[context-enhance] could not restrict project tools: ${messageOf(error)}`)
      }
    }
  }

  /** A session was opened: track it (and hide other projects' tools), but start nothing. */
  function onAgentCreated(agent, state) {
    if (disposed) return
    bindingOf(agent, state)
    refreshRestrictions()
  }

  /** The session is about to run a model step: bind/reuse what its enabled providers need. */
  function activate(agent, state) {
    if (disposed) return
    const binding = bindingOf(agent, state)
    for (const provider of providers) {
      if (enabledOf(provider.id)) assignAgentProvider(binding, provider)
    }
    refreshRestrictions()
  }

  function onAgentDisposed(agent) {
    const binding = bindings.get(agent)
    if (binding === undefined) return
    bindings.delete(agent)
    disposeRestriction(binding)
    for (const providerId of [...binding.assignments.keys()]) unbindAssignment(binding, providerId)
    refreshRestrictions()
  }

  /** Disable pass: stop instances of providers whose switch is off. */
  async function reconcile() {
    for (const provider of providers) {
      if (disposed) return
      if (!enabledOf(provider.id)) {
        host.cancelBootstrap?.(provider.id)
        const hasInstances = instances.has(provider.id)
        let hasAssignment = false
        for (const binding of bindings.values()) {
          if (binding.assignments.has(provider.id)) { hasAssignment = true; break }
        }
        if (hasInstances || hasAssignment) await stopProvider(provider.id)
      }
    }
    refreshRestrictions()
  }

  async function retry(provider) {
    const usingAgents = [...bindings.values()]
      .filter(binding => binding.assignments.has(provider.id))
      .map(binding => binding.agent)
    await stopProvider(provider.id)
    for (const agent of usingAgents) {
      if (disposed) return
      const state = host.agentState(agent)
      if (state === undefined) continue
      try { activate(agent, state) } catch (error) { warn(`[context-enhance] retry rebind failed: ${messageOf(error)}`) }
    }
    refreshRestrictions()
  }

  /** The live session a bootstrap question for this provider may be asked in. */
  function primaryAgent(provider) {
    for (const binding of bindings.values()) {
      if (binding.assignments.has(provider.id)) return binding.agent
    }
    return undefined
  }

  /** View fields for one provider (the hub adds the catalog/base fields). */
  function view(provider, { byName, tools }) {
    const result = {
      serverName: provider.serverName,
      mcpSource: null,
      instances: [],
    }
    if (!enabledOf(provider.id)) return result
    const map = instances.get(provider.id)
    const list = map === undefined ? [] : [...map.values()].sort((a, b) => a.root.localeCompare(b.root))
    if (list.length === 0) {
      result.phase = 'waiting'
      return result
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
    result.instances = entries
    result.toolCount = entries.reduce((sum, entry) => sum + (entry.toolCount ?? 0), 0)
    const failed = entries.find(entry => entry.phase === 'failed' || entry.phase === 'error')
    const reconnecting = entries.find(entry => entry.phase === 'reconnecting')
    const waiting = entries.find(entry => entry.phase === 'waiting')
    if (failed !== undefined) {
      result.phase = 'failed'
      result.message = failed.message
    } else if (reconnecting !== undefined) {
      result.phase = 'reconnecting'
      result.message = reconnecting.message
    } else if (entries.some(entry => entry.phase === 'starting')) {
      result.phase = 'starting'
    } else if (waiting !== undefined) {
      // Every project is still behind its initialization gate.
      result.phase = 'waiting'
    } else {
      result.phase = 'ready'
    }
    result.warnings = [...new Set(entries.map(entry => entry.message).filter(message => typeof message === 'string' && message !== ''))]
    return result
  }

  async function shutdown() {
    disposed = true
    for (const provider of providers) await stopProvider(provider.id)
    for (const binding of bindings.values()) {
      disposeRestriction(binding)
      for (const dispose of [...binding.assignments.values()].flatMap(assignment => assignment.skillDisposers)) {
        try { dispose() } catch { /* ignore */ }
      }
    }
    bindings.clear()
    instances.clear()
  }

  return {
    scope: projectScopeId,
    presentation: projectPresentation,
    reconcile,
    activate,
    onAgentCreated,
    onAgentDisposed,
    retry,
    view,
    shutdown,
    primaryAgent,
  }
}
