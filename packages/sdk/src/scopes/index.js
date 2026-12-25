/**
 * Loading-strategy registry.
 *
 * Adding a provider only needs providers/<id>/provider.json with one of the
 * scopes below. Adding a new kind of loading policy is one module exporting a
 * factory + its card presentation, then one entry here; the hub and the
 * Settings page stay untouched.
 *
 * A definition can also expose `normalizeManifest(manifest, id)` returning
 * scope-specific provider fields (and throwing on invalid ones); the catalog
 * merges that object into the loaded provider, so a new scope never requires
 * a catalog edit. A strategy factory receives `{ host, providers }` and returns:
 *   - `scope`: its scope id
 *   - `presentation`: badge/waiting/detail/ready copy for the Settings card
 *   - `reconcile()`, `activate(agent, state)`, `retry(provider)`,
 *     `view(provider, { byName, tools })`, `shutdown()`
 *   - optional `onAgentCreated(agent, state)`, `onAgentDisposed(agent)`
 *
 * `view()` returns only the fields it owns; the hub merges them into the
 * catalog/base provider view. `host` exposes `ctx`, `idleTtlMs`, `enabledOf`,
 * `warn`, `toolNames`, `buildEntry(provider, overrides?)` and
 * `agentState(agent)`.
 */
import { createGlobalScope, globalScopeId } from './global.js'
import { createProjectScope, normalizeProjectManifest, projectScopeId } from './project.js'
import { createSessionScope, normalizeSessionManifest, sessionScopeId } from './session.js'
import { createSkillsScope, skillsScopeId } from './skills.js'

/** Built-in loading strategies, in reconciliation order. */
export const defaultScopeDefinitions = [
  { id: globalScopeId, create: createGlobalScope },
  { id: projectScopeId, create: createProjectScope, normalizeManifest: normalizeProjectManifest },
  { id: sessionScopeId, create: createSessionScope, normalizeManifest: normalizeSessionManifest },
  { id: skillsScopeId, create: createSkillsScope },
]

/** Scope ids accepted in provider.json. */
export const scopeIds = defaultScopeDefinitions.map(definition => definition.id)

/**
 * Validate a manifest's scope against the available strategies.
 * Returns the default (`global`) when the manifest omits it.
 */
export function resolveScope(value, id, definitions = defaultScopeDefinitions) {
  const ids = definitions.map(definition => definition.id)
  if (value === undefined || value === null) {
    if (ids.includes('global')) return 'global'
    throw new Error(`provider "${id}" has no default scope (available: ${ids.join(', ')})`)
  }
  if (typeof value !== 'string' || !ids.includes(value)) {
    throw new Error(`provider "${id}" scope must be one of: ${ids.join(', ')}`)
  }
  return value
}
