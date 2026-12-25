import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBootstrap as createBootstrapBase, createExec } from '../src/bootstrap/index.js'
import { GRAPHIFY_VERSION, REFRESH_MS, bootstrapDefinitions, hostToolDefinitions, ensureGitignoreEntry } from '../../../builtin/index.js'
import { loadCatalog } from '../src/catalog.js'

const createBootstrap = options => createBootstrapBase({
  definitions: bootstrapDefinitions,
  toolDefinitions: hostToolDefinitions,
  ...options,
})

const rootDir = fileURLToPath(new URL('../../..', import.meta.url))
const { providers } = loadCatalog(rootDir)
const providerOf = id => {
  const provider = providers.find(candidate => candidate.id === id)
  assert.ok(provider, `missing provider ${id}`)
  return provider
}
const codegraph = providerOf('codegraph')
const serena = providerOf('serena')
const sidegraph = providerOf('sidegraph')

const AGENT = { id: 'agent-1', session: { cwd: '/' } }

function makeRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'context-enhance-bootstrap-'))
  mkdirSync(join(dir, '.git'))
  return dir
}

/**
 * Fake machine: `bins` is the set of commands that resolve, `exec` records
 * every call and lets the scenario perform the file side effects a real
 * command would perform.
 */
function makeWorld({ installed = [], exec: custom } = {}) {
  const world = {
    bins: new Set([...installed, 'git']),
    calls: [],
    which: command => (world.bins.has(command) ? join('/fake/bin', command) : undefined),
    exec: async spec => {
      world.calls.push({ command: spec.command, args: [...spec.args], cwd: spec.cwd, env: spec.env })
      if (custom !== undefined) {
        const result = await custom(spec, world)
        if (result !== undefined) return result
      }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  }
  return world
}

/** Install side effects for the command sequences the definitions run. */
function toolchainEffects(spec, world) {
  if ((spec.command === 'powershell' || spec.command === 'sh') && /astral\.sh\/uv/.test(spec.args.join(' '))) {
    world.bins.add('uv'); world.bins.add('uvx')
    return { ok: true, code: 0 }
  }
  if (spec.command === 'uv' && spec.args[0] === 'tool' && spec.args[1] === 'install') {
    world.bins.add('graphify')
    return { ok: true, code: 0 }
  }
  if (spec.command === 'graphify') {
    mkdirSync(join(spec.cwd, 'graphify-out'), { recursive: true })
    writeFileSync(join(spec.cwd, 'graphify-out', 'graph.json'), '{"nodes":[],"edges":[]}')
    return { ok: true, code: 0 }
  }
  if (spec.command === 'uvx' && spec.args.includes('sidegraph-init')) {
    mkdirSync(join(spec.cwd, '.sidegraph'), { recursive: true })
    return { ok: true, code: 0 }
  }
  if (spec.command === 'uvx' && spec.args.includes('project')) {
    mkdirSync(join(spec.cwd, '.serena'), { recursive: true })
    writeFileSync(join(spec.cwd, '.serena', 'project.yml'), 'project_name: demo\n')
    return { ok: true, code: 0 }
  }
  if (spec.command === 'npm' && spec.args[0] === 'install') {
    world.bins.add('codegraph')
    return { ok: true, code: 0 }
  }
  if (spec.command === 'codegraph' && spec.args[0] === 'init') {
    mkdirSync(join(spec.cwd, '.codegraph'), { recursive: true })
    return { ok: true, code: 0 }
  }
  return undefined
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

function makeBootstrap(world, asker, extra = {}) {
  const bootstrap = createBootstrap({
    exec: world.exec,
    which: world.which,
    getUserQuestions: extra.getUserQuestions ?? (() => asker?.service),
    baseEnv: { PATH: '', PATHEXT: '.COM;.EXE;.BAT;.CMD' },
    warn: () => {},
    ...extra,
  })
  return bootstrap
}

function commandsOf(world) {
  return world.calls.map(call => [call.command, ...call.args].join(' '))
}

// ---------------------------------------------------------------- questions

test('askInstallChoice: labels map to actions, "always" remembers, free text cannot trigger a command, and a missing service falls back to manual', async () => {
  const { askInstallChoice, buildInstallQuestion } = await import('../src/bootstrap/questions.js')
  const item = buildInstallQuestion({
    header: 'Demo', question: 'Install?', detail: 'Demo detail.', command: 'demo install --now',
  })
  assert.match(item.detail, /```\ndemo install --now\n```/)
  assert.deepEqual(item.options.map(option => option.label), ['让 Agent 安装', '我自己安装', '总是让 Agent 自动安装', '跳过'])

  const reply = selected => ({ ask: async request => ({ answers: [{ id: request.questions[0].id, selected }] }) })
  assert.deepEqual(await askInstallChoice({ userQuestions: reply([item.options[0].label]), agent: AGENT, ...item }), { action: 'agent' })
  assert.deepEqual(await askInstallChoice({ userQuestions: reply([item.options[1].label]), agent: AGENT, ...item }), { action: 'manual' })
  assert.deepEqual(await askInstallChoice({ userQuestions: reply([item.options[2].label]), agent: AGENT, ...item }), { action: 'agent', remember: true })
  assert.deepEqual(await askInstallChoice({ userQuestions: reply([]), agent: AGENT, ...item }), { action: 'skip' })
  assert.deepEqual(await askInstallChoice({ userQuestions: reply([item.options[0].label]), agent: AGENT, ...item, id: 'q2' }), { action: 'agent' })

  const customReply = { ask: async request => ({ answers: [{ id: request.questions[0].id, selected: [], custom: 'sudo rm -rf /' }] }) }
  const custom = await askInstallChoice({ userQuestions: customReply, agent: AGENT, ...item })
  assert.equal(custom.action, 'manual')
  assert.equal(custom.custom, 'sudo rm -rf /')

  assert.deepEqual(await askInstallChoice({ userQuestions: undefined, agent: AGENT, ...item }), { action: 'manual', unavailable: true })
  assert.deepEqual(await askInstallChoice({ userQuestions: reply([item.options[0].label]), agent: undefined, ...item }), { action: 'manual', unavailable: true })
  const failing = { ask: async () => { const error = new Error('no answerer'); error.code = 'NO_PROVIDER'; throw error } }
  const failed = await askInstallChoice({ userQuestions: failing, agent: AGENT, ...item })
  assert.equal(failed.action, 'manual')
  assert.equal(failed.unavailable, true)
})

// ---------------------------------------------------------------- sidegraph

test('sidegraph: missing graphify asks with the install command; the Agent installs it, builds the graph, writes .gitignore and the store', async () => {
  const root = makeRoot()
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n')
  const world = makeWorld({ installed: ['uv', 'uvx'], exec: toolchainEffects })
  const asker = makeAsker(['让 Agent 安装'])
  const bootstrap = makeBootstrap(world, asker)
  try {
    const gate = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(gate.gated, true)
    assert.equal(await gate.settled, 'ready')
    assert.equal(asker.asked.length, 1)
    const question = asker.asked[0].questions[0]
    assert.match(question.detail, /uv tool install "graphifyy==0\.9\.90"/)
    assert.match(question.detail, /Graphify/)
    assert.ok(question.options.some(option => option.label === '我自己安装'))

    const commands = commandsOf(world)
    assert.equal(commands[0], `uv tool install graphifyy==${GRAPHIFY_VERSION}`)
    const updateIndex = commands.indexOf('graphify update .')
    const initIndex = commands.findIndex(command => command.includes('sidegraph-init'))
    assert.ok(updateIndex > 0, `graphify update runs after the install: ${commands.join(' | ')}`)
    assert.equal(world.calls[updateIndex].env.GRAPHIFY_NO_AUTO_REFRESH, '1')
    assert.ok(initIndex > updateIndex)
    const init = world.calls[initIndex]
    assert.equal(init.command, 'uvx')
    assert.ok(init.args.includes('--no-hooks'))
    assert.ok(init.args.includes('--no-settings'))
    assert.ok(init.args.includes('sidegraph-init'))

    assert.equal(existsSync(join(root, '.sidegraph')), true)
    assert.equal(existsSync(join(root, 'graphify-out', 'graph.json')), true)
    const ignore = readFileSync(join(root, '.gitignore'), 'utf8')
    assert.equal(ignore.match(/^graphify-out\/$/gm)?.length, 1, 'gitignore entry appended exactly once')
    assert.match(ignore, /node_modules\//)
    assert.equal(bootstrap.view('sidegraph').state, 'ready')

    // Second activation inside the debounce window reuses the ready record.
    const callCount = world.calls.length
    const again = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(await again.settled, 'ready')
    assert.equal(world.calls.length, callCount)
  } finally {
    bootstrap.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('sidegraph: choosing self-install runs nothing and exposes the command; once the tool appears, retry completes without asking again', async () => {
  const root = makeRoot()
  const world = makeWorld({ installed: ['uv', 'uvx'], exec: toolchainEffects })
  const asker = makeAsker(['我自己安装'])
  const bootstrap = makeBootstrap(world, asker)
  try {
    let gate = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(await gate.settled, 'needs-install')
    assert.equal(world.calls.length, 0, 'no command runs when the person installs it themselves')
    const view = bootstrap.view('sidegraph')
    assert.equal(view.state, 'needs-install')
    assert.equal(view.command, `uv tool install "graphifyy==${GRAPHIFY_VERSION}"`)
    assert.match(view.message, /重新检查/)

    // Still missing: a new activation does not re-ask or re-run.
    gate = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(await gate.settled, 'needs-install')
    assert.equal(asker.asked.length, 1)

    // The person installed graphify by hand, then clicked "re-check".
    world.bins.add('graphify')
    bootstrap.retryProvider('sidegraph', AGENT)
    gate = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(await gate.settled, 'ready')
    assert.equal(asker.asked.length, 1)
    assert.equal(existsSync(join(root, '.sidegraph')), true)
  } finally {
    bootstrap.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('sidegraph: skipping stays skipped, runs no command, and later activations do not ask again', async () => {
  const root = makeRoot()
  const world = makeWorld({ installed: ['uv', 'uvx'], exec: toolchainEffects })
  const asker = makeAsker([[]])
  const bootstrap = makeBootstrap(world, asker)
  try {
    let gate = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(await gate.settled, 'skipped')
    assert.equal(world.calls.length, 0)
    assert.equal(bootstrap.view('sidegraph').state, 'skipped')
    gate = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(await gate.settled, 'skipped')
    assert.equal(asker.asked.length, 1)
    assert.equal(existsSync(join(root, '.sidegraph')), false)
  } finally {
    bootstrap.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('sidegraph: "always let the Agent install" remembers consent and does not ask again for another project', async () => {
  const rootA = makeRoot()
  const rootB = makeRoot()
  const world = makeWorld({ installed: ['uv', 'uvx'], exec: toolchainEffects })
  const consents = new Set()
  const remembered = []
  let asker = makeAsker(['总是让 Agent 自动安装'])
  const bootstrap = makeBootstrap(world, asker, {
    getUserQuestions: () => asker.service,
    consentOf: key => consents.has(key),
    rememberConsent: async key => { remembered.push(key); consents.add(key) },
  })
  try {
    let gate = bootstrap.ensure(sidegraph, rootA, AGENT)
    assert.equal(await gate.settled, 'ready')
    assert.deepEqual(remembered, ['graphify'])
    assert.equal(asker.asked.length, 1)

    // graphify is "missing" again for the second project.
    world.bins.delete('graphify')
    asker = makeAsker([])
    gate = bootstrap.ensure(sidegraph, rootB, AGENT)
    assert.equal(await gate.settled, 'ready')
    assert.equal(asker.asked.length, 0, 'remembered consent skips the question')
    assert.equal(consents.has('graphify'), true)
    assert.ok(world.calls.some(call => call.command === 'uv' && call.args[0] === 'tool' && call.args[1] === 'install'))
    assert.equal(existsSync(join(rootB, '.sidegraph')), true)
  } finally {
    bootstrap.shutdown()
    rmSync(rootA, { recursive: true, force: true })
    rmSync(rootB, { recursive: true, force: true })
  }
})

test('sidegraph: when uv is missing as well, the uv question comes first (graphify requires uv), the Agent installs uv then graphify', async () => {
  const root = makeRoot()
  const world = makeWorld({ installed: [], exec: toolchainEffects })
  const asker = makeAsker(['让 Agent 安装', '让 Agent 安装'])
  const bootstrap = makeBootstrap(world, asker)
  try {
    const gate = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(await gate.settled, 'ready')
    assert.equal(asker.asked.length, 2)
    assert.match(asker.asked[0].questions[0].question, /uv 工具运行器/)
    assert.match(asker.asked[0].questions[0].detail, /astral\.sh\/uv\/install/)
    assert.match(asker.asked[1].questions[0].question, /Graphify 引擎/)
    const commands = commandsOf(world)
    assert.match(commands[0], /astral\.sh\/uv\/install/)
    const uvInstallIndex = commands.indexOf(`uv tool install graphifyy==${GRAPHIFY_VERSION}`)
    const updateIndex = commands.indexOf('graphify update .')
    const initIndex = commands.findIndex(command => command.includes('sidegraph-init'))
    assert.ok(uvInstallIndex > 0)
    assert.ok(updateIndex > uvInstallIndex)
    assert.ok(initIndex > updateIndex)
  } finally {
    bootstrap.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('host tools: Serena and Sidegraph initialised together share one uv question and one uv install', async () => {
  const root = makeRoot()
  const world = makeWorld({ installed: [], exec: toolchainEffects })
  const asker = makeAsker(['让 Agent 安装', '让 Agent 安装'])
  const bootstrap = makeBootstrap(world, asker)
  try {
    const a = bootstrap.ensure(serena, root, AGENT)
    const b = bootstrap.ensure(sidegraph, root, AGENT)
    const [ra, rb] = await Promise.all([a.settled, b.settled])
    assert.equal(ra, 'ready')
    assert.equal(rb, 'ready')
    assert.equal(asker.asked.length, 2, 'one uv question shared by both, then one graphify question')
    assert.match(asker.asked[0].questions[0].question, /uv 工具运行器/)
    assert.match(asker.asked[1].questions[0].question, /Graphify 引擎/)
    const commands = commandsOf(world)
    assert.equal(commands.filter(command => /astral\.sh\/uv/.test(command)).length, 1, 'uv is installed once')
    assert.equal(commands.filter(command => command === `uv tool install graphifyy==${GRAPHIFY_VERSION}`).length, 1)
    assert.ok(existsSync(join(root, '.serena', 'project.yml')))
    assert.ok(existsSync(join(root, '.sidegraph')))
    assert.ok(existsSync(join(root, 'graphify-out', 'graph.json')))
  } finally {
    bootstrap.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('sidegraph: without a question service the card still gets the install command (needs-install), nothing is executed', async () => {
  const root = makeRoot()
  const world = makeWorld({ installed: ['uv', 'uvx'], exec: toolchainEffects })
  const bootstrap = createBootstrap({
    exec: world.exec, which: world.which, getUserQuestions: () => undefined, warn: () => {},
  })
  try {
    const gate = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(await gate.settled, 'needs-install')
    assert.equal(world.calls.length, 0)
    const view = bootstrap.view('sidegraph')
    assert.equal(view.command, `uv tool install "graphifyy==${GRAPHIFY_VERSION}"`)
    assert.equal(view.state, 'needs-install')
  } finally {
    bootstrap.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('sidegraph: a tool installed by the Agent stays discoverable after a refresh (uv tool bin dir is remembered across tasks)', async () => {
  const root = makeRoot()
  let clock = 1_000
  const world = makeWorld({
    installed: ['uv', 'uvx'],
    exec: spec => {
      if (spec.command === 'uv' && spec.args[0] === 'tool' && spec.args[1] === 'dir') return { ok: true, code: 0, stdout: '/fake/uvbin\n' }
      if (spec.command === 'graphify') {
        mkdirSync(join(spec.cwd, 'graphify-out'), { recursive: true })
        writeFileSync(join(spec.cwd, 'graphify-out', 'graph.json'), '{}')
        return { ok: true, code: 0 }
      }
      if (spec.command === 'uvx' && spec.args.includes('sidegraph-init')) {
        mkdirSync(join(spec.cwd, '.sidegraph'), { recursive: true })
        return { ok: true, code: 0 }
      }
      return undefined
    },
  })
  const asker = makeAsker(['让 Agent 安装'])
  const bootstrap = createBootstrap({
    exec: world.exec,
    // graphify is only resolvable through the directory uv reported — not via PATH.
    which: (command, context) => {
      if (command === 'graphify') {
        const dirs = [...(context.extraDirs ?? []), ...String(context.path ?? '').split(delimiter)]
        return dirs.some(dir => String(dir).replace(/\\/g, '/').replace(/\/+$/, '') === '/fake/uvbin') ? '/fake/uvbin/graphify' : undefined
      }
      return world.bins.has(command) ? join('/fake/bin', command) : undefined
    },
    getUserQuestions: () => asker.service,
    now: () => clock,
    baseEnv: { PATH: '/fake/bin', PATHEXT: '.COM;.EXE;.BAT;.CMD' },
    warn: () => {},
  })
  try {
    let gate = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(await gate.settled, 'ready')
    assert.equal(asker.asked.length, 1)
    assert.ok(world.calls.some(call => call.command === 'uv' && call.args.join(' ') === 'tool dir --bin'))

    clock += REFRESH_MS + 1
    gate = bootstrap.ensure(sidegraph, root, AGENT)
    assert.equal(await gate.settled, 'ready')
    assert.equal(asker.asked.length, 1, 'refresh finds graphify again without asking')
  } finally {
    bootstrap.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------- codegraph

test('codegraph: init for a new project, sync for an indexed project, and a missing CLI asks before npm installs it', async () => {
  const world = makeWorld({ installed: ['codegraph'], exec: toolchainEffects })
  const asker = makeAsker([])
  const bootstrap = makeBootstrap(world, asker)
  const roots = []
  try {
    // New project -> init -y.
    const fresh = makeRoot(); roots.push(fresh)
    let gate = bootstrap.ensure(codegraph, fresh, AGENT)
    assert.equal(await gate.settled, 'ready')
    assert.equal(world.calls[0].command, 'codegraph')
    assert.equal(world.calls[0].args[0], 'init')
    assert.equal(world.calls[0].args[1], '-y')
    assert.equal(world.calls[0].args[2], fresh)
    assert.equal(existsSync(join(fresh, '.codegraph')), true)

    // Existing index -> sync.
    const indexed = makeRoot(); roots.push(indexed)
    mkdirSync(join(indexed, '.codegraph'))
    gate = bootstrap.ensure(codegraph, indexed, AGENT)
    assert.equal(await gate.settled, 'ready')
    const syncCall = world.calls.find(call => call.args[0] === 'sync')
    assert.deepEqual(syncCall.args, ['sync', indexed])

    // Missing CLI -> question with the npm command, then install, then init.
    const missing = makeRoot(); roots.push(missing)
    world.bins.delete('codegraph')
    asker.asked.length = 0
    asker.service.ask = async request => {
      asker.asked.push(request)
      return { answers: [{ id: request.questions[0].id, selected: ['让 Agent 安装'] }] }
    }
    gate = bootstrap.ensure(codegraph, missing, AGENT)
    assert.equal(await gate.settled, 'ready')
    assert.equal(asker.asked.length, 1)
    assert.match(asker.asked[0].questions[0].detail, /npm install -g @colbymchenry\/codegraph@1\.6\.7/)
    const npmCall = world.calls.find(call => call.command === 'npm')
    assert.deepEqual(npmCall.args, ['install', '-g', '@colbymchenry/codegraph@1.6.7'])
    assert.ok(world.calls.some(call => call.command === 'codegraph' && call.args[0] === 'init' && call.args[2] === missing))

    // Self-install -> needs-install with the command, nothing executed.
    const manualRoot = makeRoot(); roots.push(manualRoot)
    world.bins.delete('codegraph')
    const askedBefore = asker.asked.length
    asker.service.ask = async request => {
      asker.asked.push(request)
      return { answers: [{ id: request.questions[0].id, selected: ['我自己安装'] }] }
    }
    const callsBefore = world.calls.length
    gate = bootstrap.ensure(codegraph, manualRoot, AGENT)
    assert.equal(await gate.settled, 'needs-install')
    assert.equal(world.calls.length, callsBefore)
    assert.equal(asker.asked.length, askedBefore + 1)
    assert.equal(bootstrap.view('codegraph').command, 'npm install -g @colbymchenry/codegraph@1.6.7')
  } finally {
    bootstrap.shutdown()
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  }
})

test('codegraph: a failed init reports the error, is not retried automatically, and retries on request', async () => {
  const root = makeRoot()
  let attempts = 0
  const world = makeWorld({
    installed: ['codegraph'],
    exec: spec => {
      if (spec.command === 'codegraph' && spec.args[0] === 'init') {
        attempts += 1
        if (attempts === 1) return { ok: false, code: 1, stderr: 'fatal: boom' }
        mkdirSync(join(spec.cwd, '.codegraph'), { recursive: true })
      }
      return undefined
    },
  })
  const bootstrap = makeBootstrap(world, undefined)
  try {
    let gate = bootstrap.ensure(codegraph, root, AGENT)
    assert.equal(await gate.settled, 'failed')
    let view = bootstrap.view('codegraph')
    assert.equal(view.state, 'failed')
    assert.match(view.message, /退出码 1/)
    assert.match(view.message, /boom/)
    assert.equal(attempts, 1)

    gate = bootstrap.ensure(codegraph, root, AGENT)
    assert.equal(await gate.settled, 'failed')
    assert.equal(attempts, 1, 'failed initialization is not repeated automatically')

    bootstrap.retryProvider('codegraph', AGENT)
    gate = bootstrap.ensure(codegraph, root, AGENT)
    assert.equal(await gate.settled, 'ready')
    assert.equal(attempts, 2)
    assert.equal(bootstrap.view('codegraph').state, 'ready')
  } finally {
    bootstrap.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

// ------------------------------------------------------------------- serena

test('serena: project index creates .serena/project.yml and is not gated; a missing uv asks before anything runs', async () => {
  const world = makeWorld({ installed: ['uv', 'uvx'], exec: toolchainEffects })
  const asker = makeAsker([])
  const bootstrap = makeBootstrap(world, asker)
  const roots = []
  try {
    const root = makeRoot(); roots.push(root)
    const gate = bootstrap.ensure(serena, root, AGENT)
    assert.equal(gate.gated, false, 'Serena MCP may start while its index warms up')
    assert.equal(await gate.settled, 'ready')
    const index = world.calls.find(call => call.command === 'uvx')
    assert.ok(index.args.includes('serena'))
    assert.ok(index.args.includes('project'))
    assert.ok(index.args.includes('index'))
    assert.equal(index.args.at(-1), '.')
    assert.equal(existsSync(join(root, '.serena', 'project.yml')), true)

    // uv missing -> question with the official installer, then nothing runs.
    const manualRoot = makeRoot(); roots.push(manualRoot)
    world.bins.delete('uv'); world.bins.delete('uvx')
    asker.service.ask = async request => {
      asker.asked.push(request)
      return { answers: [{ id: request.questions[0].id, selected: ['我自己安装'] }] }
    }
    const callsBefore = world.calls.length
    const manual = bootstrap.ensure(serena, manualRoot, AGENT)
    assert.equal(await manual.settled, 'needs-install')
    assert.equal(world.calls.length, callsBefore)
    assert.equal(asker.asked.length, 1)
    assert.match(asker.asked[0].questions[0].detail, /astral\.sh\/uv\/install/)
    assert.match(bootstrap.view('serena').command, /astral\.sh\/uv\/install/)
    assert.equal(bootstrap.view('serena').state, 'needs-install')
  } finally {
    bootstrap.shutdown()
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  }
})

test('serena: an index that fails after the config exists degrades to ready; without any config it is failed', async () => {
  const world = makeWorld({
    installed: ['uv', 'uvx'],
    exec: spec => {
      if (spec.command === 'uvx') {
        if (spec.cwd === degradeRoot) {
          mkdirSync(join(spec.cwd, '.serena'), { recursive: true })
          writeFileSync(join(spec.cwd, '.serena', 'project.yml'), 'project_name: x\n')
        }
        return { ok: false, code: 1, stderr: 'index timed out' }
      }
      return undefined
    },
  })
  let degradeRoot
  const bootstrap = makeBootstrap(world, undefined)
  const roots = []
  try {
    degradeRoot = makeRoot(); roots.push(degradeRoot)
    let gate = bootstrap.ensure(serena, degradeRoot, AGENT)
    assert.equal(await gate.settled, 'ready')
    let view = bootstrap.view('serena')
    assert.equal(view.state, 'ready')
    assert.match(view.message, /索引未完成/)

    const bare = makeRoot(); roots.push(bare)
    gate = bootstrap.ensure(serena, bare, AGENT)
    assert.equal(await gate.settled, 'failed')
    view = bootstrap.view('serena')
    assert.match(view.message, /Serena 项目索引失败/)
  } finally {
    bootstrap.shutdown()
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  }
})

// ------------------------------------------------------------------- runner

test('runner: single-flight per provider+root, refresh after the debounce window, cancel on disable, shutdown', async () => {
  let runs = 0
  let clock = 1_000
  let release = () => {}
  const definition = {
    id: 'demo',
    gated: true,
    refreshMs: 60_000,
    async run(ctx) {
      runs += 1
      ctx.step('working')
      await new Promise(resolve => {
        release = resolve
        if (ctx.signal.aborted) return resolve()
        ctx.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      return { state: 'ready' }
    },
  }
  const bootstrap = createBootstrap({
    definitions: { demo: definition },
    now: () => clock,
    exec: async () => ({ ok: true }),
    which: () => undefined,
  })
  const provider = { id: 'demo-provider', bootstrap: 'demo' }
  const root = '/demo/project'
  try {
    const a = bootstrap.ensure(provider, root, AGENT)
    const b = bootstrap.ensure(provider, root, AGENT)
    assert.equal(a.settled, b.settled, 'both activations await the same task')
    assert.equal(runs, 1)
    assert.equal(a.gated, true)
    assert.equal(bootstrap.view('demo-provider').state, 'running')
    release()
    assert.equal(await a.settled, 'ready')
    assert.equal(bootstrap.view('demo-provider').state, 'ready')

    // Inside the refresh window: same task, no re-run.
    clock += 30_000
    const c = bootstrap.ensure(provider, root, AGENT)
    assert.equal(await c.settled, 'ready')
    assert.equal(runs, 1)

    // Past the window: background refresh.
    clock += 31_000
    const d = bootstrap.ensure(provider, root, AGENT)
    assert.equal(runs, 2)
    assert.notEqual(d.settled, a.settled)
    release()
    assert.equal(await d.settled, 'ready')

    // Cancel while running: the task settles 'cancelled' and disappears from view.
    clock += 61_000
    const e = bootstrap.ensure(provider, root, AGENT)
    assert.equal(runs, 3)
    bootstrap.cancel('demo-provider')
    assert.equal(await e.settled, 'cancelled')
    assert.equal(bootstrap.view('demo-provider'), null)
    assert.deepEqual(bootstrap.roots('demo-provider'), [])

    // After shutdown no new task starts.
    bootstrap.shutdown()
    assert.equal(bootstrap.ensure(provider, root, AGENT), undefined)
    assert.equal(runs, 3)
  } finally {
    bootstrap.shutdown()
  }
})

test('runner: a refresh failure after ready keeps the previous MCP usable (state failed, retry refreshes)', async () => {
  let runs = 0
  let clock = 0
  const definition = {
    id: 'flaky',
    gated: true,
    refreshMs: 100,
    async run() {
      runs += 1
      return runs === 1 ? { state: 'ready' } : { state: 'failed', message: 'refresh broke' }
    },
  }
  const bootstrap = createBootstrap({ definitions: { flaky: definition }, now: () => clock, exec: async () => ({ ok: true }) })
  const provider = { id: 'flaky-provider', bootstrap: 'flaky' }
  try {
    let gate = bootstrap.ensure(provider, '/flaky', AGENT)
    assert.equal(await gate.settled, 'ready')
    clock = 100
    gate = bootstrap.ensure(provider, '/flaky', AGENT)
    assert.equal(await gate.settled, 'failed')
    assert.equal(bootstrap.view('flaky-provider').state, 'failed')
    bootstrap.retryProvider('flaky-provider', AGENT)
    gate = bootstrap.ensure(provider, '/flaky', AGENT)
    assert.equal(await gate.settled, 'failed')
    assert.equal(runs, 3)
  } finally {
    bootstrap.shutdown()
  }
})

test('runner: refreshMs defaults to REFRESH_MS and custom definitions inherit it', async () => {
  let runs = 0
  let clock = 0
  const definition = { id: 'slow', gated: false, async run() { runs += 1; return { state: 'ready' } } }
  const bootstrap = createBootstrap({ definitions: { slow: definition }, now: () => clock, exec: async () => ({ ok: true }) })
  try {
    await bootstrap.ensure({ id: 'slow-provider', bootstrap: 'slow' }, '/slow', AGENT).settled
    clock = REFRESH_MS - 1
    await bootstrap.ensure({ id: 'slow-provider', bootstrap: 'slow' }, '/slow', AGENT).settled
    assert.equal(runs, 1)
    clock = REFRESH_MS
    await bootstrap.ensure({ id: 'slow-provider', bootstrap: 'slow' }, '/slow', AGENT).settled
    assert.equal(runs, 2)
  } finally {
    bootstrap.shutdown()
  }
})

// ------------------------------------------------------------- files & shell

test('ensureGitignoreEntry appends once, preserves content without a trailing newline, and treats comments as absent', () => {
  const root = makeRoot()
  try {
    const file = join(root, '.gitignore')
    assert.equal(ensureGitignoreEntry(root, 'graphify-out/'), true)
    assert.equal(readFileSync(file, 'utf8'), 'graphify-out/\n')
    assert.equal(ensureGitignoreEntry(root, 'graphify-out/'), false)

    writeFileSync(file, 'node_modules/')
    assert.equal(ensureGitignoreEntry(root, 'graphify-out/'), true)
    assert.equal(readFileSync(file, 'utf8'), 'node_modules/\ngraphify-out/\n')
    assert.equal(ensureGitignoreEntry(root, 'graphify-out'), false)

    writeFileSync(file, '# graphify-out/\nnode_modules/\n')
    assert.equal(ensureGitignoreEntry(root, 'graphify-out/'), true)
    assert.match(readFileSync(file, 'utf8'), /^graphify-out\/$/m)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('createExec runs a real process, reports exit codes, enforces timeouts and aborts', async () => {
  const { exec } = createExec({ defaultTimeoutMs: 10_000 })
  const ok = await exec({ command: process.execPath, args: ['-e', 'process.stdout.write("hello")'], timeoutMs: 10_000 })
  assert.equal(ok.ok, true)
  assert.equal(ok.stdout, 'hello')

  const bad = await exec({ command: process.execPath, args: ['-e', 'process.stderr.write("nope"); process.exit(3)'], timeoutMs: 10_000 })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 3)
  assert.match(bad.stderr, /nope/)

  const missing = await exec({ command: 'definitely-not-a-real-command-xyz', timeoutMs: 1000 })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /command not found/)

  const slow = await exec({ command: process.execPath, args: ['-e', 'setTimeout(() => {}, 20000)'], timeoutMs: 150 })
  assert.equal(slow.timedOut, true)
  assert.equal(slow.ok, false)

  const controller = new AbortController()
  const pending = exec({ command: process.execPath, args: ['-e', 'setTimeout(() => {}, 20000)'], timeoutMs: 10_000, signal: controller.signal })
  setTimeout(() => controller.abort(), 100)
  const aborted = await pending
  assert.equal(aborted.aborted, true)
  assert.equal(aborted.ok, false)
})
