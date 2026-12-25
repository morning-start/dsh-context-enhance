/**
 * Skills-only loading strategy.
 *
 * Some context packs are pure workflow guidance: they ship SKILL.md files but
 * no MCP server, no process and no project artifacts. Their skills register at
 * the global layer while the provider is enabled; there is nothing to start,
 * pool or stop, and the card must not claim an MCP connection.
 */
import { buildSkillRegistration } from '../skills.js'
import { loc } from './shared.js'

export const skillsScopeId = 'skills'

export const skillsPresentation = {
  badge: loc('Skills only', '纯技能'),
  waiting: loc('Enabled · available in every session', '已开启 · 所有会话可用'),
  detail: loc(
    'Registers workflow skills only: no MCP server, no process and no external tools.',
    '只注册工作流技能：不启动 MCP 进程，也不接入外部工具。',
  ),
  ready: loc('Skills available', '技能可用'),
  readyNoCount: loc('Skills available', '技能可用'),
  showDetailWhenActive: false,
  showSkillsLoaded: true,
}

export function createSkillsScope({ host, providers }) {
  const { ctx } = host
  const mounted = new Map()
  let disposed = false
  const warn = host.warn

  function mount(provider) {
    if (mounted.has(provider.id)) return
    const disposers = []
    for (const skill of provider.skills) {
      try {
        disposers.push(ctx.skills.register(buildSkillRegistration(provider, skill, provider.serverName)))
      } catch (error) {
        warn(`[context-enhance] skill ${skill.name} failed to register: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    mounted.set(provider.id, disposers)
  }

  function unmount(providerId) {
    const disposers = mounted.get(providerId)
    if (disposers === undefined) return
    mounted.delete(providerId)
    for (const dispose of disposers.reverse()) {
      try { dispose() } catch (error) { warn(`[context-enhance] skills unmount failed for ${providerId}: ${error instanceof Error ? error.message : String(error)}`) }
    }
  }

  function reconcile() {
    if (disposed) return
    const wanted = new Set()
    for (const provider of providers) {
      if (disposed) return
      // This strategy only owns providers with no MCP declaration; anything
      // else belongs to the global/project/session strategy.
      if (provider.mcp !== undefined && provider.mcp !== null) continue
      if (!host.enabledOf(provider.id)) continue
      wanted.add(provider.id)
      mount(provider)
    }
    for (const id of [...mounted.keys()]) {
      if (!wanted.has(id)) unmount(id)
    }
  }

  function activate() {}

  async function retry(provider) {
    unmount(provider.id)
    if (!disposed && host.enabledOf(provider.id)) mount(provider)
  }

  function view(provider) {
    const result = { serverName: provider.serverName, mcpSource: null }
    if (!host.enabledOf(provider.id)) return result
    result.phase = mounted.has(provider.id) ? 'ready' : 'waiting'
    return result
  }

  async function shutdown() {
    disposed = true
    for (const id of [...mounted.keys()]) unmount(id)
  }

  return {
    scope: skillsScopeId,
    presentation: skillsPresentation,
    reconcile,
    activate,
    retry,
    view,
    shutdown,
  }
}
