import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBootstrap as createBootstrapBase } from '../src/bootstrap/index.js'
import { loadCatalog } from '../src/catalog.js'
import { createLifecycleService } from '../src/lifecycle/service.js'
import { defineToolLifecycle, normalizeProbeResult } from '../src/lifecycle/contract.js'
import { REFRESH_MS, bootstrapDefinitions, hostToolDefinitions, toolLifecycleOf, toolLifecycles } from '../../../builtin/index.js'

const createBootstrap = options => createBootstrapBase({
  definitions: bootstrapDefinitions,
  toolDefinitions: hostToolDefinitions,
  ...options,
})
import {
  createEnhanceCommand,
  parseEnhanceCommand,
  registerCommands,
} from '../src/commands.js'
import { canonicalDir } from '../src/scopes/shared.js'
import { providerRootFor } from '../src/scopes/root.js'

const rootDir = fileURLToPath(new URL('../../..', import.meta.url))
const { providers } = loadCatalog(rootDir)

function makeDir() {
  return mkdtempSync(join(tmpdir(), 'context-enhance-lifecycle-'))
}

function samePath(a, b) {
  return canonicalDir(a) === canonicalDir(b)
}

function providerOf(id) {
  const provider = providers.find(candidate => candidate.id === id)
  assert.ok(provider, `missing provider ${id}`)
  return provider
}

// --------------------------------------------------------------- contract

test('lifecycle contract: each tool declares only the stages it has; Context Mode has no project stage', () => {
  const codegraph = toolLifecycleOf(providerOf('codegraph'))
  assert.equal(codegraph.hasProject, true)
  assert.equal(codegraph.gated, true)
  assert.equal(codegraph.refreshMs, REFRESH_MS)
  assert.equal(typeof codegraph.revision, 'number')
  assert.equal(typeof codegraph.probe, 'function')
  assert.equal(typeof codegraph.run, 'function')
  assert.ok(codegraph.requires.includes('codegraph-cli'))

  const sidegraph = toolLifecycleOf(providerOf('sidegraph'))
  assert.deepEqual(sidegraph.pins, { sidegraph: '0.41.0', graphifyy: '0.9.90' })
  assert.ok(sidegraph.requires.includes('graphify'))

  const serena = toolLifecycleOf(providerOf('serena'))
  assert.equal(serena.gated, false, 'Serena MCP is not gated on its project index')

  const contextMode = toolLifecycleOf(providerOf('context-mode'))
  assert.equal(contextMode, toolLifecycles['context-mode'])
  assert.equal(contextMode.hasProject, false)
  assert.equal(contextMode.run, undefined)
  assert.equal(contextMode.gated, false)
  assert.deepEqual([...contextMode.requires], ['node', 'npx'])

  const semgrep = toolLifecycleOf(providerOf('semgrep'))
  assert.equal(semgrep, toolLifecycles.semgrep)
  assert.equal(semgrep.hasProject, false)
  assert.equal(semgrep.run, undefined)
  assert.deepEqual([...semgrep.requires], ['uv'])

  assert.equal(toolLifecycleOf({ id: 'unknown-provider' }), undefined)
  assert.equal(toolLifecycleOf(null), undefined)
})

test('lifecycle contract: defineToolLifecycle validates the optional machine/project stages and normalizes probes', () => {
  const machineOnly = defineToolLifecycle({ id: 'machine-only', machine: { requires: ['uv'] } })
  assert.equal(machineOnly.hasProject, false)
  assert.deepEqual([...machineOnly.requires], ['uv'])

  const withProject = defineToolLifecycle({
    id: 'demo', title: 'Demo', machine: { requires: ['uv', 'git'] },
    project: {
      gated: true, refreshMs: 5, revision: 2, pins: { demo: '1.0.0' },
      probe: () => ({ ok: true, detail: 'artifact found' }),
      setup: async () => ({ state: 'ready' }),
    },
  })
  assert.equal(withProject.hasProject, true)
  assert.equal(withProject.title, 'Demo')
  assert.equal(withProject.gated, true)
  assert.equal(withProject.refreshMs, 5)
  assert.equal(withProject.revision, 2)
  assert.deepEqual(withProject.pins, { demo: '1.0.0' })
  assert.ok(Object.isFrozen(withProject))
  assert.ok(Object.isFrozen(withProject.requires))

  assert.throws(() => defineToolLifecycle({ id: 'Bad Id' }), /id must match/)
  assert.throws(() => defineToolLifecycle({ id: 'x', project: { probe: () => true } }), /setup must be a function/)
  assert.throws(() => defineToolLifecycle({ id: 'x', project: { setup: async () => ({}) } }), /probe must be a function/)
  assert.throws(() => defineToolLifecycle({ id: 'x', project: { probe: () => true, setup: async () => ({}), gated: 'yes' } }), /gated must be a boolean/)
  assert.throws(() => defineToolLifecycle({ id: 'x', project: { probe: () => true, setup: async () => ({}), pins: { x: 1 } } }), /pins must map/)
  assert.throws(() => defineToolLifecycle({ id: 'x', machine: { requires: [''] } }), /machine.requires/)

  assert.deepEqual(normalizeProbeResult(true), { ok: true })
  assert.deepEqual(normalizeProbeResult({ ok: false, detail: 'missing' }), { ok: false, detail: 'missing' })
  assert.throws(() => normalizeProbeResult({ detail: 'no ok' }), /must return a boolean/)
})

test('built-in probes are sync read-only checks of the project artifacts', () => {
  const dir = makeDir()
  try {
    const codegraph = toolLifecycleOf(providerOf('codegraph'))
    const serena = toolLifecycleOf(providerOf('serena'))
    const sidegraph = toolLifecycleOf(providerOf('sidegraph'))
    assert.equal(codegraph.probe({ root: dir }).ok, false)
    assert.equal(serena.probe({ root: dir }).ok, false)
    assert.equal(sidegraph.probe({ root: dir }).ok, false)

    mkdirSync(join(dir, '.codegraph'))
    assert.equal(codegraph.probe({ root: dir }).ok, true)
    mkdirSync(join(dir, '.serena'))
    writeFileSync(join(dir, '.serena', 'project.yml'), 'project_name: demo\n')
    assert.equal(serena.probe({ root: dir }).ok, true)
    mkdirSync(join(dir, '.sidegraph'))
    assert.equal(sidegraph.probe({ root: dir }).ok, false, 'store alone is not enough')
    mkdirSync(join(dir, 'graphify-out'))
    writeFileSync(join(dir, 'graphify-out', 'graph.json'), '{}')
    assert.equal(sidegraph.probe({ root: dir }).ok, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ------------------------------------------------------ root resolution

test('providerRootFor is the single per-provider root rule: git root, project markers, session cwd', () => {
  const outer = makeDir()
  const inner = join(outer, 'packages', 'app')
  const plain = makeDir()
  try {
    mkdirSync(join(outer, '.git'))
    mkdirSync(inner, { recursive: true })
    mkdirSync(join(inner, '.serena'), { recursive: true })
    writeFileSync(join(inner, '.serena', 'project.yml'), 'project_name: inner\n')

    assert.ok(samePath(providerRootFor(providerOf('codegraph'), inner), outer), 'global CodeGraph uses the git root')
    assert.ok(samePath(providerRootFor(providerOf('serena'), inner), inner), 'Serena prefers its own .serena/project.yml')
    assert.ok(samePath(providerRootFor(providerOf('sidegraph'), inner), outer), 'Sidegraph uses .git')
    assert.ok(samePath(providerRootFor(providerOf('context-mode'), inner), inner), 'session scope uses the session cwd')

    mkdirSync(join(outer, 'deep', 'dir'), { recursive: true })
    assert.ok(samePath(providerRootFor(providerOf('serena'), join(outer, 'deep', 'dir')), outer), 'without .serena it walks to .git')
    assert.ok(samePath(providerRootFor(providerOf('sidegraph'), plain), plain), 'no git: project providers fall back to cwd')
    assert.ok(samePath(providerRootFor(providerOf('codegraph'), plain), plain))
    assert.equal(providerRootFor(providerOf('codegraph'), undefined), undefined)
    assert.equal(providerRootFor(providerOf('codegraph'), ''), undefined)
  } finally {
    rmSync(outer, { recursive: true, force: true })
    rmSync(plain, { recursive: true, force: true })
  }
})

// ------------------------------------------------------ lifecycle service

function makeService({ enabled, definitions, cwd }) {
  const runs = []
  const wrapped = {}
  for (const [id, definition] of Object.entries(definitions)) {
    wrapped[id] = {
      ...definition,
      async run(ctx) {
        runs.push({ id, root: ctx.root, provider: ctx.provider.id })
        return await definition.run(ctx)
      },
    }
  }
  const bootstrap = createBootstrap({
    definitions: wrapped,
    exec: async () => ({ ok: true, code: 0, stdout: '', stderr: '' }),
    which: () => '/fake/bin/tool',
    warn: () => {},
  })
  const ctx = {
    get(service) {
      if (service === 'workingDirectory') return { get: session => session?.cwd }
      return undefined
    },
  }
  const service = createLifecycleService({
    ctx,
    providers,
    bootstrap,
    isEnabled: id => enabled.has(id),
    // These tests drive fake bootstrap definitions that do not create real
    // artifacts; keep the real participation (hasProject / requires) and make
    // the artifact probe always true.
    lifecycleOf: provider => {
      const real = toolLifecycleOf(provider)
      if (real === undefined || real.hasProject !== true) return real
      return { ...real, probe: () => ({ ok: true }), revision: 'test', pins: {} }
    },
    warn: () => {},
  })
  const agent = { id: 'agent-1', session: { cwd } }
  return { service, bootstrap, runs, agent }
}

function readyDefinition(id, { gated = false } = {}) {
  return { id, gated, refreshMs: REFRESH_MS, run: async () => ({ state: 'ready' }) }
}

test('service: init targets only enabled tools with a project stage, resolves one root per provider, and reports no-setup tools', async () => {
  const rootA = makeDir()
  const sub = join(rootA, 'nested')
  try {
    mkdirSync(join(rootA, '.git'))
    mkdirSync(sub)
    const { service, runs, agent } = makeService({
      enabled: new Set(['codegraph', 'sidegraph', 'context-mode']),
      definitions: {
        codegraph: readyDefinition('codegraph', { gated: true }),
        serena: readyDefinition('serena'),
        sidegraph: readyDefinition('sidegraph', { gated: true }),
      },
      cwd: sub,
    })

    const before = service.status({ agent })
    assert.deepEqual(before.results.map(entry => [entry.providerId, entry.state]), [
      ['codegraph', 'pending'], ['sidegraph', 'pending'],
    ])
    assert.equal(runs.length, 0, 'status must not start a task')
    assert.equal(before.noSetup.length, 1)
    assert.equal(before.noSetup[0].providerId, 'context-mode')
    assert.equal(before.noSetup[0].enabled, true)

    const result = await service.init({ agent })
    assert.deepEqual(result.results.map(entry => entry.providerId).sort(), ['codegraph', 'sidegraph'])
    for (const entry of result.results) {
      assert.equal(entry.state, 'ready')
      assert.ok(samePath(entry.root, rootA), 'global CodeGraph and git-rooted Sidegraph both resolve the repo root')
    }
    assert.deepEqual(result.noSetup.map(entry => entry.providerId), ['context-mode'])
    assert.deepEqual(runs.map(run => run.id).sort(), ['codegraph', 'sidegraph'])
  } finally {
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('service: each provider resolves its own root (Serena inside the repo, Sidegraph at the git root)', async () => {
  const outer = makeDir()
  const inner = join(outer, 'pkg', 'inner')
  try {
    mkdirSync(join(outer, '.git'))
    mkdirSync(join(inner, '.serena'), { recursive: true })
    writeFileSync(join(inner, '.serena', 'project.yml'), 'project_name: inner\n')
    const { service, agent } = makeService({
      enabled: new Set(['serena', 'sidegraph']),
      definitions: { serena: readyDefinition('serena'), sidegraph: readyDefinition('sidegraph') },
      cwd: inner,
    })
    const result = await service.init({ agent })
    const serena = result.results.find(entry => entry.providerId === 'serena')
    const sidegraph = result.results.find(entry => entry.providerId === 'sidegraph')
    assert.ok(samePath(serena.root, inner))
    assert.ok(samePath(sidegraph.root, outer))
  } finally {
    rmSync(outer, { recursive: true, force: true })
  }
})

test('service: invalid selections are rejected before running anything; status tolerates disabled/no-setup tools', async () => {
  const rootA = makeDir()
  try {
    mkdirSync(join(rootA, '.git'))
    const { service, runs, agent } = makeService({
      enabled: new Set(['codegraph', 'context-mode']),
      definitions: { codegraph: readyDefinition('codegraph') },
      cwd: rootA,
    })
    await assert.rejects(service.init({ agent, providerIds: ['nope'] }), error => error.code === 'UNKNOWN_PROVIDER')
    await assert.rejects(service.init({ agent, providerIds: ['serena'] }), error => error.code === 'NOT_ENABLED')
    await assert.rejects(service.init({ agent, providerIds: ['context-mode'] }), error => error.code === 'NOT_INITIALIZABLE')
    assert.equal(runs.length, 0)

    const status = service.status({ agent, providerIds: ['context-mode', 'serena'] })
    assert.deepEqual(status.results.map(entry => [entry.providerId, entry.state]), [['serena', 'disabled']])
    assert.deepEqual(status.noSetup.map(entry => [entry.providerId, entry.enabled]), [['context-mode', true]])

    const noCwd = makeService({ enabled: new Set(['codegraph']), definitions: { codegraph: readyDefinition('codegraph') }, cwd: undefined })
    await assert.rejects(noCwd.service.init({ agent: noCwd.agent }), error => error.code === 'NO_WORKDIR')
  } finally {
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('service: ready tools are reused on init, --refresh re-runs them, and init retries a failed task (activation does not)', async () => {
  const rootA = makeDir()
  try {
    mkdirSync(join(rootA, '.git'))
    let attempts = 0
    const flaky = {
      id: 'codegraph', gated: true, refreshMs: REFRESH_MS,
      run: async () => {
        attempts += 1
        return attempts === 1 ? { state: 'failed', message: 'first try failed' } : { state: 'ready' }
      },
    }
    const { service, bootstrap, runs, agent } = makeService({
      enabled: new Set(['codegraph']),
      definitions: { codegraph: flaky },
      cwd: rootA,
    })

    const first = await service.init({ agent })
    assert.equal(first.results[0].state, 'failed')
    assert.equal(first.results[0].message, 'first try failed')
    assert.equal(runs.length, 1)

    // The lazy activation path does not auto-retry a failed task.
    const lazy = bootstrap.ensure(providerOf('codegraph'), rootA, agent)
    assert.equal(await lazy.settled, 'failed')
    assert.equal(runs.length, 1)

    const second = await service.init({ agent })
    assert.equal(second.results[0].state, 'ready')
    assert.equal(runs.length, 2, 'explicit init retries failed work')

    const third = await service.init({ agent })
    assert.equal(third.results[0].state, 'ready')
    assert.equal(third.results[0].reused, true)
    assert.equal(runs.length, 2, 'ready is reused')

    const refreshed = await service.init({ agent, refresh: true })
    assert.equal(refreshed.results[0].state, 'ready')
    assert.equal(refreshed.results[0].reused, undefined)
    assert.equal(runs.length, 3, '--refresh reruns a ready tool')
  } finally {
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('service: concurrent inits join the same single-flight task', async () => {
  const rootA = makeDir()
  try {
    mkdirSync(join(rootA, '.git'))
    let release
    const gate = new Promise(resolve => { release = resolve })
    let runs = 0
    const { service, agent, runs: runList } = makeService({
      enabled: new Set(['codegraph']),
      definitions: {
        codegraph: {
          id: 'codegraph', gated: true,
          run: async ctx => { runs += 1; ctx.step('working'); await gate; return { state: 'ready' } },
        },
      },
      cwd: rootA,
    })
    const first = service.init({ agent })
    const second = service.init({ agent })
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(runs, 1)
    assert.equal(runList.length, 1)
    release()
    const [a, b] = await Promise.all([first, second])
    assert.equal(a.results[0].state, 'ready')
    assert.equal(b.results[0].state, 'ready')
    assert.equal(runs, 1)
  } finally {
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('service: init starts multiple targets through a small worker pool (default concurrency 2)', async () => {
  const rootA = makeDir()
  try {
    mkdirSync(join(rootA, '.git'))
    const pending = []
    let active = 0
    let maxActive = 0
    let started = 0
    const slow = id => ({
      id, refreshMs: REFRESH_MS,
      async run(ctx) {
        active += 1
        started += 1
        maxActive = Math.max(maxActive, active)
        ctx.step('working')
        await new Promise(resolve => pending.push(resolve))
        active -= 1
        return { state: 'ready' }
      },
    })
    const { service, agent } = makeService({
      enabled: new Set(['codegraph', 'serena', 'sidegraph']),
      definitions: { codegraph: slow('codegraph'), serena: slow('serena'), sidegraph: slow('sidegraph') },
      cwd: rootA,
    })
    const promise = service.init({ agent })
    while (started < 2) await new Promise(resolve => setTimeout(resolve, 2))
    assert.equal(active, 2, 'two targets start together')
    assert.equal(maxActive, 2)
    assert.equal(started, 2, 'the third target waits for a free slot')
    pending.shift()()
    while (started < 3) await new Promise(resolve => setTimeout(resolve, 2))
    while (pending.length > 0) pending.shift()()
    const result = await promise
    assert.deepEqual(result.results.map(entry => entry.state), ['ready', 'ready', 'ready'])
    assert.equal(maxActive, 2, 'never more than two recipes run at once')
  } finally {
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('service: cancel aborts only active tasks of the current project; status/retry/refresh after cancel', async () => {
  const rootA = makeDir()
  try {
    mkdirSync(join(rootA, '.git'))
    let release
    const gate = new Promise(resolve => { release = resolve })
    const { service, runs, agent } = makeService({
      enabled: new Set(['codegraph']),
      definitions: {
        codegraph: {
          id: 'codegraph', gated: true,
          run: async ctx => {
            ctx.step('working')
            await new Promise(resolve => {
              const timer = setTimeout(resolve, 2000)
              ctx.signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
            })
            if (ctx.signal.aborted) throw new Error('aborted')
            return { state: 'ready' }
          },
        },
      },
      cwd: rootA,
    })
    const pending = service.init({ agent })
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(runs.length, 1)
    const cancelled = service.cancel({ agent })
    assert.equal(cancelled.cancelled.length, 1)
    assert.equal(cancelled.cancelled[0].providerId, 'codegraph')
    const result = await pending
    assert.equal(result.results[0].state, 'cancelled')
    release()
    assert.equal(service.status({ agent }).results[0].state, 'pending')
    assert.equal(service.cancel({ agent }).cancelled.length, 0)
  } finally {
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('service: start returns a snapshot immediately and leaves the work running', async () => {
  const rootA = makeDir()
  try {
    mkdirSync(join(rootA, '.git'))
    let release
    const gate = new Promise(resolve => { release = resolve })
    const { service, agent } = makeService({
      enabled: new Set(['codegraph']),
      definitions: {
        codegraph: {
          id: 'codegraph', refreshMs: REFRESH_MS,
          run: async ctx => { ctx.step('working'); await gate; return { state: 'ready' } },
        },
      },
      cwd: rootA,
    })
    const snapshot = service.start({ agent })
    assert.equal(snapshot.results.length, 1)
    assert.ok(['checking', 'running'].includes(snapshot.results[0].state), `unexpected ${snapshot.results[0].state}`)
    release()
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (service.status({ agent }).results[0].state === 'ready') break
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.equal(service.status({ agent }).results[0].state, 'ready')
  } finally {
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('service: an explicit root overrides per-provider resolution; missing cwd and root is an error', async () => {
  const rootA = makeDir()
  const override = makeDir()
  try {
    mkdirSync(join(rootA, '.git'))
    const { service, runs, agent } = makeService({
      enabled: new Set(['codegraph', 'serena']),
      definitions: { codegraph: readyDefinition('codegraph'), serena: readyDefinition('serena') },
      cwd: rootA,
    })
    const result = await service.init({ agent, root: override })
    assert.equal(result.results.length, 2)
    for (const entry of result.results) assert.ok(samePath(entry.root, override))
    for (const run of runs) assert.ok(samePath(run.root, override))

    const noCwd = makeService({ enabled: new Set(['codegraph']), definitions: { codegraph: readyDefinition('codegraph') }, cwd: undefined })
    assert.throws(() => noCwd.service.status({ agent: noCwd.agent }), error => error.code === 'NO_WORKDIR')
  } finally {
    rmSync(rootA, { recursive: true, force: true })
    rmSync(override, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------- runner options

test('runner options: retry restarts a terminal task, refresh restarts a ready one, active tasks are always joined', async () => {
  const rootA = '/runner/options/a'
  let runs = 0
  const definition = {
    id: 'demo', gated: false, refreshMs: 1_000_000,
    async run() { runs += 1; return runs === 1 ? { state: 'failed' } : { state: 'ready' } },
  }
  const bootstrap = createBootstrap({ definitions: { demo: definition }, exec: async () => ({ ok: true }), which: () => undefined, now: () => 0 })
  const provider = { id: 'demo-provider', bootstrap: 'demo' }
  try {
    // Default (lazy) ensure does not restart a failed task.
    let gate = bootstrap.ensure(provider, rootA, AGENT)
    assert.equal(await gate.settled, 'failed')
    gate = bootstrap.ensure(provider, rootA, AGENT)
    assert.equal(await gate.settled, 'failed')
    assert.equal(runs, 1)

    // Explicit retry restarts it.
    gate = bootstrap.ensure(provider, rootA, AGENT, { retry: true })
    assert.equal(await gate.settled, 'ready')
    assert.equal(runs, 2)

    // Ready within the refresh window: same task unless refresh is explicit.
    gate = bootstrap.ensure(provider, rootA, AGENT)
    assert.equal(await gate.settled, 'ready')
    assert.equal(runs, 2)
    gate = bootstrap.ensure(provider, rootA, AGENT, { refresh: true })
    assert.equal(await gate.settled, 'ready')
    assert.equal(runs, 3)
    assert.equal(bootstrap.roots('demo-provider')[0].mode, 'refresh')
  } finally {
    bootstrap.shutdown()
  }
})

test('runner options: cancel(provider, root) only aborts that project; other roots keep running', async () => {
  const started = []
  let release
  const blocker = new Promise(resolve => { release = resolve })
  const definition = {
    id: 'slow', gated: false,
    async run(ctx) {
      started.push(ctx.root)
      ctx.step('working')
      await Promise.race([
        blocker,
        new Promise(resolve => ctx.signal.addEventListener('abort', resolve, { once: true })),
      ])
      if (ctx.signal.aborted) throw new Error('aborted')
      return { state: 'ready' }
    },
  }
  const bootstrap = createBootstrap({ definitions: { slow: definition }, exec: async () => ({ ok: true }), which: () => undefined })
  const provider = { id: 'slow-provider', bootstrap: 'slow' }
  try {
    const a = bootstrap.ensure(provider, '/root/a', AGENT)
    const b = bootstrap.ensure(provider, '/root/b', AGENT)
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(started.length, 2)
    bootstrap.cancel('slow-provider', '/root/a')
    assert.equal(await a.settled, 'cancelled')
    assert.equal(b.state, 'running')
    release()
    assert.equal(await b.settled, 'ready')
    assert.equal(bootstrap.roots('slow-provider').length, 1)
    assert.ok(samePath(bootstrap.roots('slow-provider')[0].root, '/root/b'))
  } finally {
    bootstrap.shutdown()
  }
})

const AGENT = { id: 'agent-runner', session: { cwd: '/' } }

// --------------------------------------------------------------- commands

test('parseEnhanceCommand: subcommands, provider ids, --refresh placement and errors', () => {
  assert.deepEqual(parseEnhanceCommand(''), { ok: true, subcommand: 'help', providerIds: [], refresh: false })
  assert.equal(parseEnhanceCommand('--help').subcommand, 'help')
  assert.deepEqual(parseEnhanceCommand('init'), { ok: true, subcommand: 'init', providerIds: [], refresh: false })
  assert.deepEqual(parseEnhanceCommand('init CodeGraph SERENA --refresh'), {
    ok: true, subcommand: 'init', providerIds: ['codegraph', 'serena'], refresh: true,
  })
  assert.deepEqual(parseEnhanceCommand('status serena'), { ok: true, subcommand: 'status', providerIds: ['serena'], refresh: false })
  assert.equal(parseEnhanceCommand('bogus').ok, false)
  assert.equal(parseEnhanceCommand('status --refresh').ok, false)
  assert.equal(parseEnhanceCommand('init --what').ok, false)
})

function fakeHub(overrides = {}) {
  const calls = []
  const hub = {
    calls,
    async initProject(options) { calls.push(['initProject', options]); return { root: '/tmp/demo', results: [], noSetup: [] } },
    projectInitStatus(options) { calls.push(['projectInitStatus', options]); return { root: '/tmp/demo', results: [], noSetup: [] } },
    async retryProjectInit(options) { calls.push(['retryProjectInit', options]); return { root: '/tmp/demo', results: [], noSetup: [] } },
    async cancelProjectInit(options) { calls.push(['cancelProjectInit', options]); return { root: '/tmp/demo', cancelled: [] } },
    ...overrides,
  }
  return hub
}

test('command: init formats every terminal state, reuses ready rows and makes failures an error result', async () => {
  const hub = fakeHub({
    async initProject(options) {
      hub.calls.push(['initProject', options])
      return {
        root: '/tmp/demo',
        results: [
          { providerId: 'codegraph', name: 'CodeGraph', root: '/tmp/demo', state: 'ready', step: 'ready', reused: true, message: null, command: null },
          { providerId: 'serena', name: 'Serena', root: '/tmp/demo', state: 'failed', step: 'failed', message: 'index failed (exit 1)', command: 'uvx serena project index .' },
          { providerId: 'sidegraph', name: 'Sidegraph', root: '/tmp/demo', state: 'ready', step: 'ready', message: null, command: null },
        ],
        noSetup: [{ providerId: 'context-mode', name: 'Context Mode', enabled: true, requires: ['node', 'npx'] }],
      }
    },
  })
  const command = createEnhanceCommand(hub)
  assert.equal(command.name, 'enhance')
  const result = await command.handler({ agent: AGENT, rawInput: 'init --refresh' })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /CodeGraph\s+已就绪（本次跳过）/)
  assert.match(result.text, /Serena\s+失败/)
  assert.match(result.text, /index failed \(exit 1\)/)
  assert.match(result.text, /命令：uvx serena project index \./)
  assert.match(result.text, /Context Mode\s+无需项目初始化/)
  assert.match(result.text, /共 3 个功能：2 个已就绪/)
  assert.match(result.text, /\/enhance retry serena/)
  const options = hub.calls[0][1]
  assert.equal(options.refresh, true)
  assert.equal(options.agent, AGENT)
  assert.equal('providerIds' in options, false)
})

test('command: status is read-only, retry/cancel delegate, and an error from the hub becomes an error result', async () => {
  const hub = fakeHub({
    projectInitStatus(options) {
      hub.calls.push(['projectInitStatus', options])
      return {
        root: '/tmp/demo',
        results: [{ providerId: 'codegraph', name: 'CodeGraph', state: 'pending', step: 'pending' }],
        noSetup: [],
      }
    },
  })
  const command = createEnhanceCommand(hub)
  const status = await command.handler({ agent: AGENT, rawInput: 'status' })
  assert.equal(status.kind, 'success')
  assert.match(status.text, /CodeGraph\s+未初始化/)
  assert.match(status.text, /\/enhance init/)
  assert.equal(hub.calls.at(-1)[0], 'projectInitStatus')

  await command.handler({ agent: AGENT, rawInput: 'retry serena' })
  assert.deepEqual(hub.calls.at(-1)[1].providerIds, ['serena'])
  await command.handler({ agent: AGENT, rawInput: 'cancel sidegraph' })
  assert.equal(hub.calls.at(-1)[0], 'cancelProjectInit')

  const failing = fakeHub({ async initProject() { throw new Error('未知的 provider：nope') } })
  const failed = await createEnhanceCommand(failing).handler({ agent: AGENT, rawInput: 'init nope' })
  assert.equal(failed.kind, 'error')
  assert.match(failed.text, /未知的 provider：nope/)

  const noAgent = await command.handler({ rawInput: 'init' })
  assert.equal(noAgent.kind, 'error')
  assert.match(noAgent.text, /需要一个会话/)
})

test('registerCommands registers /enhance through ctx.inject([commands]) and tolerates a host without it', () => {
  let definition
  let injected = null
  const ctx = {
    inject(services, callback) {
      injected = services
      callback({
        effect(setup) { return setup() },
        commands: {
          register(candidate) {
            definition = candidate
            return () => {}
          },
        },
      })
    },
  }
  assert.equal(registerCommands(ctx, fakeHub()), true)
  assert.deepEqual(injected, ['commands'])
  assert.equal(definition.name, 'enhance')
  assert.equal(typeof definition.handler, 'function')
  assert.match(definition.description, /初始化/)

  assert.equal(registerCommands({}, fakeHub()), false)
  // No commands service in this callback: registration is skipped without throwing.
  assert.equal(registerCommands({ inject: (_services, callback) => callback({ effect: setup => setup(), commands: undefined }) }, fakeHub()), true)
})
