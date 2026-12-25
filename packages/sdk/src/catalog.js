/**
 * Load the provider catalog (`providers/<id>/provider.json` + its skills).
 *
 * The catalog is data, not code: adding a project means adding one directory
 * with a manifest and SKILL.md files. A malformed provider is reported in
 * `problems` and skipped; it never prevents the remaining providers from
 * loading or the Host plugin from booting.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseFrontmatter } from './frontmatter.js'
import { defaultScopeDefinitions, resolveScope } from './scopes/index.js'
import { categoryIds, riskIds } from './taxonomy.js'
import { LIFECYCLE_ID_PATTERN } from './kit/contracts/lifecycle.js'

export const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
export const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function isDirectory(path) {
  try { return statSync(path).isDirectory() } catch { return false }
}

function textOr(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

/** Accept either a plain string (used for every locale) or `{ en, zh }`. */
function localized(value, field, id) {
  if (typeof value === 'string' && value.trim() !== '') return { en: value, zh: value }
  if (value !== null && typeof value === 'object') {
    const en = typeof value.en === 'string' && value.en.trim() !== '' ? value.en : undefined
    const zh = typeof value.zh === 'string' && value.zh.trim() !== '' ? value.zh : undefined
    if (en !== undefined || zh !== undefined) {
      const fallback = en ?? zh
      return { en: en ?? fallback, zh: zh ?? fallback }
    }
  }
  throw new Error(`provider "${id}" is missing "${field}"`)
}

/**
 * @param {string} providerDir
 * @param {string} id
 */
function loadSkills(providerDir, id, manifest) {
  const spec = manifest.skills
  if (spec === undefined || spec === null) return []
  if (typeof spec !== 'object') throw new Error(`provider "${id}" has an invalid "skills" declaration`)
  const relativeDir = textOr(spec.dir, 'skills')
  const namePrefix = textOr(spec.namePrefix, '')
  const skillsRoot = join(providerDir, relativeDir)
  if (!isDirectory(skillsRoot)) throw new Error(`provider "${id}" skills directory is missing: ${relativeDir}`)

  const skills = []
  const seen = new Set()
  for (const entry of readdirSync(skillsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue
    const dir = join(skillsRoot, entry.name)
    const file = join(dir, 'SKILL.md')
    if (!existsSync(file)) continue
    const parsed = parseFrontmatter(readFileSync(file, 'utf8'))
    const upstreamName = textOr(parsed.data.name, entry.name)
    const name = `${namePrefix}${upstreamName}`
    const description = textOr(parsed.data.description).trim()
    if (!SKILL_NAME_PATTERN.test(name)) throw new Error(`provider "${id}" skill "${entry.name}" has an invalid name: "${name}"`)
    if (description === '') throw new Error(`provider "${id}" skill "${entry.name}" has no description in its front matter`)
    if (parsed.body.trim() === '') throw new Error(`provider "${id}" skill "${entry.name}" has no body`)
    if (seen.has(name)) throw new Error(`provider "${id}" declares the skill "${name}" twice`)
    seen.add(name)
    skills.push({
      name,
      upstreamName,
      description,
      content: parsed.body,
      dir,
      file,
    })
  }
  if (skills.length === 0) throw new Error(`provider "${id}" declares skills but none were found in ${relativeDir}`)
  return skills
}

/**
 * @param {string} providerDir
 * @param {string} id
 */
function loadProvider(providerDir, id) {
  const manifestPath = join(providerDir, 'provider.json')
  if (!existsSync(manifestPath)) throw new Error(`provider "${id}" has no provider.json`)
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    throw new Error(`provider "${id}" provider.json is not valid JSON: ${messageOf(error)}`)
  }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`provider "${id}" manifest must be a JSON object`)
  }
  if (manifest.id !== id) throw new Error(`provider "${id}" manifest id is "${String(manifest.id)}"`)

  const serverName = textOr(manifest.serverName, id)
  if (!SERVER_NAME_PATTERN.test(serverName)) {
    throw new Error(`provider "${id}" has an invalid serverName "${serverName}" (allowed: letters, digits, "_", "-", up to 32)`)
  }
  const scope = resolveScope(manifest.scope, id)
  const mcp = manifest.mcp
  if (scope === 'skills') {
    if (mcp !== undefined && mcp !== null) {
      throw new Error(`provider "${id}" uses scope "skills" but declares an MCP server; skill-only providers must omit "mcp"`)
    }
  } else {
    if (mcp === null || typeof mcp !== 'object' || Array.isArray(mcp)) {
      throw new Error(`provider "${id}" has no "mcp" declaration`)
    }
    if (mcp.transport !== 'stdio' && mcp.transport !== 'streamable-http') {
      throw new Error(`provider "${id}" mcp.transport must be "stdio" or "streamable-http"`)
    }
  }
  const definition = defaultScopeDefinitions.find(candidate => candidate.id === scope)
  const scopeFields = typeof definition?.normalizeManifest === 'function'
    ? definition.normalizeManifest(manifest, id)
    : {}

  const category = manifest.category ?? 'augment'
  if (typeof category !== 'string' || !categoryIds.includes(category)) {
    throw new Error(`provider "${id}" category must be one of: ${categoryIds.join(', ')}`)
  }
  const risks = manifest.risks ?? []
  if (!Array.isArray(risks) || risks.some(risk => typeof risk !== 'string' || !riskIds.includes(risk))) {
    throw new Error(`provider "${id}" risks must be an array of: ${riskIds.join(', ')}`)
  }
  const toolPipeline = manifest.toolPipeline
  if (toolPipeline !== undefined && (typeof toolPipeline !== 'string' || !LIFECYCLE_ID_PATTERN.test(toolPipeline))) {
    throw new Error(`provider "${id}" toolPipeline must be a lowercase pipeline id (letters, digits, "-")`)
  }
  const tools = manifest.tools ?? {}
  if (tools === null || typeof tools !== 'object' || Array.isArray(tools)) {
    throw new Error(`provider "${id}" tools must be an object`)
  }
  const deny = tools.deny ?? []
  if (!Array.isArray(deny) || deny.some(name => typeof name !== 'string' || name === '')) {
    throw new Error(`provider "${id}" tools.deny must be an array of non-empty tool names`)
  }

  const bootstrap = manifest.bootstrap
  if (bootstrap !== undefined && (typeof bootstrap !== 'string' || !LIFECYCLE_ID_PATTERN.test(bootstrap))) {
    throw new Error(`provider "${id}" bootstrap must be a lowercase lifecycle id (letters, digits, "-")`)
  }
  const skills = loadSkills(providerDir, id, manifest)
  if (scope === 'skills' && skills.length === 0) {
    throw new Error(`provider "${id}" uses scope "skills" but declares no skills`)
  }

  return {
    id,
    dir: providerDir,
    name: localized(manifest.name ?? id, 'name', id),
    description: localized(manifest.description, 'description', id),
    homepage: typeof manifest.homepage === 'string' ? manifest.homepage : undefined,
    upstreamVersion: typeof manifest.upstreamVersion === 'string' ? manifest.upstreamVersion : undefined,
    requirements: manifest.requirements === undefined ? undefined : localized(manifest.requirements, 'requirements', id),
    serverName,
    scope,
    ...scopeFields,
    ...(bootstrap === undefined ? {} : { bootstrap }),
    category,
    risks: [...new Set(risks)],
    toolPipeline,
    tools: { deny: [...new Set(deny)] },
    mcp,
    skillNote: typeof manifest.skillNote === 'string'
      ? manifest.skillNote
      : manifest.skillNote && typeof manifest.skillNote === 'object'
        ? textOr(manifest.skillNote.en, '')
        : '',
    skills,
  }
}

/**
 * Read every provider directory under `<rootDir>/providers`.
 *
 * @param {string} rootDir Package root holding `providers/`.
 * @returns {{ providers: Array<object>, problems: Array<{ id: string, message: string }> }}
 */
export function loadCatalog(rootDir) {
  const providersDir = join(rootDir, 'providers')
  const providers = []
  const problems = []
  if (!isDirectory(providersDir)) return { providers, problems }

  const entries = readdirSync(providersDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))

  const seenServers = new Map()
  for (const entry of entries) {
    const id = entry.name
    try {
      if (!PROVIDER_ID_PATTERN.test(id)) throw new Error(`invalid provider id "${id}" (allowed: lowercase letters, digits, "-")`)
      const provider = loadProvider(join(providersDir, id), id)
      if (provider.mcp !== undefined && seenServers.has(provider.serverName)) {
        throw new Error(`serverName "${provider.serverName}" is already used by provider "${seenServers.get(provider.serverName)}"`)
      }
      if (provider.mcp !== undefined) seenServers.set(provider.serverName, id)
      providers.push(provider)
    } catch (error) {
      problems.push({ id, message: messageOf(error) })
    }
  }
  return { providers, problems }
}
