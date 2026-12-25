/**
 * Host HTTP API behind the Settings page.
 *
 * The routes are ordinary WebServer routes requiring an authenticated peer
 * (`auth: 'required'`), so the browser session cookie is the authorization.
 * State changes require POST + JSON + a same-origin Origin header when the
 * browser sends one. The actual operations live in `hub.js`; this file only
 * parses requests and shapes responses.
 */
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { ErrorCodes, HubError, toFailure } from './errors.js'

export const API_PREFIX = '/api/context-enhance'
const MAX_BODY_BYTES = 64 * 1024

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(body.length),
    ...extraHeaders,
  })
  res.end(body)
}

function fail(res, status, code, message, extraHeaders = {}) {
  sendJson(res, status, { ok: false, error: { code, message } }, extraHeaders)
}

async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > MAX_BODY_BYTES) throw new HubError(ErrorCodes.BODY_TOO_LARGE, '请求体过大', 413)
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    const value = JSON.parse(text)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('not an object')
    }
    return value
  } catch {
    throw new HubError(ErrorCodes.INVALID_JSON, '请求体不是合法的 JSON 对象', 400)
  }
}

function sameOrigin(req) {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin === '') return true // non-browser clients (curl) carry no Origin
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function rootFromBody(body) {
  if (typeof body.root !== 'string' || body.root.trim() === '') {
    throw new HubError(ErrorCodes.INVALID_ROOT, 'root 必须是非空字符串', 400)
  }
  const absolute = resolve(body.root)
  let stats
  try { stats = statSync(absolute) } catch { stats = undefined }
  if (stats === undefined || !stats.isDirectory()) {
    throw new HubError(ErrorCodes.ROOT_NOT_FOUND, `项目目录不存在：${absolute}`, 400)
  }
  return absolute
}

function providerIdsFromBody(body) {
  if (body.providerIds === undefined) return undefined
  if (!Array.isArray(body.providerIds) || body.providerIds.some(id => typeof id !== 'string' || id === '')) {
    throw new HubError(ErrorCodes.INVALID_PROVIDER, 'providerIds 必须是字符串数组', 400)
  }
  return body.providerIds
}

/**
 * @param {object} req IncomingMessage
 * @param {object} res ServerResponse
 * @param {object} hub Hub returned by createHub().
 */
export async function handleApiRequest(req, res, hub) {
  let url
  try {
    url = new URL(req.url ?? '/', 'http://dsh.internal')
  } catch {
    fail(res, 400, ErrorCodes.BAD_URL, '无法解析请求地址')
    return
  }
  let sub = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) : url.pathname
  if (sub.length > 1 && sub.endsWith('/')) sub = sub.slice(0, -1)

  if (sub === '/state') {
    if (req.method !== 'GET') {
      fail(res, 405, ErrorCodes.METHOD_NOT_ALLOWED, '只支持 GET', { allow: 'GET' })
      return
    }
    try {
      sendJson(res, 200, { ok: true, value: hub.state() })
    } catch (error) {
      fail(res, 500, ErrorCodes.STATE_FAILED, error instanceof Error ? error.message : String(error))
    }
    return
  }

  const actions = new Set(['/toggle', '/retry', '/limits', '/init', '/cancel'])
  if (!actions.has(sub)) {
    fail(res, 404, ErrorCodes.NOT_FOUND, '未知的接口')
    return
  }
  if (req.method !== 'POST') {
    fail(res, 405, ErrorCodes.METHOD_NOT_ALLOWED, '只支持 POST', { allow: 'POST' })
    return
  }
  if (!sameOrigin(req)) {
    fail(res, 403, ErrorCodes.ORIGIN_NOT_ALLOWED, '只接受同源请求')
    return
  }
  const contentType = String(req.headers['content-type'] ?? '').toLowerCase()
  if (!contentType.startsWith('application/json')) {
    fail(res, 415, ErrorCodes.CONTENT_TYPE, '请使用 application/json')
    return
  }
  try {
    const body = await readJsonBody(req)
    let value
    if (sub === '/toggle') value = await hub.setEnabled(body.id, body.enabled)
    else if (sub === '/retry') value = await hub.retry(body.id)
    else if (sub === '/init') {
      const root = rootFromBody(body)
      const providerIds = providerIdsFromBody(body)
      await hub.initProject({
        root,
        ...(providerIds === undefined ? {} : { providerIds }),
        refresh: body.refresh === true,
        wait: false,
      })
      value = hub.state()
    } else if (sub === '/cancel') {
      const root = rootFromBody(body)
      const providerIds = providerIdsFromBody(body)
      await hub.cancelProjectInit({ root, ...(providerIds === undefined ? {} : { providerIds }) })
      value = hub.state()
    } else value = await hub.setLimits(body)
    sendJson(res, 200, { ok: true, value })
  } catch (error) {
    const failure = toFailure(error)
    fail(res, failure.status, failure.code, failure.message)
  }
}

/**
 * Register the prefix route once a WebServer is available. The plugin keeps
 * running without it (toggles come from its Config, the page is simply absent).
 */
export function registerHttpApi(ctx, hub) {
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      auth: 'required',
      handler: (req, res) => handleApiRequest(req, res, hub),
    }), 'context-enhance: api route')
  })
}
