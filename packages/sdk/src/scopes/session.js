/**
 * Session loading strategy.
 *
 * One MCP instance per live DSH session (Agent). It starts on the session's
 * first model turn, uses the session working directory as cwd, and stops when
 * the session is disposed. This is the right scope for providers whose state
 * is keyed by a process-local session id (for a provider without a
 * native DSH adapter): sharing one process across sessions would mix state.
 *
 * Instances are host-registered MCP servers, so their tools are visible from
 * the shared registry. The strategy keeps per-agent visibility aligned with
 * `tools.restrict`: a session sees its own instance's tools plus any tools
 * inherited from other scopes; tools of other sessions' instances are denied.
 */
import { createHash } from 'node:crypto'
import { buildSkillRegistration } from '../skills.js'
import {
  canonicalDir, loc, MAX_INSTANCE_NAME, messageOf, readSessionCwd, readSessionId, summarizeStatus,
} from './shared.js'

export const sessionScopeId = 'session'

export const sessionPresentation = {
  badge: loc('Session-level', '会话级'),
  waiting: loc('Enabled · starts for each session', '已开启 · 按会话启动'),
  detail: loc(
    'One MCP process per live session, started on its first model turn and stopped with the session. Sessions do not share this instance.',
    '每个 live 会话一个独立 MCP 进程，在会话首次模型回合时启动，随会话结束而停止；不同会话不共享实例。',
  ),
  ready: loc(
    'MCP connected · {sessions} session(s) · {count} tools',
    'MCP 已连接 · {sessions} 个会话 · {count} 个工具',
  ),
  showDetailWhenActive: true,
  showSkillsLoaded: false,
}

/** Validate session-scope-specific manifest constraints during catalog load. */
export function normalizeSessionManifest(manifest, id) {
  if (manifest.mcp.transport !== 'stdio') {
    throw new Error(`provider "${id}" uses session scope, which requires the stdio transport`)
  }
  return {}
}

/** A unique MCP serverName for one provider + session instance. */
function sessionServerName(provider, agent, seq) {
  const digest = createHash('sha256').update(`${provider.id}\0${String(agent.id)}\0${seq}`).digest('hex').slice(0, 12)
  const suffix = `-${digest}`
  const room = Math.max(1, MAX_INSTANCE_NAME - suffix.length)
  const prefix = provider.serverName.slice(0, room).replace(/[-_]+$/, '') || 'mcp'
  return `${prefix}${suffix}`
}

export function createSessionScope({ host, providers }) {
  const { ctx } = host

  /** provider id -> Map(agent -> instance). */
  const instances = new Map()
  /** live agent -> its per-provider bindings and visibility state. */
  const bindings = new Map()
  let instanceSeq = 0
  let disposed = false

  const warn = host.warn
  const enabledOf = id => host.enabledOf(id)

  function bindingOf(agent, state) {
    let binding = bindings.get(agent)
    if (binding === undefined) {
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

  function ensureInstanceFor(provider, agent, root) {
    let map = instances.get(provider.id)
    if (map === undefined) { map = new Map(); instances.set(provider.id, map) }
    let inst = map.get(agent)
    if (inst !== undefined) return inst
    inst = {
      providerId: provider.id,
      agent,
      cwd: root,
      serverName: sessionServerName(provider, agent, ++instanceSeq),
      mcpDisposer: undefined,
      error: null,
      warnings: [],
      users: new Set(),
    }
    map.set(agent, inst)
    try {
      // A session id the provider can share with its hook processes: the
      // upstream hook protocol reads it from the host's session env var, so
      // both the MCP server and every hook call address the same journal rows.
      const sessionId = readSessionId(agent)
      const env = sessionId === undefined
        ? undefined
        : { CLAUDE_PROJECT_DIR: root, CLAUDE_CODE_SESSION_ID: sessionId }
      inst.mcpDisposer = ctx.mcpManager.register(inst.serverName, host.buildEntry(provider, { cwd: root, env }))
    } catch (error) {
      inst.error = `MCP 注册失败：${messageOf(error)}`
    }
    return inst
  }

  function disposeRestriction(binding) {
    if (binding.restrictDispose !== undefined) {
      try { binding.restrictDispose() } catch (error) { warn(`[context-enhance] could not lift a tool restriction: ${messageOf(error)}`) }
      binding.restrictDispose = undefined
    }
    binding.denyKey = ''
  }

  function unbindAssignment(binding, providerId) {
    const assignment = binding.assignments.get(providerId)
    if (assignment === undefined) return undefined
    binding.assignments.delete(providerId)
    assignment.instance.users.delete(binding.agent)
    disposeSkillDisposers(assignment)
    host.detachCapabilities?.(binding.agent, providerId)
    return assignment
  }

  function assignAgentProvider(binding, provider) {
    const cwd = readSessionCwd(ctx, binding.agent)
    if (cwd === undefined) return
    let root
    try { root = canonicalDir(cwd) } catch (error) {
      warn(`[context-enhance] could not resolve session cwd for ${provider.id}: ${messageOf(error)}`)
      return
    }
    const existing = binding.assignments.get(provider.id)
    if (existing !== undefined) {
      if (existing.instance.cwd === root) {
        existing.instance.users.add(binding.agent)
        return
      }
      // The session moved to another directory: this provider's instance is
      // dedicated to this agent, so replace it on the next model step.
      const old = unbindAssignment(binding, provider.id)
      if (old !== undefined) void disposeInstance(old.instance)
    }
    const inst = ensureInstanceFor(provider, binding.agent, root)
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
    host.attachCapabilities?.(binding.agent, provider, { serverName: inst.serverName, cwd: root, scope: 'session' })
  }

  async function disposeInstance(inst) {
    const map = instances.get(inst.providerId)
    if (map !== undefined && map.get(inst.agent) === inst) map.delete(inst.agent)
    if (map !== undefined && map.size === 0) instances.delete(inst.providerId)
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
      try { await inst.mcpDisposer() } catch (error) { warn(`[context-enhance] session MCP unmount failed for ${inst.serverName}: ${messageOf(error)}`) }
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
        inst.users.clear()
        if (inst.mcpDisposer !== undefined) {
          try { await inst.mcpDisposer() } catch (error) { warn(`[context-enhance] session MCP unmount failed for ${inst.serverName}: ${messageOf(error)}`) }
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
      return {
        phase: summary.phase,
        message: summary.message ?? null,
        toolCount: null,
        retryable: summary.retryable === true && inst.users.size > 0,
      }
    }
    const prefix = `mcp__${inst.serverName}__`
    const count = tools.filter(name => name.startsWith(prefix)).length
    if (count > 0) return { phase: 'ready', toolCount: count, message: null }
    return { phase: 'starting', message: null, toolCount: null }
  }

  /**
   * Per-session visibility: hide every session-scoped tool except the ones
   * this agent owns, and always hide the provider's manifest-denied tools.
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
        warn(`[context-enhance] could not restrict session tools: ${messageOf(error)}`)
      }
    }
  }

  function onAgentCreated(agent, state) {
    if (disposed) return
    bindingOf(agent, state)
    refreshRestrictions()
  }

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
    const involved = []
    for (const providerId of [...binding.assignments.keys()]) {
      const assignment = unbindAssignment(binding, providerId)
      if (assignment !== undefined) involved.push(assignment.instance)
    }
    for (const inst of involved) {
      if (inst.users.size === 0) void disposeInstance(inst)
    }
    refreshRestrictions()
  }

  async function reconcile() {
    for (const provider of providers) {
      if (disposed) return
      if (!enabledOf(provider.id)) {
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

  function view(provider, { byName, tools }) {
    const result = {
      serverName: provider.serverName,
      mcpSource: null,
      instances: [],
    }
    if (!enabledOf(provider.id)) return result
    const map = instances.get(provider.id)
    const list = map === undefined
      ? []
      : [...map.values()].sort((a, b) => `${a.cwd}\0${String(a.agent.id)}`.localeCompare(`${b.cwd}\0${String(b.agent.id)}`))
    if (list.length === 0) {
      result.phase = 'waiting'
      return result
    }
    const entries = list.map(inst => {
      const summary = instanceSummary(inst, byName, tools)
      return {
        root: inst.cwd,
        serverName: inst.serverName,
        phase: summary.phase,
        toolCount: summary.toolCount ?? null,
        message: summary.message ?? null,
        agents: inst.users.size,
        retryable: summary.retryable === true,
      }
    })
    result.instances = entries
    result.toolCount = entries.reduce((sum, entry) => sum + (entry.toolCount ?? 0), 0)
    const failed = entries.find(entry => entry.phase === 'failed' || entry.phase === 'error')
    const reconnecting = entries.find(entry => entry.phase === 'reconnecting')
    if (failed !== undefined) {
      result.phase = 'failed'
      result.message = failed.message
      result.retryable = failed.retryable === true
    } else if (reconnecting !== undefined) {
      result.phase = 'reconnecting'
      result.message = reconnecting.message
    } else if (entries.some(entry => entry.phase === 'starting')) {
      result.phase = 'starting'
    } else {
      result.phase = 'ready'
    }
    result.warnings = [...new Set(entries.map(entry => entry.message).filter(message => typeof message === 'string' && message !== ''))]
    return result
  }

  async function shutdown() {
    disposed = true
    for (const provider of providers) await stopProvider(provider.id)
    for (const binding of bindings.values()) disposeRestriction(binding)
    bindings.clear()
    instances.clear()
  }

  return {
    scope: sessionScopeId,
    presentation: sessionPresentation,
    reconcile,
    activate,
    onAgentCreated,
    onAgentDisposed,
    retry,
    view,
    shutdown,
  }
}
