/**
 * Provider pack contract (integration half).
 *
 * A pack is the single handshake a plugin author writes to plug into Context
 * Enhance:
 *
 *   const pack = defineProviderPack({
 *     id: 'my-tool',
 *     manifest: { name, description, scope?, category?, risks?, requirements?, ... },
 *     lifecycle: defineToolLifecycle({ ... }),     // the same kit contract used standalone
 *     runtime: { kind: 'managed' | 'external', scope: 'global' | 'project' | 'session' | 'skills', mcp?, skills? },
 *     hostTools: { 'my-cli': defineHostTool({ ... }) }, // machine prerequisites this pack owns
 *     presentation: { ... },                        // optional card copy
 *   })
 *
 * `managed`: CE registers the MCP instance and skills for the pack.
 * `scope: 'skills'`: skills-only provider; no MCP, no process.
 * `external`: the plugin keeps its own MCP/skills; CE only tracks its setup
 * state and exposes `ensureReady` / `setupStatus`.
 *
 * The lifecycle definition is reused verbatim by the standalone kit flow, so
 * "used standalone" and "used through CE" are the same implementation.
 *
 * This module imports only the kit and node built-ins.
 */
import { defineToolLifecycle, isToolLifecycle } from '../kit/contracts/lifecycle.js'
import { defineHostTool, isHostTool } from '../kit/contracts/host-tool.js'

const PACK_MARK = Symbol.for('@morning-start/dsh-context-enhance.provider-pack')
const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
const PACK_RUNTIME_KINDS = new Set(['managed', 'external'])
const PACK_SCOPES = new Set(['global', 'project', 'session', 'skills'])
const PACK_RUNTIME_SCOPES = new Set(['global', 'project', 'session', 'skills', 'external'])
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeLifecycle(lifecycle, id) {
  if (lifecycle === undefined || lifecycle === null) return undefined
  if (isToolLifecycle(lifecycle)) return lifecycle
  if (!isPlainObject(lifecycle)) throw new TypeError(`provider pack "${id}" lifecycle must be an object`)
  // Raw spec: accept the same shape defineToolLifecycle takes.
  return defineToolLifecycle({ ...lifecycle, id: lifecycle.id ?? id })
}

/**
 * Normalize machine prerequisite definitions a pack brings itself. Keys must
 * match the definition id; a raw spec is normalized through `defineHostTool`.
 * Host-provided definitions still win at acquire time for the same key, so a
 * pack can never replace the host's own installer for a shared tool.
 */
function normalizeHostTools(hostTools, id) {
  if (hostTools === undefined || hostTools === null) return undefined
  let entries
  if (Array.isArray(hostTools)) entries = hostTools.map(definition => [definition?.id, definition])
  else if (hostTools instanceof Map) entries = [...hostTools.entries()]
  else if (isPlainObject(hostTools)) entries = Object.entries(hostTools)
  else throw new TypeError(`provider pack "${id}" hostTools must be an object, array or Map`)
  const normalized = {}
  for (const [key, raw] of entries) {
    if (raw === undefined || raw === null) throw new TypeError(`provider pack "${id}" hostTools["${String(key)}"] must be a host tool definition`)
    const definition = isHostTool(raw)
      ? raw
      : defineHostTool({ ...raw, id: raw.id ?? key })
    if (typeof key === 'string' && key !== '' && key !== definition.id) {
      throw new TypeError(`provider pack "${id}" hostTools key "${key}" must match the definition id "${definition.id}"`)
    }
    normalized[definition.id] = definition
  }
  return Object.freeze(normalized)
}

/**
 * Declare a provider pack. The returned object is frozen and carries an
 * internal marker so `isProviderPack` / the hub can recognize it without
 * guessing from shape.
 *
 * @param {object} spec
 * @param {string} spec.id
 * @param {object} [spec.manifest]
 * @param {object} [spec.lifecycle] output of defineToolLifecycle (or its raw spec)
 * @param {{ kind?: 'managed'|'external', scope?: 'global'|'project'|'session'|'skills', mcp?: object, skills?: unknown[] }} [spec.runtime]
 * @param {object|Array|Map<string, object>} [spec.hostTools] host tool definitions owned by the pack
 * @param {object} [spec.presentation]
 */
export function defineProviderPack(spec) {
  if (spec !== null && typeof spec === 'object' && spec[PACK_MARK] === true) return spec
  if (!isPlainObject(spec)) throw new TypeError('defineProviderPack expects an object')
  const { id, manifest = {}, lifecycle, runtime = {}, hostTools, presentation } = spec
  if (typeof id !== 'string' || !PACK_ID_PATTERN.test(id)) {
    throw new TypeError(`provider pack id must match ${PACK_ID_PATTERN} (got ${JSON.stringify(id)})`)
  }
  if (!isPlainObject(manifest)) throw new TypeError(`provider pack "${id}" manifest must be an object`)
  if (manifest.id !== undefined && manifest.id !== id) {
    throw new TypeError(`provider pack "${id}" manifest.id must match the pack id`)
  }
  if (!isPlainObject(runtime)) throw new TypeError(`provider pack "${id}" runtime must be an object`)
  const kind = runtime.kind ?? 'managed'
  if (!PACK_RUNTIME_KINDS.has(kind)) {
    throw new TypeError(`provider pack "${id}" runtime.kind must be "managed" or "external"`)
  }
  const scope = runtime.scope ?? manifest.scope ?? 'global'
  if (!PACK_SCOPES.has(scope)) {
    throw new TypeError(`provider pack "${id}" runtime.scope must be one of: global, project, session, skills`)
  }
  const skillOnly = scope === 'skills'
  if (skillOnly && kind !== 'managed') {
    throw new TypeError(`provider pack "${id}" skill-only scope must use runtime.kind "managed"`)
  }
  if (skillOnly && (runtime.mcp !== undefined || manifest.mcp !== undefined)) {
    throw new TypeError(`provider pack "${id}" uses scope "skills" but declares an MCP server; omit MCP`)
  }
  if (skillOnly) {
    const skills = runtime.skills ?? manifest.skills
    if (!Array.isArray(skills) || skills.length === 0) {
      throw new TypeError(`provider pack "${id}" uses scope "skills" but declares no skills`)
    }
  } else if (kind === 'managed' && runtime.mcp === undefined && manifest.mcp === undefined) {
    throw new TypeError(`provider pack "${id}" is managed but declares no MCP server (runtime.mcp or manifest.mcp)`)
  }
  const mcp = runtime.mcp ?? manifest.mcp
  if (kind === 'managed' && !skillOnly) {
    if (mcp === null || typeof mcp !== 'object' || Array.isArray(mcp)) {
      throw new TypeError(`provider pack "${id}" mcp must be an object`)
    }
    if (scope !== 'global' && mcp.transport !== 'stdio') {
      throw new TypeError(`provider pack "${id}" ${scope}-scoped runtime only supports stdio MCP`)
    }
    const serverName = manifest.serverName ?? id.slice(0, 32)
    if (typeof serverName !== 'string' || !SERVER_NAME_PATTERN.test(serverName)) {
      throw new TypeError(`provider pack "${id}" has an invalid serverName "${String(serverName)}"`)
    }
  }
  const normalizedLifecycle = normalizeLifecycle(lifecycle, id)
  const normalizedHostTools = normalizeHostTools(hostTools, id)
  const normalizedManifest = { ...manifest, id }
  const normalizedRuntime = {
    kind,
    scope,
    ...(runtime.mcp !== undefined ? { mcp: runtime.mcp } : {}),
    ...(runtime.skills !== undefined ? { skills: runtime.skills } : {}),
  }
  return Object.freeze({
    [PACK_MARK]: true,
    id,
    manifest: Object.freeze(normalizedManifest),
    lifecycle: normalizedLifecycle,
    runtime: Object.freeze(normalizedRuntime),
    ...(normalizedHostTools !== undefined ? { hostTools: normalizedHostTools } : {}),
    ...(presentation !== undefined
      ? { presentation: Object.freeze(isPlainObject(presentation) ? { ...presentation } : { value: presentation }) }
      : {}),
  })
}

/** True for an object produced by defineProviderPack. */
export function isProviderPack(value) {
  return value !== null && typeof value === 'object' && value[PACK_MARK] === true
}

function localizedOr(value, id) {
  if (typeof value === 'string' && value.trim() !== '') return value
  if (isPlainObject(value) && (typeof value.en === 'string' || typeof value.zh === 'string')) return value
  return id
}

function localizedDescription(value) {
  if (typeof value === 'string') return value
  if (isPlainObject(value) && (typeof value.en === 'string' || typeof value.zh === 'string')) return value
  return ''
}

/**
 * Turn a pack into the provider record the hub / scopes / lifecycle service
 * consume. Keeps all manifest fields (homepage, upstreamVersion, requirements,
 * category, risks, skillNote, tools, projectRoot, toolPipeline, ...) and attaches
 * the lifecycle so the setup flow and the service can resolve it without a
 * global built-in table.
 */
export function packToProvider(pack) {
  const normalized = isProviderPack(pack) ? pack : defineProviderPack(pack)
  const { manifest, runtime, lifecycle, id } = normalized
  const skills = Array.isArray(manifest.skills)
    ? manifest.skills
    : Array.isArray(runtime.skills)
      ? runtime.skills
      : []
  const mcp = runtime.mcp ?? manifest.mcp
  return {
    ...manifest,
    id,
    name: localizedOr(manifest.name, id),
    description: localizedDescription(manifest.description),
    scope: runtime.scope,
    category: manifest.category ?? 'augment',
    risks: Array.isArray(manifest.risks) ? [...new Set(manifest.risks)] : [],
    tools: isPlainObject(manifest.tools) ? { deny: [...(manifest.tools.deny ?? [])] } : { deny: [] },
    skillNote: typeof manifest.skillNote === 'string' ? manifest.skillNote : '',
    ...(mcp !== undefined ? { mcp } : {}),
    serverName: manifest.serverName ?? id.slice(0, 32),
    skills,
    ...(lifecycle !== undefined
      ? {
        lifecycle,
        ...(typeof manifest.bootstrap === 'string'
          ? { bootstrap: manifest.bootstrap }
          : lifecycle.hasProject === true ? { bootstrap: lifecycle.id } : {}),
      }
      : {}),
    runtime,
    ...(normalized.hostTools !== undefined ? { hostTools: normalized.hostTools } : {}),
    pack: normalized,
  }
}

/** Reject clearly invalid pack fields early (used by defineProviderPack). */
export function validateProviderPack(pack) {
  const normalized = defineProviderPack(pack)
  if (!isProviderPack(normalized)) throw new TypeError('not a provider pack')
  return normalized
}

export { PACK_MARK, PACK_RUNTIME_SCOPES }
