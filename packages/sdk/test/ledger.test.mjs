import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBootstrap as createBootstrapBase } from '../src/bootstrap/index.js'
import { loadCatalog } from '../src/catalog.js'
import { createLifecycleService } from '../src/lifecycle/service.js'
import { REFRESH_MS, bootstrapDefinitions, hostToolDefinitions, toolLifecycleOf } from '../../../builtin/index.js'

const createBootstrap = options => createBootstrapBase({
  definitions: bootstrapDefinitions,
  toolDefinitions: hostToolDefinitions,
  ...options,
})

const rootDir = fileURLToPath(new URL('../../..', import.meta.url))
const { providers } = loadCatalog(rootDir)
const codegraph = providers.find(provider => provider.id === 'codegraph')

function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'context-enhance-ledger-'))
  mkdirSync(join(dir, '.git'))
  return dir
}

function createFakeStorage({ failOpen = false } = {}) {
  const data = new Map()
  let opens = 0
  let closes = 0
  return {
    data,
    get opens() { return opens },
    get closes() { return closes },
    async open() {
      opens += 1
      if (failOpen) throw new Error('storage offline')
      return {
        table(name) {
          if (name !== 'setups') throw new Error(`unexpected table ${name}`)
          return {
            keys: () => [...data.keys()],
            get: key => (data.has(key) ? structuredClone(data.get(key)) : undefined),
            put: async (key, value) => { data.set(key, structuredClone(value)) },
          }
        },
        close: async () => { closes += 1 },
      }
    },
  }
}

function createService({ root, storage, lifecycleOverrides, run }) {
  let runs = 0
  const definitions = {
    codegraph: {
      id: 'codegraph',
      gated: true,
      refreshMs: REFRESH_MS,
      async run(ctx) {
        runs += 1
        return await run(ctx, runs)
      },
    },
  }
  const bootstrap = createBootstrap({ definitions, exec: async () => ({ ok: true, code: 0 }), which: () => '/fake/bin/tool', warn: () => {} })
  const ctx = { get: service => (service === 'workingDirectory' ? { get: session => session?.cwd } : undefined) }
  const real = toolLifecycleOf(codegraph)
  const lifecycleOf = provider => (provider.id === 'codegraph' ? { ...real, ...(lifecycleOverrides ?? {}) } : undefined)
  const service = createLifecycleService({
    ctx,
    providers,
    bootstrap,
    isEnabled: id => id === 'codegraph',
    lifecycleOf,
    getStorage: () => storage,
    setupDomain: { name: 'test_domain', version: 1 },
    warn: () => {},
  })
  const agent = { id: 'agent-1', session: { cwd: root } }
  return { service, bootstrap, agent, get runs() { return runs } }
}

function readyRun(ctx) {
  mkdirSync(join(ctx.root, '.codegraph'), { recursive: true })
  return { state: 'ready' }
}

test('ledger: a fresh record (probe + revision + pins) makes a new service report ready and skip the recipe', async () => {
  const root = makeProject()
  const storage = createFakeStorage()
  const first = createService({ root, storage, run: readyRun })
  await first.service.hydrate()
  try {
    assert.equal(first.service.storageMode(), 'domain')
    const initial = await first.service.init({ agent: first.agent })
    assert.equal(initial.results[0].state, 'ready')
    assert.equal(first.runs, 1)
    assert.equal(storage.data.size, 1)
    const stored = [...storage.data.values()][0]
    assert.equal(stored.providerId, 'codegraph')
    assert.equal(stored.state, 'ready')
    assert.equal(stored.definitionRevision, '1')
    assert.deepEqual(stored.pins, { codegraph: '1.6.7' })
    await first.service.close()
    assert.equal(storage.closes, 1)
  } finally {
    await first.service.close()
  }

  // A fresh runner + fresh service over the same storage = a plugin restart.
  const second = createService({ root: root, storage, run: readyRun })
  await second.service.hydrate()
  try {
    assert.equal(second.service.status({ agent: second.agent }).results[0].state, 'ready')
    const resumed = await second.service.init({ agent: second.agent })
    assert.equal(resumed.results[0].state, 'ready')
    assert.equal(resumed.results[0].reused, true)
    assert.equal(second.runs, 0, 'a fresh ledger record skips the recipe')
    const gate = second.service.ensure(codegraph, root, second.agent)
    assert.equal(gate.state, 'ready')
    assert.equal(await gate.settled, 'ready')
    assert.equal(second.runs, 0, 'the runtime gate is ready without creating a task')
    assert.equal(second.service.setups().length, 1)
    assert.equal(second.service.setups()[0].state, 'ready')
  } finally {
    await second.service.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('ledger: deleting the artifact makes it pending and init repairs only that project', async () => {
  const root = makeProject()
  const other = makeProject()
  const storage = createFakeStorage()
  const svc = createService({ root, storage, run: readyRun })
  await svc.service.hydrate()
  try {
    await svc.service.init({ agent: svc.agent })
    assert.equal(svc.runs, 1)
    await svc.service.init({ agent: svc.agent, root: other })
    assert.equal(svc.runs, 2)
    assert.equal(svc.service.setups().length, 2)
    assert.ok(svc.service.setups().every(entry => entry.state === 'ready'))

    rmSync(join(root, '.codegraph'), { recursive: true, force: true })
    const status = svc.service.status({ agent: svc.agent })
    assert.equal(status.results[0].state, 'pending')
    const again = await svc.service.init({ agent: svc.agent })
    assert.equal(again.results[0].state, 'ready')
    assert.equal(svc.runs, 3, 'only the broken project ran again')
    assert.equal(svc.service.status({ agent: svc.agent, root: other }).results[0].state, 'ready')
  } finally {
    await svc.service.close()
    rmSync(root, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test('ledger: a changed recipe revision or pin makes the old record stale', async () => {
  const root = makeProject()
  const storage = createFakeStorage()
  const first = createService({ root, storage, run: readyRun })
  await first.service.hydrate()
  try {
    assert.equal((await first.service.init({ agent: first.agent })).results[0].state, 'ready')
  } finally {
    await first.service.close()
  }

  try {
    // revision bumped: stale
    const bumped = createService({ root, storage, lifecycleOverrides: { revision: 2 }, run: readyRun })
    await bumped.service.hydrate()
    try {
      assert.equal(bumped.service.status({ agent: bumped.agent }).results[0].state, 'pending')
      const result = await bumped.service.init({ agent: bumped.agent })
      assert.equal(result.results[0].state, 'ready')
      assert.equal(bumped.runs, 1)
    } finally {
      await bumped.service.close()
    }
    // pins changed: stale again
    const pinned = createService({ root, storage, lifecycleOverrides: { revision: 2, pins: { codegraph: '9.9.9' } }, run: readyRun })
    await pinned.service.hydrate()
    try {
      assert.equal(pinned.service.status({ agent: pinned.agent }).results[0].state, 'pending')
      await pinned.service.init({ agent: pinned.agent })
      assert.equal(pinned.runs, 1)
    } finally {
      await pinned.service.close()
    }
  } finally {
    await first.service.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('ledger: a failed refresh of still-valid artifacts keeps ready + warning; a valid refresh clears it', async () => {
  const root = makeProject()
  const storage = createFakeStorage()
  const svc = createService({
    root,
    storage,
    async run(ctx, count) {
      if (count === 1) return readyRun(ctx)
      if (count === 2) return { state: 'failed', message: 'refresh broke' }
      return readyRun(ctx)
    },
  })
  await svc.service.hydrate()
  try {
    await svc.service.init({ agent: svc.agent })
    assert.equal(svc.runs, 1)

    const refreshed = await svc.service.init({ agent: svc.agent, refresh: true })
    assert.equal(svc.runs, 2)
    assert.equal(refreshed.results[0].state, 'ready', 'valid artifacts stay ready after a failed refresh')
    assert.match(refreshed.results[0].warning ?? '', /refresh broke/)
    assert.equal(svc.service.status({ agent: svc.agent }).results[0].state, 'ready')
    const stored = [...storage.data.values()][0]
    assert.equal(stored.state, 'ready')
    assert.match(stored.warning, /refresh broke/)

    // Not due and not forced: the ready+warning record is reused, no rerun.
    const reused = await svc.service.init({ agent: svc.agent })
    assert.equal(reused.results[0].reused, true)
    assert.equal(svc.runs, 2)

    // A valid refresh clears the warning.
    const clean = await svc.service.init({ agent: svc.agent, refresh: true })
    assert.equal(svc.runs, 3)
    assert.equal(clean.results[0].state, 'ready')
    assert.equal(clean.results[0].warning, undefined)
    assert.equal([...storage.data.values()][0].warning, '')
  } finally {
    await svc.service.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('ledger: a refresh that fails with missing artifacts becomes failed/pending; a fresh process shows pending', async () => {
  const root = makeProject()
  const storage = createFakeStorage()
  const svc = createService({
    root,
    storage,
    async run(ctx, count) {
      if (count === 1) return readyRun(ctx)
      return { state: 'failed', message: 'index broken' }
    },
  })
  await svc.service.hydrate()
  try {
    await svc.service.init({ agent: svc.agent })
    rmSync(join(root, '.codegraph'), { recursive: true, force: true })
    const refreshed = await svc.service.init({ agent: svc.agent, refresh: true })
    assert.equal(svc.runs, 2)
    assert.equal(refreshed.results[0].state, 'failed')
    assert.match(refreshed.results[0].message ?? '', /index broken/)
    const stored = [...storage.data.values()][0]
    assert.equal(stored.state, 'pending')
    assert.match(stored.lastError, /index broken/)
    await svc.service.close()
  } finally {
    await svc.service.close()
  }

  const restarted = createService({ root, storage, run: readyRun })
  await restarted.service.hydrate()
  try {
    const status = restarted.service.status({ agent: restarted.agent })
    assert.equal(status.results[0].state, 'pending')
    assert.match(status.results[0].message ?? '', /index broken/)
    assert.equal(restarted.runs, 0)
  } finally {
    await restarted.service.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('ledger: unavailable or failing storage degrades to memory without losing correctness in this process', async () => {
  for (const storage of [undefined, { open: async () => { throw new Error('no backend') } }]) {
    const root = makeProject()
    const svc = createService({ root, storage, run: readyRun })
    await svc.service.hydrate()
    try {
      assert.equal(svc.service.storageMode(), 'memory')
      const result = await svc.service.init({ agent: svc.agent })
      assert.equal(result.results[0].state, 'ready')
      assert.equal(svc.service.status({ agent: svc.agent }).results[0].state, 'ready')
      assert.equal(svc.service.setups()[0].state, 'ready')
    } finally {
      await svc.service.close()
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test('ledger: attachStorage after construction upgrades to the domain; attaching while the first open is in flight does not open twice', async () => {
  const root = makeProject()
  const storage = createFakeStorage()
  try {
    // Case 1: storage only becomes known after the service was constructed.
    const late = createService({ root, storage: undefined, run: readyRun })
    await late.service.hydrate()
    assert.equal(late.service.storageMode(), 'memory')
    assert.equal(await late.service.attachStorage(storage), 'domain')
    assert.equal(late.service.storageMode(), 'domain')
    const result = await late.service.init({ agent: late.agent })
    assert.equal(result.results[0].state, 'ready')
    assert.equal(await late.service.attachStorage(storage), 'domain')
    assert.equal(storage.opens, 1, 're-attaching an already open domain is a no-op')
    await late.service.close()

    // Case 2: storage was available at construction AND the host attaches it
    // right away (the real boot sequence: ctx.inject fires while open() runs).
    const storage2 = createFakeStorage()
    const fast = createService({ root, storage: storage2, run: readyRun })
    assert.equal(await fast.service.attachStorage(storage2), 'domain')
    assert.equal(storage2.opens, 1, 'the in-flight first open is awaited, not raced with a second open')
    await fast.service.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
