import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalog } from '../src/host/catalog.js'
import { createHub } from '../src/host/hub.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const { providers } = loadCatalog(root)

/**
 * Minimal in-memory DSH stand-in: an mcpManager, a skills registry, a config
 * whose volatile refs read live state, and a settings.update() that writes
 * that state and emits loader/volatile-update like the real loader does.
 */
function createEnv({ serverList = [], externalTools = [], settingsAvailable = true, initialEnabled = {}, initialRoots = {} } = {}) {
  const configState = { enabled: { ...initialEnabled }, roots: { ...initialRoots } }
  const servers = new Map(serverList.map(server => [
    server.name,
    { name: server.name, configured: server.configured ?? true, status: server.status ?? { state: 'connected', toolCount: 1 } },
  ]))
  const registered = new Map()
  const skills = new Map()
  const listeners = new Map()
  const cleanups = []
  const writes = []
  let restarts = 0

  const env = { configState, servers, registered, skills, listeners, writes, cleanups, get restarts() { return restarts }, hub: null, settings: null }

  const ctx = {
    logger: { warn() {} },
    mcpManager: {
      list: () => [...servers.values()],
      register(name, entry) {
        if (servers.has(name)) throw new Error(`MCP server name "${name}" is taken`)
        const record = { name, configured: false, entry, status: { state: 'connecting', attempt: 0 } }
        servers.set(name, record)
        registered.set(name, record)
        let disposed = false
        return async () => {
          if (disposed) return
          disposed = true
          registered.delete(name)
          servers.delete(name)
        }
      },
      async restart(name) { restarts += 1; env.restarted = name },
    },
    skills: {
      register(definition) {
        if (skills.has(definition.name)) throw new Error(`duplicate skill ${definition.name}`)
        skills.set(definition.name, definition)
        let disposed = false
        return () => {
          if (disposed) return
          disposed = true
          if (skills.get(definition.name) === definition) skills.delete(definition.name)
        }
      },
    },
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
    effect(setup) {
      const cleanup = setup()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    get(service) {
      if (service === 'settings' && settingsAvailable) return env.settings
      if (service === 'tools') return { getAll: () => externalTools.map(name => ({ name })) }
      return undefined
    },
  }

  if (settingsAvailable) {
    env.settings = {
      async update(ns, patch) {
        assert.equal(ns, 'dsh-context-lighten')
        for (const [id, value] of Object.entries(patch.enabled ?? {})) {
          configState.enabled[id] = value
          writes.push(['enabled', id, value])
        }
        for (const [id, value] of Object.entries(patch.roots ?? {})) {
          configState.roots[id] = value
          writes.push(['root', id, value])
        }
        for (const listener of listeners.get('loader/volatile-update') ?? []) listener()
      },
    }
  }

  const config = {
    enabled: { get: () => configState.enabled },
    roots: { get: () => configState.roots },
  }
  env.hub = createHub({ ctx, config, providers, version: '0.1.0' })
  env.dispose = async () => { for (const cleanup of cleanups.reverse()) await cleanup() }
  return env
}

test('enabling codegraph registers its MCP server and skill, and disabling removes both', async () => {
  const env = createEnv()
  env.hub.start()
  await env.hub.reconcile()

  let state = await env.hub.setEnabled('codegraph', true)
  let view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.enabled, true)
  assert.equal(view.phase, 'starting')

  const server = env.registered.get('codegraph')
  assert.ok(server, 'codegraph MCP server should be registered')
  assert.deepEqual(server.entry.args, ['serve', '--mcp'])
  assert.equal(server.entry.command, 'codegraph')
  assert.equal(server.entry.toolLoading, 'eager')
  assert.equal('enabled' in server.entry, false)

  assert.equal(env.skills.size, 1)
  const skill = env.skills.get('codegraph-explore')
  assert.ok(skill)
  assert.match(skill.content, /mcp__codegraph__codegraph_explore/)
  assert.doesNotMatch(skill.content, /\{\{tool:/)
  assert.equal(skill.invocation.modelInvocable, true)

  env.servers.get('codegraph').status = { state: 'connected', toolCount: 1 }
  view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.phase, 'ready')
  assert.equal(view.toolCount, 1)
  assert.equal(view.mcpSource, 'hub')

  state = await env.hub.setEnabled('codegraph', false)
  view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.enabled, false)
  assert.equal(view.phase, 'off')
  assert.equal(env.registered.size, 0)
  assert.equal(env.skills.size, 0)
  await env.dispose()
})

test('an active external server with the wanted name is reused and never removed by the hub', async () => {
  const env = createEnv({ serverList: [{ name: 'codegraph', status: { state: 'connected', toolCount: 1 } }] })
  env.hub.start()
  const state = await env.hub.setEnabled('codegraph', true)
  const view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.mcpSource, 'external')
  assert.equal(view.phase, 'ready')
  assert.equal(env.registered.size, 0, 'hub must not register a duplicate server')
  assert.equal(env.skills.size, 1)

  await env.hub.setEnabled('codegraph', false)
  assert.equal(env.skills.size, 0)
  assert.equal(env.servers.has('codegraph'), true, 'external server must survive')
  await env.dispose()
})

test('a standalone mcp-client row (tools present, manager list empty) is detected and reused', async () => {
  const env = createEnv({ externalTools: ['mcp__codegraph__codegraph_explore', 'mcp__other__x'] })
  env.hub.start()
  await env.hub.reconcile()
  const state = await env.hub.setEnabled('codegraph', true)
  const view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.mcpSource, 'external')
  assert.equal(view.phase, 'ready')
  assert.equal(view.toolCount, 1)
  assert.equal(env.registered.size, 0, 'the hub must not register a conflicting server')
  assert.match(env.skills.get('codegraph-explore').content, /mcp__codegraph__codegraph_explore/)
  await env.dispose()
  assert.equal(env.skills.size, 0)
})

test('a retained record for a removed server is not mistaken for a reusable external server', async () => {
  const env = createEnv({ serverList: [{ name: 'codegraph', configured: false, status: { state: 'closed', result: { closeConfirmed: true } } }] })
  env.hub.start()
  const state = await env.hub.setEnabled('codegraph', true)
  const view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.mcpSource, 'hub')
  assert.equal(view.serverName, 'codegraph-lighten')
  assert.equal(env.registered.has('codegraph-lighten'), true)
  await env.dispose()
})

test('a disabled external row keeps its preferred name, so the hub uses a fallback and the skill follows it', async () => {
  const env = createEnv({ serverList: [{ name: 'codegraph', status: { state: 'disabled' } }] })
  env.hub.start()
  const state = await env.hub.setEnabled('codegraph', true)
  const view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.serverName, 'codegraph-lighten')
  assert.equal(env.registered.has('codegraph-lighten'), true)
  assert.match(env.skills.get('codegraph-explore').content, /mcp__codegraph-lighten__codegraph_explore/)
  await env.dispose()
})

test('sidegraph takes the configured repository directory as cwd and re-registers when it changes', async () => {
  const dirA = mkdtempSync(join(tmpdir(), 'context-lighten-a-'))
  const dirB = mkdtempSync(join(tmpdir(), 'context-lighten-b-'))
  const env = createEnv()
  try {
    env.hub.start()
    await env.hub.reconcile()

    await env.hub.setRoot('sidegraph', dirA)
    let state = await env.hub.setEnabled('sidegraph', true)
    const registered = env.registered.get('sidegraph')
    assert.ok(registered)
    assert.equal(registered.entry.cwd, dirA)
    assert.equal(registered.entry.command, 'uvx')
    assert.ok(registered.entry.args.includes('sidegraph==0.41.0'))
    assert.equal(registered.entry.env.SIDEGRAPH_DIR, '.sidegraph')
    assert.equal(env.skills.size, 14)
    const skill = env.skills.get('sidegraph-explain-why')
    assert.ok(skill)
    assert.match(skill.content, /mcp__sidegraph__get_task_context/)
    assert.match(skill.content, /sidegraph-<name>/)
    assert.equal(skill.resourceBase.kind, 'directory')

    // Connected status comes from the manager list; then change the root and it re-registers.
    env.servers.get('sidegraph').status = { state: 'connected', toolCount: 27 }
    state = await env.hub.setRoot('sidegraph', dirB)
    const view = state.providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.effectiveCwd, dirB)
    assert.equal(view.phase, 'starting')
    assert.equal(env.registered.get('sidegraph').entry.cwd, dirB)
    assert.equal(env.skills.size, 14)

    await assert.rejects(() => env.hub.setRoot('sidegraph', 'relative/path'), /绝对路径/)
    await assert.rejects(() => env.hub.setRoot('sidegraph', join(dirA, 'missing-dir')), /目录不存在/)
  } finally {
    await env.dispose()
    rmSync(dirA, { recursive: true, force: true })
    rmSync(dirB, { recursive: true, force: true })
  }
})

test('an invalid configured directory blocks only sidegraph and reports why', async () => {
  const env = createEnv({ initialEnabled: { sidegraph: true }, initialRoots: { sidegraph: 'relative/not-allowed' } })
  try {
    env.hub.start()
    await env.hub.reconcile()
    const view = env.hub.state().providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.phase, 'error')
    assert.match(view.message, /工作目录不存在/)
    assert.equal(view.rootError !== null, true)
    assert.equal(env.registered.size, 0)
    assert.equal(env.skills.size, 0)
  } finally {
    await env.dispose()
  }
})

test('retry on a failed external server restarts that server; plugin teardown removes hub registrations', async () => {
  const env = createEnv({ serverList: [{ name: 'codegraph', status: { state: 'failed', reason: 'gave-up', lastError: 'spawn failed' } }] })
  env.hub.start()
  let state = await env.hub.setEnabled('codegraph', true)
  let view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.phase, 'failed')
  assert.match(view.message, /spawn failed/)

  state = await env.hub.retry('codegraph')
  assert.equal(env.restarts, 1)
  assert.equal(env.restarted, 'codegraph')

  await env.dispose()
  assert.equal(env.skills.size, 0, 'hub skills are removed with the plugin')
})

test('the settings service being unavailable refuses writes with a clear error', async () => {
  const env = createEnv({ settingsAvailable: false })
  env.hub.start()
  await env.hub.reconcile()
  await assert.rejects(() => env.hub.setEnabled('codegraph', true), error => error.code === 'SETTINGS_UNAVAILABLE' && error.status === 503)
  await assert.rejects(() => env.hub.setEnabled('unknown', true), error => error.code === 'UNKNOWN_PROVIDER' && error.status === 404)
  await env.dispose()
})
