/**
 * Helpers shared by provider loading strategies.
 *
 * A scope strategy owns everything that differs between loading modes: when an
 * instance starts, how instances are pooled, which layer receives skills, and
 * the labels shown on the Settings card. The hub only routes lifecycle events
 * to the strategy registered for a provider's `scope`.
 */

import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** How long an instance stays warm after its last session is gone. */
export const DEFAULT_IDLE_TTL_MS = 5 * 60 * 1000
export const MAX_INSTANCE_NAME = 32

/** MCP entry fields copied from the provider manifest. */
const MCP_ENTRY_KEYS = [
  'transport', 'command', 'args', 'env', 'cwd', 'url', 'headers',
  'expandTemplates',
  'toolCallTimeoutMs', 'startupTimeoutMs', 'closeTimeoutMs', 'toolLoading',
  'catalogDescriptionMaxLength', 'reconnect',
]

export function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Canonical absolute path; tolerant of a directory that vanished. */
export function canonicalDir(path) {
  const absolute = resolve(path)
  try { return realpathSync.native(absolute) } catch { return absolute }
}

/** The session's working directory, preferring DSH's workingDirectory service. */
export function readSessionCwd(ctx, agent) {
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

/** Stable DSH session id for an agent (falls back to the live agent id). */
export function readSessionId(agent) {
  try {
    const id = agent?.session?.id
    if (typeof id === 'string' && id !== '') return id
  } catch { /* ignore */ }
  try {
    if (agent?.id !== undefined && agent?.id !== null) return String(agent.id)
  } catch { /* ignore */ }
  return undefined
}

/** Walk up from `start` until a directory containing any marker exists. */
export function findMarkerDir(start, markers) {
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

/** Nearest git project root at or above `cwd`; the directory itself when there is none. */
export function resolveGitRoot(cwd) {
  const base = canonicalDir(cwd)
  const found = findMarkerDir(base, ['.git'])
  return found === undefined ? base : canonicalDir(found)
}

/** A UI string available in both locales. */
export function loc(en, zh) {
  return { en, zh }
}

/** Build the MCP registration entry from a manifest, optionally overriding cwd. */
export function buildMcpEntry(provider, overrides = {}) {
  const entry = {}
  for (const key of MCP_ENTRY_KEYS) {
    if (provider.mcp[key] !== undefined) entry[key] = structuredClone(provider.mcp[key])
  }
  if (overrides.env !== undefined) {
    entry.env = { ...(entry.env ?? {}), ...structuredClone(overrides.env) }
  }
  if (Object.prototype.hasOwnProperty.call(overrides, 'cwd')) {
    if (overrides.cwd === undefined || overrides.cwd === null) delete entry.cwd
    else entry.cwd = overrides.cwd
  }
  return entry
}

/** Pick a free `<preferred>-enhance*` name when the preferred one is occupied. */
export function fallbackServerName(preferred, taken) {
  for (let i = 1; i < 1000; i++) {
    const suffix = i === 1 ? '-enhance' : `-enhance${i}`
    const room = Math.max(1, MAX_INSTANCE_NAME - suffix.length)
    const candidate = `${preferred.slice(0, room)}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
  throw new Error(`no free MCP server name for "${preferred}"`)
}

/** Normalize `ctx.mcpManager` status into the small shape the Settings page uses. */
export function summarizeStatus(status) {
  if (!status || typeof status !== 'object') return { phase: 'starting', message: null }
  switch (status.state) {
    case 'connected':
      return { phase: 'ready', toolCount: typeof status.toolCount === 'number' ? status.toolCount : null }
    case 'connecting':
      return { phase: 'starting', message: null }
    case 'reconnecting':
      return { phase: 'reconnecting', message: status.lastError ?? null }
    case 'failed':
      return {
        phase: 'failed',
        message: status.lastError ?? (status.reason === 'load' ? '加载失败' : status.reason) ?? '连接失败',
        // A failed connection may heal after a transient startup error. Waiting
        // for credentials/authorization cannot be fixed by reconnecting, so it
        // must stay a user action rather than enter the automatic retry loop.
        retryable: true,
      }
    case 'disabled':
      return { phase: 'error', message: 'MCP 服务处于禁用状态' }
    case 'waiting-credentials':
      return { phase: 'failed', message: status.lastError ?? '等待凭据', retryable: false }
    case 'waiting-authorization':
      return { phase: 'failed', message: status.lastError ?? '等待授权', retryable: false }
    case 'closed':
      return { phase: 'failed', message: 'MCP 连接已关闭', retryable: false }
    default:
      return { phase: 'starting', message: null }
  }
}
