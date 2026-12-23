/**
 * Runtime of the Context Lighten hub.
 *
 * One provider toggles one MCP registration and one group of skills together.
 * Toggles live in the plugin's volatile Config (`enabled`, `roots`), so the
 * Host plugin is never remounted when the user flips a switch. Every change
 * reconciles desired state against live registrations:
 *
 *   - MCP server: `ctx.mcpManager.register(name, entry)` returns the disposer.
 *   - skills:     `ctx.skills.register(definition)` returns the disposer.
 *
 * An externally configured MCP server with the wanted name is reused instead
 * of registering a duplicate (for example a CodeGraph row installed by
 * `codegraph install`); disabling the provider then only removes what the hub
 * itself added (its skills).
 */
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { buildSkillRegistration } from './skills.js'

export const ROW_ID = 'dsh-context-lighten'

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
  const MAX = 32
  for (let i = 1; i < 1000; i++) {
    const suffix = i === 1 ? '-lighten' : `-lighten${i}`
    const room = Math.max(1, MAX - suffix.length)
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

/**
 * @param {object} options
 * @param {object} options.ctx Host plugin context (skills + mcpManager injected).
 * @param {object} options.config Validated Config (volatile fields).
 * @param {Array<object>} options.providers Catalog providers.
 * @param {Array<object>} [options.problems] Catalog entries that failed to load.
 * @param {string} [options.version] Hub package version.
 */
export function createHub({ ctx, config, providers, problems = [], version = '0.0.0' }) {
  /** @type {Map<string, object>} provider id -> live registration record. */
  const registrations = new Map()
  let closed = false
  let chain = Promise.resolve()

  function warn(...args) {
    try {
      if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(...args)
      else console.warn(...args)
    } catch { /* logging must never break a toggle */ }
  }

  const enabledOf = id => readRef(config.enabled)?.[id] === true
  const rootOf = id => String(readRef(config.roots)?.[id] ?? '').trim()

  function providerOf(id) {
    return providers.find(provider => provider.id === id)
  }

  /** Names of the tools currently visible from the global tool registry. */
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
    if (provider.needsRoot) {
      if (cwd) entry.cwd = cwd
      else delete entry.cwd
    }
    return entry
  }

  async function startProvider(provider) {
    const cwd = provider.needsRoot ? (rootOf(provider.id) || process.cwd()) : null
    const rec = {
      id: provider.id,
      cwd,
      serverName: provider.serverName,
      source: 'hub',
      mcpDisposer: undefined,
      skillDisposers: [],
      error: null,
      warnings: [],
    }
    registrations.set(provider.id, rec)

    if (provider.needsRoot) {
      const configured = rootOf(provider.id)
      if (configured !== '' && !isDirectory(configured)) {
        rec.error = `工作目录不存在：${configured}`
        return rec
      }
    }

    try {
      if (isReusableExternal(provider.serverName)) {
        // Reuse what is already serving the wanted name.
        rec.source = 'external'
        rec.serverName = provider.serverName
      } else {
        let list = []
        try { list = ctx.mcpManager.list() } catch (error) { warn(`[context-lighten] could not list MCP servers: ${messageOf(error)}`) }
        const byName = new Map(list.map(entry => [entry.name, entry]))
        const taken = new Set(byName.keys())
        let name = provider.serverName
        if (taken.has(provider.serverName)) {
          // The preferred name is occupied by something we cannot reuse (for
          // example a disabled configured row or a retained record). Leave it
          // alone and register under a free neighbour instead.
          name = fallbackServerName(provider.serverName, taken)
        }
        rec.serverName = name
        rec.mcpDisposer = ctx.mcpManager.register(name, buildEntry(provider, cwd))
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

  async function stopProvider(id) {
    const rec = registrations.get(id)
    if (rec === undefined) return
    registrations.delete(id)
    if (rec.mcpDisposer !== undefined) {
      try { await rec.mcpDisposer() } catch (error) { warn(`[context-lighten] MCP unmount failed for ${id}: ${messageOf(error)}`) }
    }
    for (const dispose of rec.skillDisposers.reverse()) {
      try { await dispose() } catch (error) { warn(`[context-lighten] skill unmount failed for ${id}: ${messageOf(error)}`) }
    }
  }

  async function stopAll() {
    for (const id of [...registrations.keys()]) await stopProvider(id)
  }

  async function reconcileOnce() {
    if (closed) return
    const known = new Set(providers.map(provider => provider.id))
    for (const id of [...registrations.keys()]) {
      if (!known.has(id)) await stopProvider(id)
    }
    for (const provider of providers) {
      if (closed) return
      const want = enabledOf(provider.id)
      const rec = registrations.get(provider.id)
      if (!want) {
        if (rec !== undefined) await stopProvider(provider.id)
        continue
      }
      const desiredCwd = provider.needsRoot ? (rootOf(provider.id) || process.cwd()) : null
      if (rec === undefined) {
        await startProvider(provider)
        continue
      }
      if ((rec.cwd ?? null) !== desiredCwd) {
        await stopProvider(provider.id)
        await startProvider(provider)
        continue
      }
      if (rec.source === 'external') {
        if (!isReusableExternal(rec.serverName)) {
          await stopProvider(provider.id)
          await startProvider(provider)
        }
      }
    }
  }

  /** Serialize every reconciliation; return a promise for this turn's pass. */
  function reconcile() {
    if (closed) return Promise.resolve()
    const run = chain.then(() => reconcileOnce())
    chain = run.catch(error => { warn(`[context-lighten] reconcile failed: ${messageOf(error)}`) })
    return run
  }

  function providerView(provider, byName, defaultCwd, tools) {
    const enabled = enabledOf(provider.id)
    const root = rootOf(provider.id)
    const rec = registrations.get(provider.id)
    const view = {
      id: provider.id,
      name: provider.name,
      description: provider.description,
      homepage: provider.homepage ?? null,
      upstreamVersion: provider.upstreamVersion ?? null,
      requirements: provider.requirements ?? null,
      needsRoot: provider.needsRoot,
      skills: provider.skills.map(skill => ({ name: skill.name, description: skill.description })),
      enabled,
      root,
      effectiveCwd: provider.needsRoot ? (root || defaultCwd) : null,
      rootError: provider.needsRoot && root !== '' && !isDirectory(root) ? `目录不存在：${root}` : null,
      serverName: rec?.serverName ?? provider.serverName,
      mcpSource: rec?.source ?? null,
      phase: 'off',
      toolCount: null,
      message: null,
      warnings: [],
    }
    if (!enabled) return view

    if (rec === undefined) {
      view.phase = 'starting'
      return view
    }
    view.warnings = [...rec.warnings]
    if (rec.error !== null) {
      view.phase = 'error'
      view.message = rec.error
      return view
    }
    const entry = byName.get(rec.serverName)
    if (entry === undefined && rec.source === 'external') {
      // A standalone mcp-client row is not in mcpManager.list(); its tools are
      // the only status source we have for it.
      const prefix = `mcp__${rec.serverName}__`
      const count = tools.filter(name => name.startsWith(prefix)).length
      if (count > 0) {
        view.phase = 'ready'
        view.toolCount = count
      } else {
        view.phase = 'starting'
      }
      return view
    }
    const summary = summarizeStatus(entry?.status)
    view.phase = summary.phase
    if (summary.toolCount !== undefined) view.toolCount = summary.toolCount
    if (summary.message !== undefined) view.message = summary.message
    return view
  }

  function state() {
    const defaultCwd = process.cwd()
    let list = []
    try { list = ctx.mcpManager.list() } catch (error) { warn(`[context-lighten] could not list MCP servers: ${messageOf(error)}`) }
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
      providers: providers.map(provider => providerView(provider, byName, defaultCwd, tools)),
      problems: problems.map(problem => ({ id: problem.id, message: problem.message })),
    }
  }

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

  async function setRoot(id, root) {
    const provider = requireProvider(id)
    if (!provider.needsRoot) throw new HubError('ROOT_NOT_SUPPORTED', '该 provider 不需要工作目录', 400)
    if (typeof root !== 'string') throw new HubError('INVALID_ROOT', 'root 必须是字符串', 400)
    const trimmed = root.trim()
    if (trimmed !== '') {
      if (!isAbsolute(trimmed)) throw new HubError('ROOT_NOT_ABSOLUTE', '请填写绝对路径', 400)
      if (!isDirectory(trimmed)) throw new HubError('ROOT_NOT_FOUND', `目录不存在：${trimmed}`, 400)
    }
    const settings = requireSettings()
    try {
      await settings.update(ROW_ID, { roots: { [id]: trimmed } })
    } catch (error) {
      throw new HubError('WRITE_FAILED', `保存失败：${messageOf(error)}`, 500)
    }
    await reconcile()
    return state()
  }

  async function retry(id) {
    const provider = requireProvider(id)
    if (!enabledOf(id)) throw new HubError('NOT_ENABLED', '该 provider 尚未开启', 400)
    const rec = registrations.get(id)
    if (rec?.source === 'external') {
      try { await ctx.mcpManager.restart(rec.serverName) } catch (error) {
        throw new HubError('RETRY_FAILED', `重试失败：${messageOf(error)}`, 500)
      }
      return state()
    }
    await stopProvider(id)
    await reconcile()
    return state()
  }

  function start() {
    ctx.on('loader/volatile-update', () => { void reconcile() })
    ctx.effect(() => async () => {
      closed = true
      try { await chain } catch { /* already logged */ }
      await stopAll()
    }, 'context-lighten: providers')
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
              warn(`[context-lighten] MCP status stream ended: ${messageOf(error)}`)
            }
          }
        })()
        return () => { controller.abort() }
      }, 'context-lighten: mcp status watch')
    }
    void reconcile()
  }

  return { start, reconcile, state, setEnabled, setRoot, retry }
}
