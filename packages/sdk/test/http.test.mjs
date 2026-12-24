import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { handleApiRequest, API_PREFIX } from '../src/http.js'

function mockResponse() {
  return {
    status: 0,
    headers: null,
    body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers; return this },
    end(body) { this.body = String(body ?? '') },
  }
}

function mockRequest(method, sub, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  return {
    method,
    url: `${API_PREFIX}${sub}`,
    headers: { 'content-type': 'application/json', host: '127.0.0.1:3101' },
    async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk },
  }
}

function makeHub() {
  return {
    calls: [],
    state() { return { marker: 'state' } },
    async initProject(options) { this.calls.push(['initProject', options]); return { started: true } },
    async cancelProjectInit(options) { this.calls.push(['cancelProjectInit', options]); return { cancelled: [] } },
    async setEnabled() { throw new Error('unexpected setEnabled') },
    async retry() { throw new Error('unexpected retry') },
    async setLimits() { throw new Error('unexpected setLimits') },
  }
}

async function call(hub, method, sub, body) {
  const res = mockResponse()
  await handleApiRequest(mockRequest(method, sub, body), res, hub)
  return { status: res.status, json: JSON.parse(res.body) }
}

test('HTTP /init: validates the root, starts without waiting and returns the new state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-enhance-http-'))
  const hub = makeHub()
  try {
    const { status, json } = await call(hub, 'POST', '/init', { root: dir, providerIds: ['codegraph', 'serena'], refresh: true })
    assert.equal(status, 200)
    assert.equal(json.ok, true)
    assert.deepEqual(json.value, { marker: 'state' }, 'the response is the fresh hub state')
    const [, options] = hub.calls[0]
    assert.equal(options.root, resolve(dir))
    assert.deepEqual(options.providerIds, ['codegraph', 'serena'])
    assert.equal(options.refresh, true)
    assert.equal(options.wait, false, '/init starts and returns; it does not await task completion')
    assert.equal('agent' in options, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('HTTP /init and /cancel: reject bad roots/providerIds with HubError codes and never call the hub', async () => {
  const hub = makeHub()
  {
    const { status, json } = await call(hub, 'POST', '/init', {})
    assert.equal(status, 400)
    assert.equal(json.error.code, 'INVALID_ROOT')
  }
  {
    const { status, json } = await call(hub, 'POST', '/init', { root: join(tmpdir(), 'context-enhance-does-not-exist-xyz') })
    assert.equal(status, 400)
    assert.equal(json.error.code, 'ROOT_NOT_FOUND')
  }
  {
    const dir = mkdtempSync(join(tmpdir(), 'context-enhance-http-'))
    try {
      const { status, json } = await call(hub, 'POST', '/init', { root: dir, providerIds: 'codegraph' })
      assert.equal(status, 400)
      assert.equal(json.error.code, 'INVALID_PROVIDER')
      const cancel = await call(hub, 'POST', '/cancel', { root: dir, providerIds: [''] })
      assert.equal(cancel.status, 400)
      assert.equal(cancel.json.error.code, 'INVALID_PROVIDER')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  assert.equal(hub.calls.length, 0)
})

test('HTTP /cancel: forwards root and optional providerIds, then returns the new state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-enhance-http-'))
  const hub = makeHub()
  try {
    const first = await call(hub, 'POST', '/cancel', { root: dir, providerIds: ['sidegraph'] })
    assert.equal(first.status, 200)
    assert.deepEqual(first.json, { ok: true, value: { marker: 'state' } })
    assert.deepEqual(hub.calls[0][1], { root: resolve(dir), providerIds: ['sidegraph'] })
    const second = await call(hub, 'POST', '/cancel', { root: dir })
    assert.equal(second.status, 200)
    assert.deepEqual(hub.calls[1][1], { root: resolve(dir) })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('HTTP: a hub error from init is returned as a structured error; unknown routes stay 404', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-enhance-http-'))
  try {
    const hub = makeHub()
    hub.initProject = async () => { const error = new Error('no such provider'); error.code = 'UNKNOWN_PROVIDER'; error.status = 404; throw error }
    // A plain Error is not a HubError: the handler maps it to 500 INTERNAL.
    const { status, json } = await call(hub, 'POST', '/init', { root: dir })
    assert.equal(status, 500)
    assert.equal(json.error.code, 'INTERNAL')
    assert.match(json.error.message, /no such provider/)

    const missing = await call(makeHub(), 'POST', '/nope', {})
    assert.equal(missing.status, 404)
    assert.equal(missing.json.error.code, 'NOT_FOUND')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
