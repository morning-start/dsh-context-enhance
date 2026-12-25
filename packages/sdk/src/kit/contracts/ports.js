/**
 * Port contracts and shared result normalization (kit).
 *
 * A port is the only way a kit flow talks to the outside world. Every port is
 * a plain function (or plain object of functions) so a developer can pass real
 * implementations or fakes without installing any host:
 *
 *   exec(spec)                    -> Promise<ExecResult>       (see normalizeExecResult)
 *   which(command, context)       -> string | undefined        (PATH lookup; optional)
 *   questioner({ agent, signal, question }) -> Promise<Answer> (install consent; optional)
 *   consentOf(key)                -> boolean                   (remembered "always allow")
 *   rememberConsent(key)          -> Promise<void>             (persist an "always allow")
 *   kv store                      -> { get, put, keys, open?, close? }
 *   logger                        -> { debug, info, warn, error }
 *
 * Nothing here imports a host SDK, reads env/paths at import time, or starts a
 * singleton. Defaults are memory/no-op implementations.
 */

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** No-op logger; pass a real logger in through `logger` or `warn`. */
export function createNoopLogger() {
  const noop = () => {}
  return { debug: noop, info: noop, warn: noop, error: noop }
}

/** Define/validate a KV port: sync or async `get` / `put`, plus synchronous or async `keys`. */
export function defineKvStore(store, name = 'kv store') {
  if (store === null || typeof store !== 'object') throw new TypeError(`${name} must be an object`)
  for (const method of ['get', 'put', 'keys']) {
    if (typeof store[method] !== 'function') throw new TypeError(`${name}.${method} must be a function`)
  }
  return store
}

/** Validate an exec port. */
export function defineExecPort(exec) {
  if (typeof exec !== 'function') throw new TypeError('exec port must be a function (spec) => Promise<ExecResult>')
  return exec
}

/** Validate a which port. */
export function defineWhichPort(which) {
  if (typeof which !== 'function') throw new TypeError('which port must be a function (command, context) => string | undefined')
  return which
}

/** Validate a questioner port: it receives one question request and resolves an answer. */
export function defineQuestioner(questioner) {
  if (typeof questioner !== 'function') throw new TypeError('questioner port must be a function (request) => Promise<Answer>')
  return questioner
}

/** Accept the shapes a fake or real executor may return. */
export function normalizeExecResult(raw) {
  const value = raw !== null && typeof raw === 'object' ? raw : {}
  const timedOut = value.timedOut === true
  const aborted = value.aborted === true
  const error = typeof value.error === 'string'
    ? value.error
    : value.error instanceof Error
      ? value.error.message
      : undefined
  const code = typeof value.code === 'number' ? value.code : (value.ok === true ? 0 : (error !== undefined ? -1 : 0))
  const ok = value.ok === false ? false : (!timedOut && !aborted && error === undefined && code === 0)
  return {
    ok,
    code,
    stdout: typeof value.stdout === 'string' ? value.stdout : String(value.stdout ?? ''),
    stderr: typeof value.stderr === 'string' ? value.stderr : String(value.stderr ?? ''),
    timedOut,
    aborted,
    error,
  }
}

/** Absorb a thrown port error into a normalized failure message. */
export function errorMessage(error) {
  return messageOf(error)
}

/** Standard structured result used by kit flows and examples. */
export function createResult({ ok, reason, steps = [], findings = [], ...extra } = {}) {
  return {
    ok: ok === true,
    ...(typeof reason === 'string' && reason !== '' ? { reason } : {}),
    steps: Array.isArray(steps) ? steps : [],
    ...(Array.isArray(findings) && findings.length > 0 ? { findings } : {}),
    ...extra,
  }
}

/** One step entry in a structured result. */
export function createStep(step, { ok = true, detail } = {}) {
  return {
    step: String(step ?? ''),
    ok: ok === true,
    ...(typeof detail === 'string' && detail !== '' ? { detail } : {}),
  }
}
