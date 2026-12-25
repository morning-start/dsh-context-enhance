/**
 * Tool lifecycle contract (kit).
 *
 * A tool (provider) owns only the parts of the lifecycle it actually has.
 * `defineToolLifecycle` is the single place where a tool declares those parts;
 * the setup flow owns everything else (state, single-flight, consent questions,
 * logging, cancellation, PATH handling).
 *
 * Stages, all optional except `id`:
 *
 *   machine  Machine-level prerequisites (uv, a CLI, a runtime). Declared as
 *            tool keys; a host tool manager ensures each key once per host.
 *   project  Project artifacts and their provisioning. Omit it for tools that
 *            have no per-project initialization.
 *              probe({ root, provider })  sync read-only check -> boolean | { ok, detail? }
 *              setup(ctx)   idempotent recipe -> { state, message?, command? }
 *              gated        the MCP instance waits for project ready
 *              refreshMs    background refresh interval (activation-driven)
 *              revision     bump when the recipe changes
 *              pins         versions the artifacts were built for
 *
 * This module imports nothing outside the kit: it is safe to use in a plain
 * Node process without DSH or Context Enhance installed.
 */

export const LIFECYCLE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
export const LIFECYCLE_OUTCOME_STATES = Object.freeze(['ready', 'failed', 'needs-install', 'skipped'])
const OUTCOME_STATES = new Set(LIFECYCLE_OUTCOME_STATES)
const LIFECYCLE_MARK = Symbol.for('@morning-start/dsh-context-enhance.tool-lifecycle')

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * True for an object produced by `defineToolLifecycle`. The brand is what
 * makes a normalized lifecycle distinguishable from a raw spec that happens to
 * be frozen: callers must not guess from shape (`isFrozen` / `hasProject`).
 */
export function isToolLifecycle(value) {
  return value !== null && typeof value === 'object' && value[LIFECYCLE_MARK] === true
}

/** Validate a probe return value and normalize it to `{ ok, detail? }`. */
export function normalizeProbeResult(value) {
  if (typeof value === 'boolean') return { ok: value }
  if (!isPlainObject(value) || typeof value.ok !== 'boolean') {
    throw new TypeError('lifecycle project.probe must return a boolean or { ok: boolean, detail?: string }')
  }
  if (value.detail !== undefined && typeof value.detail !== 'string') {
    throw new TypeError('lifecycle project.probe detail must be a string')
  }
  return value.detail === undefined ? { ok: value.ok } : { ok: value.ok, detail: value.detail }
}

/** Validate one setup outcome returned by a project lifecycle. */
export function assertLifecycleOutcome(outcome) {
  if (!isPlainObject(outcome) || !OUTCOME_STATES.has(outcome.state)) {
    throw new TypeError('lifecycle project.setup must resolve to { state: ready|failed|needs-install|skipped }')
  }
  for (const field of ['message', 'command']) {
    if (outcome[field] !== undefined && outcome[field] !== null && typeof outcome[field] !== 'string') {
      throw new TypeError(`lifecycle project.setup outcome.${field} must be a string`)
    }
  }
  return outcome
}

/**
 * Declare one tool's lifecycle contribution. The returned object is frozen and
 * also exposes the flat fields the setup flow consumes (`run`, `gated`,
 * `refreshMs`), so a tool author only ever writes the shape documented above.
 *
 * @param {object} spec
 * @param {string} spec.id
 * @param {string} [spec.title]
 * @param {{ requires?: string[] }} [spec.machine]
 * @param {object} [spec.project]
 */
export function defineToolLifecycle(spec) {
  if (!isPlainObject(spec)) throw new TypeError('defineToolLifecycle expects an object')
  const { id, title, machine, project } = spec
  if (typeof id !== 'string' || !LIFECYCLE_ID_PATTERN.test(id)) {
    throw new TypeError(`tool lifecycle id must match ${LIFECYCLE_ID_PATTERN} (got ${JSON.stringify(id)})`)
  }
  if (title !== undefined && typeof title !== 'string') throw new TypeError('tool lifecycle title must be a string')

  let requires = []
  if (machine !== undefined) {
    if (!isPlainObject(machine)) throw new TypeError(`tool lifecycle "${id}" machine must be an object`)
    if (machine.requires !== undefined) {
      if (!Array.isArray(machine.requires) || machine.requires.some(key => typeof key !== 'string' || key === '')) {
        throw new TypeError(`tool lifecycle "${id}" machine.requires must be an array of non-empty strings`)
      }
      requires = [...machine.requires]
    }
  }

  const normalized = {
    [LIFECYCLE_MARK]: true,
    id,
    title: title ?? id,
    requires: Object.freeze(requires),
    hasProject: false,
    gated: false,
    refreshMs: undefined,
    revision: undefined,
    pins: undefined,
    probe: undefined,
    run: undefined,
  }

  if (project !== undefined) {
    if (!isPlainObject(project)) throw new TypeError(`tool lifecycle "${id}" project must be an object`)
    if (typeof project.probe !== 'function') {
      throw new TypeError(`tool lifecycle "${id}" project.probe must be a function`)
    }
    if (typeof project.setup !== 'function') {
      throw new TypeError(`tool lifecycle "${id}" project.setup must be a function`)
    }
    if (project.gated !== undefined && typeof project.gated !== 'boolean') {
      throw new TypeError(`tool lifecycle "${id}" project.gated must be a boolean`)
    }
    if (project.refreshMs !== undefined && (typeof project.refreshMs !== 'number' || !Number.isFinite(project.refreshMs) || project.refreshMs < 0)) {
      throw new TypeError(`tool lifecycle "${id}" project.refreshMs must be a non-negative number`)
    }
    if (project.revision !== undefined && typeof project.revision !== 'number' && typeof project.revision !== 'string') {
      throw new TypeError(`tool lifecycle "${id}" project.revision must be a number or string`)
    }
    let pins
    if (project.pins !== undefined) {
      if (!isPlainObject(project.pins) || Object.values(project.pins).some(value => typeof value !== 'string')) {
        throw new TypeError(`tool lifecycle "${id}" project.pins must map names to version strings`)
      }
      pins = Object.freeze({ ...project.pins })
    }
    normalized.hasProject = true
    normalized.gated = project.gated === true
    normalized.refreshMs = project.refreshMs
    normalized.revision = project.revision
    normalized.pins = pins
    normalized.probe = project.probe
    normalized.run = project.setup
  }

  return Object.freeze(normalized)
}
