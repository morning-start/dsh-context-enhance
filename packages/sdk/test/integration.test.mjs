import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineToolLifecycle, defineHostTool, isToolLifecycle } from '../src/kit/contracts/index.js'
import {
  defineProviderPack,
  isProviderPack,
  packToProvider,
  validateProviderPack,
  connectProvider,
  createContextEnhanceService,
  CONTEXT_ENHANCE_SERVICE,
} from '../src/integration/index.js'
import { createBootstrap } from '../src/bootstrap/index.js'
import { createHub } from '../src/hub.js'
import { createStorageDomainKv } from '../src/dsh/storage-domain.js'
import { createUserQuestioner } from '../src/dsh/user-questions.js'
import { createSetupFlow } from '../src/kit/flows/setup-flow.js'
import { createFakePorts } from '../src/kit/testing.js'

function createHost({ enabled = {} } = {}) {
  const servers = new Map()
  const globalSkills = new Map()
  const listeners = new Map()
  const cleanups = []
  const warnings = []
  const config = { enabled }
  const ctx = {
    logger: { warn: (...args) => warnings.push(args.map(String).join(' ')) },
    mcpManager: {
      list: () => [...servers.values()].map(server => ({ name: server.name, configured: true, status: { state: 'connected', toolCount: 0 } })),
      register(name, entry) {
        if (servers.has(name)) throw new Error(`MCP server name "${name}" is taken`)
        servers.set(name, { name, entry })
        return async () => { servers.delete(name) }
      },
    },
    skills: {
      register(definition) {
        globalSkills.set(definition.name, definition)
        return () => { globalSkills.delete(definition.name) }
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
      if (service === 'workingDirectory') return { get: session => session?.cwd }
      return undefined
    },
  }
  return { ctx, config, servers, globalSkills, warnings, cleanups }
}

function makePack(id = 'demo-pack') {
  const lifecycle = defineToolLifecycle({
    id,
    title: 'Demo pack',
    project: {
      gated: false,
      revision: 1,
      probe: ({ root }) => existsSync(join(root, '.demo-pack')),
      async setup(ctx) {
        writeFileSync(join(ctx.root, '.demo-pack'), 'ready')
        return { state: 'ready' }
      },
    },
  })
  return defineProviderPack({
    id,
    manifest: { name: 'Demo pack', description: 'A third-party provider pack fixture.' },
    lifecycle,
    runtime: { kind: 'managed', scope: 'global', mcp: { transport: 'stdio', command: 'demo-mcp', args: ['serve'] } },
  })
}

test('integration: defineProviderPack validates, freezes and converts to a provider', () => {
  assert.throws(() => defineProviderPack({ id: 'Bad Id' }), /id must match/)
  assert.throws(() => defineProviderPack({ id: 'x', runtime: { kind: 'weird' } }), /runtime.kind/)
  assert.throws(() => defineProviderPack({ id: 'x', runtime: { kind: 'managed' } }), /declares no MCP server/)
  assert.throws(() => defineProviderPack({ id: 'x', manifest: { id: 'y' } }), /manifest.id must match/)

  const pack = makePack()
  assert.equal(isProviderPack(pack), true)
  assert.equal(isProviderPack({}), false)
  assert.equal(validateProviderPack(pack), pack)
  const provider = packToProvider(pack)
  assert.equal(provider.id, 'demo-pack')
  assert.equal(provider.scope, 'global')
  assert.equal(provider.mcp.command, 'demo-mcp')
  assert.equal(provider.lifecycle, pack.lifecycle)
  assert.equal(provider.bootstrap, 'demo-pack')
  assert.equal(provider.runtime.kind, 'managed')
  assert.equal(provider.skills.length, 0)
  assert.equal(isToolLifecycle(pack.lifecycle), true)

  // A frozen raw spec is not a branded lifecycle; the pack normalizes it
  // through defineToolLifecycle instead of passing it through on shape.
  const frozenRaw = Object.freeze({
    id: 'frozen-raw',
    project: { probe: () => true, setup: async () => ({ state: 'ready' }) },
  })
  assert.equal(isToolLifecycle(frozenRaw), false)
  const normalized = defineProviderPack({ id: 'frozen-raw', runtime: { kind: 'external' }, lifecycle: frozenRaw })
  assert.equal(isToolLifecycle(normalized.lifecycle), true)
  assert.equal(normalized.lifecycle.hasProject, true)
})

test('integration: pack hostTools validate, project into the provider, and resolve machine prerequisites through the host flow', async () => {
  assert.throws(
    () => defineProviderPack({
      id: 'bad-tools',
      runtime: { kind: 'external' },
      hostTools: { 'a-key': defineHostTool({ id: 'other-id', managed: false, probe: () => true }) },
    }),
    /must match the definition id/,
  )
  assert.throws(
    () => defineProviderPack({ id: 'bad-tools', runtime: { kind: 'external' }, hostTools: 'nope' }),
    /hostTools must be an object, array or Map/,
  )
  const rawSpecPack = defineProviderPack({
    id: 'raw-spec',
    runtime: { kind: 'external' },
    hostTools: { 'raw-cli': { managed: false, probe: () => true } },
  })
  assert.equal(rawSpecPack.hostTools['raw-cli'].id, 'raw-cli')

  const root = mkdtempSync(join(tmpdir(), 'ce-own-tools-'))
  const host = createHost({ enabled: { 'own-tool': true } })
  try {
    const hostTools = {
      'own-cli': defineHostTool({
        id: 'own-cli',
        title: 'Own CLI',
        managed: false,
        probe: () => true,
      }),
    }
    const lifecycle = defineToolLifecycle({
      id: 'own-tool',
      machine: { requires: ['own-cli'] },
      project: {
        probe: ({ root: r }) => existsSync(join(r, '.own-ready')),
        async setup(ctx) {
          const tool = await ctx.requireTool('own-cli')
          if (tool.ok !== true) return { state: 'needs-install' }
          writeFileSync(join(ctx.root, '.own-ready'), 'ok')
          return { state: 'ready' }
        },
      },
    })
    const pack = defineProviderPack({
      id: 'own-tool',
      manifest: { name: 'Own tool', description: 'Brings its own machine prerequisite.' },
      lifecycle,
      hostTools,
      runtime: { kind: 'external', scope: 'project' },
    })
    assert.equal(packToProvider(pack).hostTools['own-cli'], hostTools['own-cli'])

    // The host bootstrap knows no host tools at all: the pack's own definition
    // must still satisfy its machine.requires through the public flow.
    const bootstrap = createBootstrap({ definitions: {}, toolDefinitions: {}, exec: async () => ({ ok: true, code: 0 }) })
    const hub = createHub({ ctx: host.ctx, config: host.config, providers: [], bootstrap })
    try {
      hub.registerProvider(pack)
      hub.start()
      await hub.reconcile()
      const gate = hub.ensureReady('own-tool', root, { id: 'agent', session: { cwd: root } })
      assert.equal(await gate.settled, 'ready')
      assert.equal(existsSync(join(root, '.own-ready')), true)
      assert.equal(hub.setupStatus('own-tool', root).state, 'ready')
    } finally {
      await hub.shutdown?.()
    }
  } finally {
    for (const cleanup of host.cleanups.reverse()) await cleanup()
    rmSync(root, { recursive: true, force: true })
  }
})

test('integration: a managed pack registers, appears in hub state, and unregisters', async () => {
  const host = createHost({ enabled: { 'demo-pack': true } })
  const bootstrap = createBootstrap({ definitions: {}, exec: async () => ({ ok: true, code: 0 }) })
  const hub = createHub({ ctx: host.ctx, config: host.config, providers: [], bootstrap })
  try {
    const off = hub.registerProvider(makePack())
    assert.throws(() => hub.registerProvider(makePack()), /already registered/)
    hub.start()
    await hub.reconcile()
    const state = hub.state()
    const provider = state.providers.find(entry => entry.id === 'demo-pack')
    assert.ok(provider, 'registered provider appears in state')
    assert.equal(provider.enabled, true)
    assert.equal(provider.scope, 'global')
    assert.equal(provider.skills.length, 0)

    assert.equal(hub.unregisterProvider('demo-pack'), true)
    assert.equal(hub.state().providers.some(entry => entry.id === 'demo-pack'), false)
    await hub.reconcile()
    off()
    assert.equal(hub.unregisterProvider('demo-pack'), false)
  } finally {
    await hub.shutdown?.()
    for (const cleanup of host.cleanups.reverse()) await cleanup()
  }
})

test('integration: an external pack is tracked and ensureReady/setupStatus use its lifecycle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ce-ext-'))
  const host = createHost({ enabled: { 'ext-tool': true } })
  let gate
  try {
    const lifecycle = defineToolLifecycle({
      id: 'ext-tool',
      project: {
        gated: true,
        probe: ({ root: r }) => existsSync(join(r, '.ext-ready')),
        async setup(ctx) {
          writeFileSync(join(ctx.root, '.ext-ready'), 'ok')
          return { state: 'ready' }
        },
      },
    })
    const pack = defineProviderPack({
      id: 'ext-tool',
      manifest: { name: 'Ext tool', description: 'Brings its own runtime.' },
      lifecycle,
      runtime: { kind: 'external', scope: 'project' },
    })
    const bootstrap = createBootstrap({ definitions: {}, exec: async () => ({ ok: true, code: 0 }) })
    const hub = createHub({ ctx: host.ctx, config: host.config, providers: [], bootstrap })
    try {
      hub.registerProvider(pack)
      hub.start()
      await hub.reconcile()
      const provider = hub.state().providers.find(entry => entry.id === 'ext-tool')
      assert.ok(provider)
      assert.equal(provider.phase, 'ready')

      gate = hub.ensureReady('ext-tool', root, { id: 'agent', session: { cwd: root } })
      assert.equal(await gate.settled, 'ready')
      assert.equal(existsSync(join(root, '.ext-ready')), true)
      const status = hub.setupStatus('ext-tool', root)
      assert.equal(status.state, 'ready')
      assert.equal(typeof hub.state, 'function')
    } finally {
      await hub.shutdown?.()
    }
  } finally {
    for (const cleanup of host.cleanups.reverse()) await cleanup()
    rmSync(root, { recursive: true, force: true })
  }
})

test('integration: connectProvider registers with a host service or runs the standalone flow', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ce-connect-'))
  try {
    const pack = makePack('connect-pack')
    let registered
    const calls = []
    const ce = {
      registerProvider(input) {
        registered = input
        return () => { calls.push('unregistered') }
      },
      ensureReady: (id, r) => ({ id, root: r, state: 'ready', settled: Promise.resolve('ready') }),
      setupStatus: (id, r) => ({ providerId: id, root: r, state: 'ready' }),
    }
    const hostCtx = { get: name => (name === CONTEXT_ENHANCE_SERVICE ? ce : undefined) }
    const hostHandle = connectProvider(hostCtx, pack)
    assert.equal(hostHandle.kind, 'host')
    assert.equal(registered.id, 'connect-pack')
    assert.equal(hostHandle.setupStatus(root).state, 'ready')
    await hostHandle.dispose()
    assert.deepEqual(calls, ['unregistered'])

    // No host service: the same lifecycle runs through a local setup flow.
    const ports = createFakePorts()
    const standalone = connectProvider({}, pack, { ports })
    assert.equal(standalone.kind, 'standalone')
    const gate = standalone.ensureReady(root, { id: 'agent' })
    assert.equal(await gate.settled, 'ready')
    assert.equal(standalone.setupStatus(root).state, 'ready')
    assert.equal(standalone.setupStatus(root).command, null)
    await standalone.dispose()

    assert.throws(() => connectProvider({}, pack, { mode: 'host' }), /contextEnhance service is not available/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('integration: createContextEnhanceService exposes the service surface', () => {
  const service = createContextEnhanceService({
    hub: {
      registerProvider: () => () => {},
      unregisterProvider: () => true,
      ensureReady: () => undefined,
      setupStatus: () => null,
      state: () => ({ ok: true }),
    },
    version: '1.2.3',
  })
  assert.equal(service.version, '1.2.3')
  assert.equal(service.state().ok, true)
  assert.equal(typeof service.registerProvider, 'function')
})

test('dsh adapters: storageDomain KV and userQuestions questioner', async () => {
  const data = new Map()
  let closed = 0
  const storage = {
    async open() {
      return {
        table() {
          return {
            keys: () => [...data.keys()],
            get: key => data.get(key),
            put: async (key, value) => { data.set(key, value) },
          }
        },
        close: async () => { closed += 1 },
      }
    },
  }
  const kv = createStorageDomainKv({ storage, spec: { name: 'test' } })
  await kv.open()
  await kv.put('a', { n: 1 })
  assert.deepEqual(kv.get('a'), { n: 1 })
  assert.deepEqual(kv.keys(), ['a'])
  await kv.close()
  assert.equal(closed, 1)

  const asked = []
  const userQuestions = {
    async ask({ questions }) {
      asked.push(questions[0])
      return { answers: [{ id: questions[0].id, selected: ['让 Agent 安装'] }] }
    },
  }
  const questioner = createUserQuestioner(() => userQuestions)
  const answer = await questioner({ agent: { id: 'a' }, question: { id: 'q1', question: 'Install?' } })
  assert.deepEqual(answer, { selected: ['让 Agent 安装'] })
  assert.equal(asked.length, 1)
  const missing = await createUserQuestioner(() => undefined)({ agent: { id: 'a' }, question: {} })
  assert.equal(missing.unavailable, true)
})
