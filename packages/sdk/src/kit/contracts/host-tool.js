/**
 * Host tool contract (kit).
 *
 * A host tool implements only its own part: probe, command, question, install
 * and optional afterInstall/requires — or just `probe` with `managed: false`
 * for tools the plugin never installs. All state (single-flight, serial install
 * lane, waiter refcounts, PATH overlay, cancellation, logging) is owned by the
 * host tool manager in the kit flows.
 *
 * This module imports nothing outside the kit.
 */

const HOST_TOOL_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
const HOST_TOOL_MARK = Symbol.for('@morning-start/dsh-context-enhance.host-tool')

/** True for an object produced by `defineHostTool` (never shape-sniffed). */
export function isHostTool(value) {
  return value !== null && typeof value === 'object' && value[HOST_TOOL_MARK] === true
}

/**
 * Closed set of host-tool states a manager can report (a running install goes
 * checking -> asking -> installing; terminal states are ready / failed /
 * cancelled / needs-install / skipped).
 */
export const HOST_TOOL_STATES = Object.freeze([
  'checking',
  'asking',
  'installing',
  'ready',
  'failed',
  'cancelled',
  'needs-install',
  'skipped',
])

export function defineHostTool(spec) {
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new TypeError('defineHostTool expects an object')
  }
  const { id, title, requires, managed, rememberKey, probe, command, question, install, afterInstall } = spec
  if (typeof id !== 'string' || !HOST_TOOL_ID_PATTERN.test(id)) {
    throw new TypeError(`host tool id must match ${HOST_TOOL_ID_PATTERN} (got ${JSON.stringify(id)})`)
  }
  if (title !== undefined && typeof title !== 'string') throw new TypeError(`host tool "${id}" title must be a string`)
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
    [HOST_TOOL_MARK]: true,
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
