import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  defineToolLifecycle,
  createSetupFlow,
  createSetupLedger,
  createHostToolManager,
  createMemoryKv,
  createFileKv,
  createFakePorts,
  createQueueQuestioner,
  askInstallChoice,
  defineKvStore,
} from '../src/kit/index.js'

function makeRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'ce-kit-'))
  return dir
}

test('kit: defineToolLifecycle validates and freezes an independent lifecycle', () => {
  assert.throws(() => defineToolLifecycle({ id: 'Bad Id' }), /id must match/)
  assert.throws(() => defineToolLifecycle({ id: 'x', project: { probe: () => true } }), /setup must be a function/)
  const lifecycle = defineToolLifecycle({
    id: 'my-tool',
    project: {
      probe: () => false,
      setup: async () => ({ state: 'ready' }),
      gated: true,
      revision: 2,
      pins: { tool: '1.0.0' },
    },
  })
  assert.equal(lifecycle.hasProject, true)
  assert.equal(lifecycle.gated, true)
  assert.equal(Object.isFrozen(lifecycle), true)
  assert.equal(lifecycle.run !== undefined, true)
})

test('kit: createSetupFlow runs a lifecycle through injected ports, with no host', async () => {
  const root = makeRoot()
  try {
    const lifecycle = defineToolLifecycle({
      id: 'my-tool',
      project: {
        probe: ({ root: r }) => existsSync(join(r, '.my-tool')),
        async setup(ctx) {
          assert.equal(ctx.subject.id, 'my-tool')
          assert.equal(ctx.provider.id, 'my-tool')
          ctx.step('installing')
          const result = await ctx.exec('my-cli', ['init'])
          assert.equal(result.ok, true)
          writeFileSync(join(ctx.root, '.my-tool'), 'ok')
          return { state: 'ready' }
        },
      },
    })
    const ports = createFakePorts()
    const flow = createSetupFlow({
      definitions: { 'my-tool': lifecycle },
      exec: ports.exec,
      which: ports.which,
      questioner: ports.questioner,
      consentOf: ports.consentOf,
      rememberConsent: ports.rememberConsent,
      now: ports.now,
    })
    const subject = { id: 'my-tool', lifecycle }
    const gate = flow.ensure(subject, root, { id: 'agent' })
    assert.equal(await gate.settled, 'ready')
    assert.equal(flow.view('my-tool').state, 'ready')
    assert.equal(ports.calls.exec.length, 1)
    assert.equal(ports.calls.exec[0].command, 'my-cli')
    // A second ensure joins the ready record without re-running.
    const again = flow.ensure(subject, root, { id: 'agent' })
    assert.equal(await again.settled, 'ready')
    assert.equal(ports.calls.exec.length, 1)
    flow.shutdown()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('kit: createSetupFlow works with arbitrary subject ids and definitionOf', async () => {
  const root = makeRoot()
  try {
    const lifecycle = { id: 'ignored', gated: false, run: async () => ({ state: 'ready' }) }
    const flow = createSetupFlow({
      definitionOf: () => lifecycle,
      idOf: subject => subject.key,
      exec: async () => ({ ok: true, code: 0 }),
    })
    const gate = flow.ensure({ key: 'arbitrary-key' }, root, null)
    assert.equal(gate.id, 'arbitrary-key')
    assert.equal(gate.providerId, 'arbitrary-key')
    assert.equal(await gate.settled, 'ready')
    assert.equal(flow.view('arbitrary-key').state, 'ready')
    flow.shutdown()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('kit: createSetupLedger persists through memory and file KV stores', async () => {
  const dir = makeRoot()
  try {
    const memory = createMemoryKv()
    const ledger = createSetupLedger({ store: memory })
    assert.equal(await ledger.open(), 'store')
    await ledger.put('my-tool', dir, { state: 'ready', definitionRevision: '1', pins: { tool: '1.0.0' } })
    assert.equal(ledger.get('my-tool', dir).state, 'ready')
    assert.equal(ledger.storageMode(), 'store')
    assert.equal(memory.keys().length, 1)
    await ledger.close()

    const file = join(dir, 'kv.json')
    const fileLedger = createSetupLedger({ store: createFileKv(file) })
    assert.equal(await fileLedger.open(), 'store')
    await fileLedger.put('my-tool', dir, { state: 'ready', definitionRevision: 1, pins: {} })
    assert.equal(fileLedger.get('my-tool', dir).definitionRevision, '1')
    const onDisk = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(Object.keys(onDisk).length, 1)
    await fileLedger.close()

    // A fresh ledger over the same file resumes the record.
    const resumed = createSetupLedger({ store: createFileKv(file) })
    assert.equal(await resumed.open(), 'store')
    assert.equal(resumed.get('my-tool', dir).state, 'ready')
    await resumed.close()

    // No store -> memory mode, still usable.
    const plain = createSetupLedger()
    assert.equal(await plain.open(), 'memory')
    await plain.put('my-tool', dir, { state: 'ready' })
    assert.equal(plain.get('my-tool', dir).state, 'ready')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('kit: createHostToolManager installs only after a questioner answer and shares one job', async () => {
  const { defineHostTool } = await import('../src/kit/index.js')
  let installed = false
  const tool = defineHostTool({
    id: 'demo-cli',
    title: 'Demo CLI',
    probe: () => installed,
    command: () => 'demo-cli install',
    question: () => ({ header: 'Demo', question: 'Install Demo CLI?' }),
    async install(ctx) {
      installed = true
      ctx.addPath('/fake/bin')
    },
  })
  const queue = createQueueQuestioner(['让 Agent 安装'])
  const questioner = request => askInstallChoice({ questioner: queue.questioner, ...request })
  const manager = createHostToolManager({
    definitions: { 'demo-cli': tool },
    exec: async () => ({ ok: true, code: 0 }),
    which: () => '/fake/bin/demo-cli',
    questioner,
    consentOf: () => false,
    rememberConsent: async () => {},
  })
  try {
    const [a, b] = await Promise.all([
      manager.acquire('demo-cli', { agent: { id: 'a' } }),
      manager.acquire('demo-cli', { agent: { id: 'b' } }),
    ])
    assert.equal(a.ok, true)
    assert.equal(b.ok, true)
    assert.equal(installed, true)
    assert.equal(manager.pathDirs().includes('/fake/bin'), true)
    // Installed now: probe succeeds without asking again.
    const c = await manager.acquire('demo-cli', { agent: { id: 'a' } })
    assert.equal(c.ok, true)
  } finally {
    manager.shutdown()
  }
})

test('kit: install questions accept custom choices and never execute free text', async () => {
  const item = await askInstallChoice({
    questioner: async () => ({ selected: ['Install now'] }),
    agent: { id: 'a' },
    header: 'Demo',
    question: 'Install?',
    command: 'demo install',
    choices: [
      { key: 'agent', label: 'Install now', description: 'Run it.' },
      { key: 'manual', label: 'I will install', description: 'No command.' },
    ],
  })
  assert.deepEqual(item, { action: 'agent' })
  const custom = await askInstallChoice({
    questioner: async () => ({ selected: [], custom: 'sudo rm -rf /' }),
    agent: { id: 'a' },
    question: 'Install?',
  })
  assert.equal(custom.action, 'manual')
  assert.equal(custom.custom, 'sudo rm -rf /')
  const unavailable = await askInstallChoice({ questioner: undefined, agent: { id: 'a' }, question: 'Install?' })
  assert.deepEqual(unavailable, { action: 'manual', unavailable: true })
})

test('kit: defineKvStore rejects incomplete stores', () => {
  assert.throws(() => defineKvStore({ get() {} }), /put must be a function/)
  const store = createMemoryKv()
  assert.equal(defineKvStore(store), store)
})

test('kit: per-call definitions fill missing tools while host definitions win for shared keys', async () => {
  const { defineHostTool } = await import('../src/kit/index.js')
  const hostTool = defineHostTool({ id: 'shared', managed: false, probe: () => true })
  const packTool = defineHostTool({ id: 'shared', managed: false, probe: () => false })
  const packOwned = defineHostTool({ id: 'owned', managed: false, probe: () => true })
  const manager = createHostToolManager({
    definitions: { shared: hostTool },
    exec: async () => ({ ok: true, code: 0 }),
    which: () => '/fake/bin',
    consentOf: () => false,
  })
  try {
    const shared = await manager.acquire('shared', { definitions: { shared: packTool } })
    assert.equal(shared.ok, true, 'host definition wins for a shared key')
    const owned = await manager.acquire('owned', { definitions: { owned: packOwned } })
    assert.equal(owned.ok, true, 'pack-provided definition fills a key the host does not know')
    const unknown = await manager.acquire('owned')
    assert.equal(unknown.ok, false)
    assert.equal(unknown.state, 'failed')
  } finally {
    manager.shutdown()
  }
})
