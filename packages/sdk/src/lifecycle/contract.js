/**
 * Tool lifecycle contract.
 *
 * A tool (provider) owns only the parts of the lifecycle it actually has.
 * `defineToolLifecycle` is the single place where a tool declares those parts;
 * the lifecycle service owns everything else (state, single-flight, consent
 * questions, logging, cancellation, PATH handling).
 *
 * Stages, all optional except `id`:
 *
 *   machine  Machine-level prerequisites (uv, a CLI, a runtime). Declared as
 *            tool keys today; a later HostToolManager ensures each key once per
 *            host. A tool without machine requirements omits this part.
 *
 *   project  Project artifacts and their provisioning. Omit it for tools that
 *            have no per-project initialization (for example Context Mode).
 *              probe({ root, provider })  sync read-only check -> boolean | { ok, detail? }
 *              setup(ctx)   idempotent recipe -> { state, message?, command? }
 *              gated        the MCP instance waits for project ready
 *              refreshMs    background refresh interval (activation-driven)
 *              revision     bump when the recipe changes
 *              pins         versions the artifacts were built for
 *
 * Runtime loading itself (global / project / session) stays a scope strategy
 * concern selected by `provider.scope`; it is not re-implemented per tool.
 */

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
const OUTCOME_STATES = new Set(['ready', 'failed', 'needs-install', 'skipped'])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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
 * also exposes the flat fields the bootstrap runner consumes (`run`, `gated`,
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
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new TypeError(`tool lifecycle id must match ${ID_PATTERN} (got ${JSON.stringify(id)})`)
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

/**
 * Declare one machine-level tool (a host prerequisite such as uv, a CLI or a
 * runtime). A host tool implements only its own part:
 *
 *   probe(ctx)          read-only check; boolean | { ok, detail? }
 *   command(ctx)        the fixed command shown in the question / on failure
 *   question(ctx)       consent card copy ({ header, question, detail }); the
 *                       four options and "remember" are added by the manager
 *   install(ctx)        run only after consent (or a remembered "always")
 *   afterInstall(ctx)   optional: add discovered bin dirs with ctx.addPath
 *   requires            other host tool ids that must be available first
 *   managed: false      check only, never ask/install (git, node, npx)
 *
 * All state (single-flight, serial install lane, waiter refcounts, PATH
 * overlay, cancellation, logging) is owned by HostToolManager.
 */
export function defineHostTool(spec) {
  if (!isPlainObject(spec)) throw new TypeError('defineHostTool expects an object')
  const { id, title, requires, managed, rememberKey, probe, command, question, install, afterInstall } = spec
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new TypeError(`host tool id must match ${ID_PATTERN} (got ${JSON.stringify(id)})`)
  }
  if (title !== undefined && typeof title !== 'string') throw new TypeError('host tool title must be a string')
  if (typeof probe !== 'function') throw new TypeError(`host tool "${id}" probe must be a function`)
  let required = []
  if (requires !== undefined) {
    if (!Array.isArray(requires) || requires.some(key => typeof key !== 'string' || key === '')) {
      throw new TypeError(`host tool "${id}" requires must be an array of non-empty strings`)
    }
    required = [...requires]
  }
  if (requires?.includes(id)) throw new TypeError(`host tool "${id}" cannot require itself`)
  if (managed !== undefined && typeof managed !== 'boolean') throw new TypeError(`host tool "${id}" managed must be a boolean`)
  const isManaged = managed !== false
  if (isManaged && typeof install !== 'function') throw new TypeError(`host tool "${id}" install must be a function`)
  if (isManaged && typeof question !== 'function') throw new TypeError(`host tool "${id}" question must be a function`)
  if (command !== undefined && typeof command !== 'function') throw new TypeError(`host tool "${id}" command must be a function`)
  if (question !== undefined && typeof question !== 'function') throw new TypeError(`host tool "${id}" question must be a function`)
  if (afterInstall !== undefined && typeof afterInstall !== 'function') throw new TypeError(`host tool "${id}" afterInstall must be a function`)
  if (rememberKey !== undefined && (typeof rememberKey !== 'string' || rememberKey === '')) {
    throw new TypeError(`host tool "${id}" rememberKey must be a non-empty string`)
  }
  return Object.freeze({
    id,
    title: title ?? id,
    requires: Object.freeze(required),
    managed: isManaged,
    rememberKey: rememberKey ?? id,
    probe,
    command: command ?? (() => ''),
    question: question ?? (() => ({})),
    install: isManaged ? install : undefined,
    afterInstall,
  })
}
