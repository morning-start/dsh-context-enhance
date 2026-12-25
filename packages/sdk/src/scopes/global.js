/**
 * Global loading strategy.
 *
 * One provider has at most one host-wide MCP instance. Enabling the provider
 * only registers its skills and reserves a server name; the process starts on
 * the first session turn that needs it and is shared by every session. The
 * instance is stopped after the last session releases it and the idle TTL has
 * passed. An already running external MCP server with the preferred name is
 * reused and never stopped by the hub.
 */
import { buildSkillRegistration } from '../skills.js'
import { HubError } from '../errors.js'
import { fallbackServerName, loc, messageOf, readSessionCwd, summarizeStatus } from './shared.js'
import { providerRootFor } from './root.js'

export const globalScopeId = 'global'

export const globalPresentation = {
  badge: loc('Global', '全局'),
  waiting: loc('Enabled · starts when a session uses it', '已开启 · 会话使用时启动'),
  detail: loc(
    'One global MCP instance shared by all sessions; starts on the first model turn after enabling and is reclaimed when idle.',
    '全局只保留一个 MCP 实例，所有会话共享；开启后的首个模型回合才启动，空闲后自动回收。',
  ),
  ready: loc('MCP connected · {count} tools', 'MCP 已连接 · {count} 个工具'),
  readyNoCount: loc('MCP connected', 'MCP 已连接'),
  showDetailWhenActive: false,
  showSkillsLoaded: true,
}

export function createGlobalScope({ host, providers }) {
  const { ctx } = host

  /** provider id -> registration record. */
  const records = new Map()
  /**
   * Server names a standalone mcp-client row holds before it publishes any
   * tools. DSH rejects a second instance with the same serverName per scope
   * ("already in use by another mcp-client instance"); once we learn the row
   * exists, reuse its name as an external server so the startup visibility
   * race cannot break the provider card.
   */
  const reservedNames = new Set()
  let disposed = false

  const warn = host.warn
  const enabledOf = id => host.enabledOf(id)

  /** Names of the tools currently visible from the global (unscoped) tool registry. */
  function toolNames() {
    return host.toolNames()
  }

  function hasServerTools(names, serverName) {
    const prefix = `mcp__${serverName}__`
    return names.some(name => name.startsWith(prefix))
  }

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
    if (reservedNames.has(serverName)) return true
    let entry
    try { entry = ctx.mcpManager.list().find(candidate => candidate.name === serverName) } catch { entry = undefined }
    if (entry !== undefined) {
      if (entry.configured === true) return entry.status?.state !== 'disabled'
      if (['connected', 'connecting', 'reconnecting', 'waiting-credentials', 'waiting-authorization'].includes(entry.status?.state)) return true
    }
    return hasServerTools(toolNames(), serverName)
  }

  /** Did the manager reject mounting our entry because another mcp-client owns its serverName? */
  function isMcpClientNameCollision(entry, serverName) {
    if (entry?.status?.state !== 'failed') return false
    const message = String(entry.status.lastError ?? '')
    return message.includes(`mcp-client: serverName "${serverName}" is already in use by another mcp-client instance`)
  }

  function managerEntry(serverName) {
    try { return ctx.mcpManager.list().find(entry => entry.name === serverName) } catch { return undefined }
  }

  /**
   * Register a global provider's skills and choose its MCP name, but do NOT
   * start the MCP server: a global instance starts lazily on the first session
   * turn that needs the provider.
   */
  function plan(provider) {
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
    records.set(provider.id, rec)

    try {
      if (isReusableExternal(provider.serverName)) {
        // Already served by another MCP row/process: reuse it when a turn needs it.
        rec.source = 'external'
        rec.serverName = provider.serverName
      } else {
        let list = []
        try { list = ctx.mcpManager.list() } catch (error) { warn(`[context-enhance] could not list MCP servers: ${messageOf(error)}`) }
        const taken = new Set(list.map(entry => entry.name))
        for (const name of reservedNames) taken.add(name)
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

  function scheduleIdle(rec) {
    if (disposed || rec.users.size > 0 || rec.source === 'external' || rec.mcpDisposer === undefined) return
    if (rec.idleTimer !== null && rec.idleTimer !== undefined) return
    rec.idleTimer = setTimeout(() => {
      rec.idleTimer = null
      if (rec.users.size === 0 && !disposed && rec.mcpDisposer !== undefined) void stopInstance(rec)
    }, host.idleTtlMs)
    if (typeof rec.idleTimer.unref === 'function') rec.idleTimer.unref()
  }

  async function stopInstance(rec) {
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

  /** Register the instance when needed and bind this session's capabilities. */
  function startInstance(provider, rec, agent) {
    if (rec.error === null && rec.source !== 'external' && rec.mcpDisposer === undefined) {
      try {
        rec.mcpDisposer = ctx.mcpManager.register(rec.serverName, host.buildEntry(provider))
      } catch (error) {
        rec.error = `MCP 注册失败：${messageOf(error)}`
      }
    }
    if (agent !== undefined && rec.error === null) {
      host.attachCapabilities?.(agent, provider, { serverName: rec.serverName, scope: 'global' })
    }
  }

  /** The project a session's workspace belongs to, by the shared per-provider rule. */
  function bootstrapRootFor(provider, agent) {
    const cwd = readSessionCwd(ctx, agent)
    if (cwd === undefined) return undefined
    try { return providerRootFor(provider, cwd) } catch { return undefined }
  }

  /** First use: start the single global instance (or reuse the external one) and count this session. */
  function ensure(provider, agent) {
    let rec = records.get(provider.id)
    if (rec === undefined) rec = plan(provider)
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

    // Gated providers must index each project before their MCP
    // instance is useful: start the bootstrap, and register the instance only
    // once it reports ready. Refreshes of an already running instance do not
    // gate anything — the instance keeps running while it re-syncs.
    const gate = host.ensureBootstrap === undefined || typeof provider.bootstrap !== 'string'
      ? undefined
      : (() => {
        const root = agent === undefined ? undefined : bootstrapRootFor(provider, agent)
        return root === undefined ? undefined : host.ensureBootstrap(provider, root, agent)
      })()
    const waitingForIndex = gate !== undefined
      && gate.gated === true
      && gate.state !== 'ready'
      && rec.source !== 'external'
      && rec.mcpDisposer === undefined
    if (waitingForIndex) {
      void gate.settled.then(finalState => {
        if (finalState !== 'ready') return
        if (disposed || records.get(provider.id) !== rec || !enabledOf(provider.id)) return
        if (!rec.users.has(agent)) return
        startInstance(provider, rec, agent)
      })
      return rec
    }
    startInstance(provider, rec, agent)
    return rec
  }

  /** The live session a bootstrap question for this provider may be asked in. */
  function primaryAgent(provider) {
    const rec = records.get(provider.id)
    if (rec === undefined) return undefined
    for (const agent of rec.users) return agent
    return undefined
  }

  async function stopProvider(id) {
    const rec = records.get(id)
    if (rec === undefined) return
    records.delete(id)
    await stopInstance(rec)
    for (const agent of rec.users) host.detachCapabilities?.(agent, id)
    rec.users.clear()
    for (const dispose of rec.skillDisposers.reverse()) {
      try { await dispose() } catch (error) { warn(`[context-enhance] skill unmount failed for ${id}: ${messageOf(error)}`) }
    }
  }

  /** Reconcile enabled state: plan enabled providers and unload disabled ones. */
  async function reconcile() {
    for (const provider of providers) {
      if (disposed) return
      const want = enabledOf(provider.id)
      const rec = records.get(provider.id)
      if (!want) {
        host.cancelBootstrap?.(provider.id)
        if (rec !== undefined) await stopProvider(provider.id)
        reservedNames.delete(provider.serverName)
        if (rec !== undefined) reservedNames.delete(rec.serverName)
        continue
      }
      if (rec === undefined) {
        plan(provider)
        continue
      }
      if (rec.source === 'external' && !isReusableExternal(rec.serverName)) {
        await stopProvider(provider.id)
        plan(provider)
        continue
      }
      if (rec.source !== 'external' && isMcpClientNameCollision(managerEntry(rec.serverName), rec.serverName)) {
        // Another mcp-client row owns this name but has not exposed its tools
        // yet. Release our colliding registration and reuse the name as an
        // external server; the view reports reconnecting until its tools appear.
        reservedNames.add(rec.serverName)
        const users = [...rec.users]
        await stopProvider(provider.id)
        plan(provider)
        for (const agent of users) {
          if (disposed) return
          ensure(provider, agent)
        }
      }
    }
  }

  /** A session starts a model turn: start/reuse every enabled global provider for it. */
  function activate(agent) {
    if (disposed) return
    for (const provider of providers) {
      if (enabledOf(provider.id)) ensure(provider, agent)
    }
  }

  function onAgentDisposed(agent) {
    for (const rec of records.values()) {
      if (rec.users.delete(agent)) {
        host.detachCapabilities?.(agent, rec.id)
        scheduleIdle(rec)
      }
    }
  }

  async function retry(provider) {
    const rec = records.get(provider.id)
    if (rec?.source === 'external') {
      // Only manager-managed external entries can be restarted by name. A
      // standalone mcp-client row is invisible to the manager; re-plan instead
      // so a still-present row is reused and a vanished one falls back to ours.
      if (managerEntry(rec.serverName) !== undefined) {
        try {
          await ctx.mcpManager.restart(rec.serverName)
        } catch (error) {
          throw new HubError('RETRY_FAILED', `重试失败：${messageOf(error)}`, 500)
        }
        return
      }
      reservedNames.delete(rec.serverName)
    }
    const users = rec === undefined ? [] : [...rec.users]
    await stopProvider(provider.id)
    await reconcile()
    for (const agent of users) {
      if (disposed) return
      activate(agent)
    }
  }

  /** View fields for one provider (the hub adds the catalog/base fields). */
  function view(provider, { byName, tools }) {
    const result = { serverName: provider.serverName, mcpSource: null }
    const rec = records.get(provider.id)
    if (!enabledOf(provider.id)) return result

    result.serverName = rec?.serverName ?? provider.serverName
    result.mcpSource = rec === undefined ? null : (rec.source === 'external' ? 'external' : (rec.mcpDisposer !== undefined ? 'hub' : null))
    if (rec === undefined) { result.phase = 'waiting'; return result }

    result.warnings = [...rec.warnings]
    if (rec.error !== null) {
      result.phase = 'error'
      result.message = rec.error
      return result
    }
    if (rec.source !== 'external' && rec.mcpDisposer === undefined) {
      // Enabled and ready to start, but no session has used it yet (or the idle
      // grace period ended). Nothing is running for this provider right now.
      result.phase = 'waiting'
      return result
    }
    const entry = byName.get(rec.serverName)
    if (entry === undefined && rec.source === 'external') {
      // A standalone mcp-client row is not in mcpManager.list(); its tools are
      // the only status source we have for it.
      const prefix = `mcp__${rec.serverName}__`
      const count = tools.filter(name => name.startsWith(prefix)).length
      if (count > 0) { result.phase = 'ready'; result.toolCount = count } else result.phase = 'reconnecting'
      return result
    }
    const summary = summarizeStatus(entry?.status)
    result.phase = summary.phase
    if (summary.toolCount !== undefined) result.toolCount = summary.toolCount
    if (summary.message !== undefined) result.message = summary.message
    if (summary.retryable !== undefined) {
      // Auto-reconnect only while this provider is actually wanted: no live
      // session uses it => keep the idle/off state quiet, and reused external
      // servers are the host's responsibility to restart.
      result.retryable = summary.retryable === true
        && rec.source !== 'external'
        && rec.users.size > 0
    }
    return result
  }

  async function shutdown() {
    disposed = true
    for (const id of [...records.keys()]) await stopProvider(id)
    reservedNames.clear()
  }

  return {
    scope: globalScopeId,
    presentation: globalPresentation,
    reconcile,
    activate,
    onAgentDisposed,
    retry,
    view,
    shutdown,
    primaryAgent,
  }
}
