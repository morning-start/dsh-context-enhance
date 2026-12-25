/**
 * Tunable limits: single source for bounds, defaults and labels shared by the
 * plugin Config (root index.js), the hub state and the HTTP API.
 */
export const LIMIT_SPECS = Object.freeze({
  readDenyBytes: Object.freeze({ min: 1024, max: 1048576, default: 16 * 1024 }),
  replaceTriggerBytes: Object.freeze({ min: 256, max: 1048576, default: 4 * 1024 }),
  idleTtlMinutes: Object.freeze({ min: 1, max: 1440, default: 5 }),
})

/** Volatile references expose get(); plain values (tests, older hosts) pass through. */
export function readConfigValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

/** One limit value from a config: falls back to the default when absent or out of range. */
export function limitValue(config, key) {
  const spec = LIMIT_SPECS[key]
  if (spec === undefined) throw new RangeError(`unknown limit: ${key}`)
  const raw = readConfigValue(config?.[key])
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= spec.min && raw <= spec.max ? raw : spec.default
}

/** All limits for one config object. */
export function limitsOf(config) {
  const out = {}
  for (const key of Object.keys(LIMIT_SPECS)) out[key] = limitValue(config, key)
  return out
}

/** Validate a patch of limit values; returns `{ ok, value }` or `{ ok: false, key }`. */
export function validateLimits(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return { ok: false, key: null }
  const value = {}
  for (const [key, spec] of Object.entries(LIMIT_SPECS)) {
    if (patch[key] === undefined) continue
    const candidate = Number(patch[key])
    if (!Number.isInteger(candidate) || candidate < spec.min || candidate > spec.max) return { ok: false, key }
    value[key] = candidate
  }
  if (Object.keys(value).length === 0) return { ok: false, key: null }
  return { ok: true, value }
}
