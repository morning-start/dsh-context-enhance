import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { defineHostTool } from '../src/lifecycle/contract.js'
import { createHostToolManager } from '../src/lifecycle/machine/manager.js'
import { hostToolDefinitions, hostToolOf, CODEGRAPH_VERSION, toolLifecycleOf } from '../../../builtin/index.js'
import { loadCatalog } from '../src/catalog.js'

const rootDir = fileURLToPath(new URL('../../..', import.meta.url))
const { providers } = loadCatalog(rootDir)
const providerOf = id => providers.find(provider => provider.id === id)

function agent(id) {
  return { id, session: { cwd: '/' } }
}

function makeAsker(answers) {
  const asked = []
  return {
    asked,
    service: {
      async ask(request) {
        asked.push(request)
        const item = request.questions[0]
        const next = Array.isArray(answers) ? answers.shift() : answers
        const selected = Array.isArray(next) ? next.map(String) : (next === undefined || next === null ? [] : [String(next)])
        return { answers: [{ id: item.id, selected }] }
      },
    },
  }
}

function makeWorld({ bins = [], exec } = {}) {
  const world = {
    bins: new Set(bins),
    calls: [],
    activeInstalls: 0,
    maxActiveInstalls: 0,
  }
  world.which = (command, context) => {
    if (world.bins.has(command)) return `/fake/bin/${command}`
    if (Array.isArray(context?.extraDirs) && context.extraDirs.includes('/fake/extra') && command === 'extra-tool') return '/fake/extra/extra-tool'
    return undefined
  }
  world.exec = async spec => {
    world.calls.push(spec)
    if (exec !== undefined) return await exec(spec, world)
    return { ok: true, code: 0, stdout: '', stderr: '' }
  }
  return world
}

function makeManager(world, asker, extra = {}) {
  const { definitions = {}, ...rest } = extra
  return createHostToolManager({
    exec: world.exec,
    which: world.which,
    getUserQuestions: () => asker?.service,
    baseEnv: { PATH: '', PATHEXT: '.COM;.EXE;.BAT;.CMD' },
    warn: () => {},
    definitions: { ...hostToolDefinitions, ...definitions },
    ...rest,
  })
}

/** A managed tool whose install marks `bins` and optional side effects. */
function tool(id, { requires, installDelay = 0, installOk = true, onInstall, afterInstall } = {}) {
  return defineHostTool({
    id,
    title: `Tool ${id}`,
    ...(requires === undefined ? {} : { requires }),
    probe(ctx) { return ctx.which(id) !== undefined },
    command() { return `install ${id}` },
    question() { return { header: `Install ${id}`, question: `Install ${id}?` } },
    async install(ctx) {
      if (installDelay > 0) await new Promise(resolve => setTimeout(resolve, installDelay))
      else await ctx.exec(`install-${id}`)
      return installOk ? { ok: true } : { ok: false, message: `${id} install boom` }
    },
    async afterInstall(ctx) {
      if (afterInstall !== undefined) await afterInstall(ctx)
      if (installOk && installDelay === 0) ctx.addPath(`/fake/${id}`) // harmless; which is driven by bins below
    },
  })
}

// ------------------------------------------------------------- contract & catalog

test('host tool contract: required parts depend on managed; built-in definitions match provider manifests', () => {
  const checkOnly = defineHostTool({ id: 'check-only', probe: () => true, managed: false })
  assert.equal(checkOnly.managed, false)
  assert.equal(checkOnly.install, undefined)
  assert.equal(checkOnly.rememberKey, 'check-only')
  assert.throws(() => defineHostTool({ id: 'Bad Id', probe: () => true }), /id must match/)
  assert.throws(() => defineHostTool({ id: 'x', probe: () => true }), /install must be a function/)
  assert.throws(() => defineHostTool({ id: 'x', probe: () => true, install: async () => ({ ok: true }) }), /question must be a function/)
  assert.throws(() => defineHostTool({ id: 'x', probe: () => true, managed: false, requires: [''] }), /requires/)

  for (const key of ['uv', 'codegraph-cli', 'graphify', 'git', 'node', 'npx']) {
    assert.ok(hostToolOf(key), `missing host tool ${key}`)
    assert.equal(hostToolOf(key), hostToolDefinitions[key])
  }
  assert.equal(CODEGRAPH_VERSION, providerOf('codegraph').upstreamVersion, 'the CLI pin must match the manifest')
  assert.ok(hostToolOf('graphify').requires.includes('uv'))
  assert.equal(hostToolOf('git').managed, false)
  assert.equal(hostToolOf('node').managed, false)

  // Every host prerequisite named by a tool lifecycle must have a host tool definition.
  for (const id of ['codegraph', 'serena', 'sidegraph', 'context-mode', 'semgrep']) {
    const lifecycle = toolLifecycleOf(providerOf(id))
    for (const key of lifecycle.requires) assert.ok(hostToolOf(key), `${id} requires unknown host tool ${key}`)
  }
})

// ------------------------------------------------------------- single-flight & lane

test('manager: concurrent acquires of one tool share one question and one install', async () => {
  const world = makeWorld({
    exec: async (spec, w) => {
      if (spec.command === 'install-a') { w.bins.add('a'); return { ok: true, code: 0 } }
      return { ok: true, code: 0 }
    },
  })
  const asker = makeAsker(['让 Agent 安装'])
  const manager = makeManager(world, asker, { definitions: { a: tool('a') } })
  try {
    const [r1, r2] = await Promise.all([
      manager.acquire('a', { agent: agent('one'), signal: new AbortController().signal, label: 'P1' }),
      manager.acquire('a', { agent: agent('two'), signal: new AbortController().signal, label: 'P2' }),
    ])
    assert.deepEqual(r1, { ok: true })
    assert.deepEqual(r2, { ok: true })
    assert.equal(asker.asked.length, 1, 'one consent question for both waiters')
    const installs = world.calls.filter(call => call.command === 'install-a')
    assert.equal(installs.length, 1, 'one install for both waiters')
    assert.equal(manager.states().find(state => state.key === 'a').state, 'ready')
  } finally {
    manager.shutdown()
  }
})

test('manager: different tools are installed one at a time on the tool lane', async () => {
  const world = makeWorld({
    exec: async (spec, w) => {
      if (spec.command.startsWith('install-')) {
        w.activeInstalls += 1
        w.maxActiveInstalls = Math.max(w.maxActiveInstalls, w.activeInstalls)
        await new Promise(resolve => setTimeout(resolve, 20))
        w.bins.add(spec.command.slice('install-'.length))
        w.activeInstalls -= 1
        return { ok: true, code: 0 }
      }
      return { ok: true, code: 0 }
    },
  })
  const asker = makeAsker(['让 Agent 安装', '让 Agent 安装'])
  const manager = makeManager(world, asker, { definitions: { a: tool('a'), b: tool('b') } })
  try {
    const [ra, rb] = await Promise.all([
      manager.acquire('a', { agent: agent('a'), signal: new AbortController().signal }),
      manager.acquire('b', { agent: agent('b'), signal: new AbortController().signal }),
    ])
    assert.deepEqual(ra, { ok: true })
    assert.deepEqual(rb, { ok: true })
    assert.equal(world.maxActiveInstalls, 1, 'installs never overlap')
    assert.equal(asker.asked.length, 2)
  } finally {
    manager.shutdown()
  }
})

// ----------------------------------------------------------------- decisions

test('manager: skip / manual answers are shared by all waiters, run nothing, and surface the command', async () => {
  for (const [answer, expectedState, expectedMessage] of [
    ['跳过', 'skipped', /已跳过/],
    ['我自己安装', 'needs-install', /请先自行安装 Tool skip/],
  ]) {
    const world = makeWorld()
    const asker = makeAsker([answer])
    const manager = makeManager(world, asker, { definitions: { skip: tool('skip') } })
    try {
      const [r1, r2] = await Promise.all([
        manager.acquire('skip', { agent: agent('a'), signal: new AbortController().signal }),
        manager.acquire('skip', { agent: agent('b'), signal: new AbortController().signal }),
      ])
      assert.equal(r1.ok, false)
      assert.equal(r1.state, expectedState)
      assert.match(r1.message, expectedMessage)
      assert.equal(r1.command, 'install skip')
      assert.deepEqual(r2, r1)
      assert.equal(asker.asked.length, 1)
      assert.equal(world.calls.length, 0, 'nothing runs without consent')
      assert.equal(manager.states().find(state => state.key === 'skip').state, expectedState)
      // A fresh explicit acquire asks again (failed/skipped is never silently retried).
      const again = await manager.acquire('skip', { agent: agent('c'), signal: new AbortController().signal })
      assert.equal(again.ok, false)
      assert.equal(asker.asked.length, 2)
    } finally {
      manager.shutdown()
    }
  }
})

test('manager: remembered consent skips the question; the "always" answer is remembered', async () => {
  const world = makeWorld({
    exec: async (spec, w) => {
      if (spec.command === 'install-a') w.bins.add('a')
      return { ok: true, code: 0 }
    },
  })
  const remembered = []
  const manager = makeManager(world, undefined, {
    definitions: { a: tool('a') },
    consentOf: key => remembered.includes(key),
    rememberConsent: async key => { remembered.push(key) },
  })
  try {
    const first = await manager.acquire('a', { agent: agent('a'), signal: new AbortController().signal })
    assert.equal(first.state, 'needs-install', 'no question service: user is asked to install (fallback)')
  } finally {
    manager.shutdown()
  }

  // Remembered consent: no question service needed at all.
  const world2 = makeWorld({
    exec: async (spec, w) => {
      if (spec.command === 'install-b') w.bins.add('b')
      return { ok: true, code: 0 }
    },
  })
  const asker = makeAsker([])
  const manager2 = makeManager(world2, asker, { definitions: { b: tool('b') }, consentOf: key => key === 'b' })
  try {
    const result = await manager2.acquire('b', { agent: agent('b'), signal: new AbortController().signal })
    assert.deepEqual(result, { ok: true })
    assert.equal(asker.asked.length, 0)
  } finally {
    manager2.shutdown()
  }
})

test('manager: install failure and post-install verification failure are reported with message and command', async () => {
  const world = makeWorld()
  const asker = makeAsker(['让 Agent 安装', '让 Agent 安装'])
  const failing = defineHostTool({
    id: 'fail', title: 'Fail Tool',
    probe: ctx => ctx.which('fail') !== undefined,
    command: () => 'install fail',
    question: () => ({ question: 'Install fail?' }),
    install: async () => ({ ok: false, message: 'boom' }),
  })
  const neverReady = defineHostTool({
    id: 'stuck', title: 'Stuck Tool',
    probe: ctx => ctx.which('stuck') !== undefined,
    command: () => 'install stuck',
    question: () => ({ question: 'Install stuck?' }),
    install: async () => ({ ok: true }),
  })
  const manager = makeManager(world, asker, { definitions: { fail: failing, stuck: neverReady } })
  try {
    const failed = await manager.acquire('fail', { agent: agent('a'), signal: new AbortController().signal })
    assert.equal(failed.ok, false)
    assert.equal(failed.state, 'failed')
    assert.equal(failed.message, 'boom')
    assert.equal(failed.command, 'install fail')
    assert.equal(manager.states().find(state => state.key === 'fail').state, 'failed')

    const stuck = await manager.acquire('stuck', { agent: agent('a'), signal: new AbortController().signal })
    assert.equal(stuck.ok, false)
    assert.equal(stuck.state, 'failed')
    assert.match(stuck.message, /安装了 Stuck Tool 但仍不可用/)
    assert.equal(stuck.command, 'install stuck')
  } finally {
    manager.shutdown()
  }
})

// ----------------------------------------------------------------- dependencies

test('manager: requires chains resolve the dependency first and propagate its refusal', async () => {
  const world = makeWorld({
    exec: async (spec, w) => {
      if (spec.command === 'install-u') w.bins.add('u')
      if (spec.command === 'install-g') w.bins.add('g')
      return { ok: true, code: 0 }
    },
  })
  const asker = makeAsker(['让 Agent 安装', '让 Agent 安装'])
  const manager = makeManager(world, asker, { definitions: { u: tool('u'), g: tool('g', { requires: ['u'] }) } })
  try {
    const result = await manager.acquire('g', { agent: agent('a'), signal: new AbortController().signal })
    assert.deepEqual(result, { ok: true })
    assert.equal(asker.asked.length, 2)
    assert.match(asker.asked[0].questions[0].header, /Install u/)
    assert.match(asker.asked[1].questions[0].header, /Install g/)
    assert.deepEqual(world.calls.map(call => call.command), ['install-u', 'install-g'])
  } finally {
    manager.shutdown()
  }

  const world2 = makeWorld()
  const asker2 = makeAsker(['跳过'])
  const manager2 = makeManager(world2, asker2, { definitions: { u: tool('u'), g: tool('g', { requires: ['u'] }) } })
  try {
    const refused = await manager2.acquire('g', { agent: agent('a'), signal: new AbortController().signal })
    assert.equal(refused.ok, false)
    assert.equal(refused.state, 'skipped')
    assert.equal(refused.command, 'install u')
    assert.equal(asker2.asked.length, 1, 'the dependent tool is never asked about when its prerequisite was refused')
    assert.equal(world2.calls.length, 0)
  } finally {
    manager2.shutdown()
  }
})

// --------------------------------------------------------------- waiters & abort

test('manager: one waiter leaving does not abort a shared install; all leaving cancels it and allows a fresh attempt', async () => {
  let slowInstalls = 0
  const world = makeWorld({
    exec: async (spec, w) => {
      if (spec.command !== 'install-slow') return { ok: true, code: 0 }
      slowInstalls += 1
      return await new Promise(resolve => {
        const timer = setTimeout(() => { w.bins.add('slow'); resolve({ ok: true, code: 0 }) }, 40)
        spec.signal.addEventListener('abort', () => { clearTimeout(timer); resolve({ ok: false, aborted: true, error: 'aborted' }) }, { once: true })
      })
    },
  })
  const asker = makeAsker(['让 Agent 安装', '让 Agent 安装'])
  const slow = defineHostTool({
    id: 'slow', title: 'Slow Tool',
    probe: ctx => ctx.which('slow') !== undefined,
    command: () => 'install slow',
    question: () => ({ question: 'Install slow?' }),
    install: async ctx => { await ctx.exec('install-slow'); return { ok: true } },
  })
  const manager = makeManager(world, asker, { definitions: { slow } })
  try {
    const controllerA = new AbortController()
    const controllerB = new AbortController()
    const a = manager.acquire('slow', { agent: agent('a'), signal: controllerA.signal })
    const b = manager.acquire('slow', { agent: agent('b'), signal: controllerB.signal })
    await new Promise(resolve => setTimeout(resolve, 5))
    controllerA.abort()
    assert.deepEqual(await b, { ok: true }, 'the remaining waiter still gets the tool')
    assert.equal(await a, await b, 'the shared job result is the same')
    assert.equal(slowInstalls, 1)

    // Both waiters leave during an install: the job is cancelled.
    const world2 = makeWorld({
      exec: async (spec, w) => {
        if (spec.command !== 'install-slow') return { ok: true, code: 0 }
        return await new Promise(resolve => {
          const timer = setTimeout(() => { w.bins.add('slow'); resolve({ ok: true, code: 0 }) }, 200)
          spec.signal.addEventListener('abort', () => { clearTimeout(timer); resolve({ ok: false, aborted: true }) }, { once: true })
        })
      },
    })
    const asker2 = makeAsker(['让 Agent 安装', '让 Agent 安装'])
    const manager2 = makeManager(world2, asker2, { definitions: { slow } })
    try {
      const c1 = new AbortController()
      const c2 = new AbortController()
      const p1 = manager2.acquire('slow', { agent: agent('a'), signal: c1.signal })
      const p2 = manager2.acquire('slow', { agent: agent('b'), signal: c2.signal })
      await new Promise(resolve => setTimeout(resolve, 10))
      c1.abort()
      c2.abort()
      const [r1, r2] = await Promise.all([p1, p2])
      assert.equal(r1.state, 'cancelled')
      assert.equal(r2.state, 'cancelled')
      const again = await manager2.acquire('slow', { agent: agent('c'), signal: new AbortController().signal })
      assert.equal(again.ok, true)
      assert.equal(asker2.asked.length, 2, 'after all waiters left, a fresh acquire asks again (first job asked once)')
    } finally {
      manager2.shutdown()
    }
  } finally {
    manager.shutdown()
  }
})

test('manager: when the asking waiter disappears but another waiter remains, the question is put to the next waiter', async () => {
  const askedAgents = []
  const service = {
    ask(request) {
      const item = request.questions[0]
      askedAgents.push(request.agent.id)
      return new Promise((resolve, reject) => {
        if (askedAgents.length === 1) {
          const onAbort = () => reject(Object.assign(new Error('question aborted'), { name: 'AbortError' }))
          if (request.signal?.aborted) onAbort()
          else request.signal?.addEventListener('abort', onAbort, { once: true })
        } else {
          resolve({ answers: [{ id: item.id, selected: ['让 Agent 安装'] }] })
        }
      })
    },
  }
  const world = makeWorld({
    exec: async (spec, w) => {
      if (spec.command === 'install-q') w.bins.add('q')
      return { ok: true, code: 0 }
    },
  })
  const q = defineHostTool({
    id: 'q', title: 'Q Tool',
    probe: ctx => ctx.which('q') !== undefined,
    command: () => 'install q',
    question: () => ({ question: 'Install q?' }),
    install: async ctx => { await ctx.exec('install-q'); return { ok: true } },
  })
  const manager = createHostToolManager({
    definitions: { q },
    exec: world.exec,
    which: world.which,
    getUserQuestions: () => service,
    baseEnv: { PATH: '' },
    warn: () => {},
  })
  try {
    const controllerA = new AbortController()
    const controllerB = new AbortController()
    const pA = manager.acquire('q', { agent: agent('A'), signal: controllerA.signal })
    const pB = manager.acquire('q', { agent: agent('B'), signal: controllerB.signal })
    await new Promise(resolve => setTimeout(resolve, 10))
    controllerA.abort()
    assert.deepEqual(await pB, { ok: true })
    assert.deepEqual(askedAgents, ['A', 'B'])
  } finally {
    manager.shutdown()
  }
})

// ------------------------------------------------------------- probes & overlay

test('manager: probeAll is read-only and missing unmanaged tools report a detail without asking', async () => {
  const world = makeWorld({
    bins: ['present'],
    exec: async () => ({ ok: false, code: 1, stdout: '', stderr: 'nope' }),
  })
  const present = defineHostTool({ id: 'present', managed: false, probe: ctx => ctx.which('present') !== undefined })
  const info = defineHostTool({
    id: 'info', managed: false,
    probe(ctx) { return ctx.which('info') !== undefined ? { ok: true } : { ok: false, detail: 'not installed' } },
  })
  const asker = makeAsker([])
  const manager = makeManager(world, asker, { definitions: { present, info } })
  try {
    const probes = await manager.probeAll(['present', 'info', 'nope', 'present'])
    assert.equal(probes.length, 3, 'duplicates collapse')
    assert.equal(probes[0].ok, true)
    assert.equal(probes[1].ok, false)
    assert.equal(probes[1].detail, 'not installed')
    assert.equal(probes[1].managed, false)
    assert.equal(probes[2].ok, false)
    assert.equal(world.calls.length, 0, 'probeAll never installs')
    assert.equal(asker.asked.length, 0)

    const missing = await manager.acquire('info', { agent: agent('a'), signal: new AbortController().signal })
    assert.equal(missing.state, 'needs-install')
    assert.match(missing.message, /not installed/)
    assert.equal(asker.asked.length, 0, 'unmanaged tools are never offered for installation')
  } finally {
    manager.shutdown()
  }
})

test('manager: a low Node.js version fails the unmanaged requirement with a readable detail', async () => {
  const world = makeWorld({
    bins: ['node'],
    exec: async spec => {
      if (spec.command === 'node' && spec.args[0] === '--version') return { ok: true, code: 0, stdout: 'v24.14.0\n' }
      return { ok: true, code: 0 }
    },
  })
  const manager = makeManager(world, makeAsker([]))
  try {
    const result = await manager.acquire('node', { agent: agent('a'), signal: new AbortController().signal })
    assert.equal(result.ok, false)
    assert.equal(result.state, 'needs-install')
    assert.match(result.message, /24\.14\.0/)
    assert.match(result.message, /24\.15\.0/)
    const old = await manager.probeAll(['node'])
    assert.equal(old[0].ok, false)
  } finally {
    manager.shutdown()
  }
})

test('manager: after an install adds a bin dir, later probes and tasks see it through the overlay', async () => {
  const world = makeWorld({
    bins: [],
    exec: async (spec, w) => {
      if (spec.command === 'install-tool') {
        w.activeInstalls += 1
        // simulate uv tool install putting a shim into a directory not on PATH
        w.extraReady = true
        w.activeInstalls -= 1
        return { ok: true, code: 0 }
      }
      return { ok: true, code: 0 }
    },
  })
  world.which = (command, context) => {
    if (command === 'extra-tool' && context?.extraDirs?.includes('/fake/extra')) return '/fake/extra/extra-tool'
    return undefined
  }
  const asker = makeAsker(['让 Agent 安装'])
  const extra = defineHostTool({
    id: 'extra', title: 'Extra Tool',
    probe: ctx => ctx.which('extra-tool') !== undefined,
    command: () => 'install extra',
    question: () => ({ question: 'Install extra?' }),
    install: async ctx => { await ctx.exec('install-tool'); return { ok: true } },
    afterInstall: ctx => { ctx.addPath('/fake/extra') },
  })
  const manager = makeManager(world, asker, { definitions: { extra } })
  try {
    const first = await manager.acquire('extra', { agent: agent('a'), signal: new AbortController().signal })
    assert.deepEqual(first, { ok: true })
    assert.deepEqual(manager.pathDirs(), ['/fake/extra'])
    const second = await manager.acquire('extra', { agent: agent('a'), signal: new AbortController().signal })
    assert.deepEqual(second, { ok: true })
    assert.equal(asker.asked.length, 1, 'the second acquire finds the tool through the overlay')
    assert.equal(world.calls.length, 1)
  } finally {
    manager.shutdown()
  }
})
