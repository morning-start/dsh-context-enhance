/**
 * Shared error-code contract for Context Enhance.
 *
 * Codes are stable identifiers used by the HTTP API, the `/enhance` command
 * and the hub service; messages stay user-facing text owned by the caller.
 * `ErrorStatus` is the default HTTP status for a code when a throw site omits
 * an explicit status.
 */

export const ErrorCodes = Object.freeze({
  INVALID_PROVIDER: 'INVALID_PROVIDER',
  UNKNOWN_PROVIDER: 'UNKNOWN_PROVIDER',
  NOT_ENABLED: 'NOT_ENABLED',
  NOT_INITIALIZABLE: 'NOT_INITIALIZABLE',
  NO_WORKDIR: 'NO_WORKDIR',
  INIT_UNAVAILABLE: 'INIT_UNAVAILABLE',
  INVALID_ENABLED: 'INVALID_ENABLED',
  SETTINGS_UNAVAILABLE: 'SETTINGS_UNAVAILABLE',
  WRITE_FAILED: 'WRITE_FAILED',
  INVALID_LIMITS: 'INVALID_LIMITS',
  RETRY_FAILED: 'RETRY_FAILED',
  BODY_TOO_LARGE: 'BODY_TOO_LARGE',
  INVALID_JSON: 'INVALID_JSON',
  INVALID_ROOT: 'INVALID_ROOT',
  ROOT_NOT_FOUND: 'ROOT_NOT_FOUND',
  BAD_URL: 'BAD_URL',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  NOT_FOUND: 'NOT_FOUND',
  ORIGIN_NOT_ALLOWED: 'ORIGIN_NOT_ALLOWED',
  CONTENT_TYPE: 'CONTENT_TYPE',
  STATE_FAILED: 'STATE_FAILED',
  INTERNAL: 'INTERNAL',
})

/** Default HTTP status per error code. */
export const ErrorStatus = Object.freeze({
  INVALID_PROVIDER: 400,
  UNKNOWN_PROVIDER: 404,
  NOT_ENABLED: 400,
  NOT_INITIALIZABLE: 400,
  NO_WORKDIR: 400,
  INIT_UNAVAILABLE: 503,
  INVALID_ENABLED: 400,
  SETTINGS_UNAVAILABLE: 503,
  WRITE_FAILED: 500,
  INVALID_LIMITS: 400,
  RETRY_FAILED: 500,
  BODY_TOO_LARGE: 413,
  INVALID_JSON: 400,
  INVALID_ROOT: 400,
  ROOT_NOT_FOUND: 400,
  BAD_URL: 400,
  METHOD_NOT_ALLOWED: 405,
  NOT_FOUND: 404,
  ORIGIN_NOT_ALLOWED: 403,
  CONTENT_TYPE: 415,
  STATE_FAILED: 500,
  INTERNAL: 500,
})

export function isErrorCode(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(ErrorCodes, code)
}

/** An error that can be returned to the Settings page / API as-is. */
export class HubError extends Error {
  constructor(code, message, status) {
    super(message)
    this.name = 'HubError'
    this.code = code
    this.status = typeof status === 'number' ? status : (ErrorStatus[code] ?? 500)
  }
}

export function isHubError(value) {
  return value instanceof HubError
}

/** Normalize any thrown value into the HTTP failure shape used by the API. */
export function toFailure(error) {
  if (error instanceof HubError) {
    return { status: error.status, code: error.code, message: error.message }
  }
  return { status: 500, code: ErrorCodes.INTERNAL, message: error instanceof Error ? error.message : String(error) }
}

/** The JSON body `{ ok: false, error: { code, message } }` for a failure. */
export function failureBody(error) {
  const { code, message } = toFailure(error)
  return { ok: false, error: { code, message } }
}
