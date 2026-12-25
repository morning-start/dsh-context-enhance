import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalog } from '../src/catalog.js'
import { createHub, ROW_ID } from '../src/hub.js'
import { defaultScopeDefinitions } from '../src/scopes/index.js'
import { createBootstrap as createBootstrapBase } from '../src/bootstrap/index.js'
import { bootstrapDefinitions, hostToolDefinitions, toolLifecycleOf, toolPipelines } from '../../../builtin/index.js'

const createBootstrap = options => createBootstrapBase({
  definitions: bootstrapDefinitions,
  toolDefinitions: hostToolDefinitions,
  ...options,
})

const root = fileURLToPath(new URL('../../..', import.meta.url))
const { providers } = loadCatalog(root)

/**
 * Minimal in-memory DSH stand-in: mcpManager, global skills, a working-directory
 * lookup, live agents with their own scoped skills/tools registries, and
 * settings.update() that writes config state and emits loader/volatile-update.
 */
function createEnv({
  serverList = [],
  externalTools = [],
  settingsAvailable = true,
  initialEnabled = {},
  idleTtlMs = 40,
  providers: providerList = providers,
  scopeDefinitions,
  runHook,
  pipelines = toolPipelines,
  configValues = {},
  bootstrap,
  mountCollisions = [],
  autoRetryDelaysMs,
} = {}) {
  const configState = { enabled: { ...initialEnabled }, ...configValues }
  const servers = new Map(serverList.map(server => [
    server.name,
    { name: server.name, configured: server.configured ?? true, status: server.status ?? { state: 'connected', toolCount: 1 } },
  ]))
  const registered = new Map()
  const collidingNames = new Set(mountCollisions)
  const globalSkills = new Map()
  const toolNames = new Set(externalTools)
  const listeners = new Map()
  const cleanups = []
  const liveAgents = []
  const writes = []
  const warnings = []
  const indexed = []
  const internalCalls = []
  let restarts = 0
  let registers = 0

  const env = {
    configState, servers, registered, globalSkills, toolNames, liveAgents, writes, warnings,
    indexed, internalCalls,
    mountCollisions: collidingNames,
    hub: null, settings: null,
    get restarts() { return restarts },
    get restarted() { return env._restarted },
    get registers() { return registers },
  }

  const toolsRegistry = {
    getAll: () => [...toolNames].map(name => ({ name })),
    async execute(input) {
      const call = input.calls[0]
      internalCalls.push({ name: call.name, arguments: JSON.parse(call.arguments), agent: input.agent })
      if (call.name.endsWith('__ctx_index')) {
        indexed.push(JSON.parse(call.arguments))
        return {
          results: [{
            callId: call.id,
            result: {
              isError: false,
              value: {},
              content: [{ type: 'text', text: 'ctx_index: stored 1 chunks' }],
            },
          }],
          additionalContexts: [],
          concluded: false,
        }
      }
      return {
        results: [{
          callId: call.id,
          result: { isError: false, value: {}, content: [{ type: 'text', text: 'ok' }] },
        }],
        additionalContexts: [],
        concluded: false,
      }
    },
  }
  const agentsService = { list: () => [...liveAgents] }
  const workingDirectory = { get: session => session.cwd }

  const ctx = {
    logger: { warn: (...args) => warnings.push(args.map(String).join(' ')) },
    mcpManager: {
      list: () => [...servers.values()].map(server => ({ name: server.name, configured: server.configured, status: server.status })),
      register(name, entry) {
        if (servers.has(name)) throw new Error(`MCP server name "${name}" is taken`)
        registers += 1
        const record = {
          name,
          configured: false,
          entry,
          status: collidingNames.has(name)
            ? { state: 'failed', reason: 'load', lastError: `Error: mcp-client: serverName "${name}" is already in use by another mcp-client instance — pick a unique serverName in cordis.yml` }
            : { state: 'connecting', attempt: 0 },
        }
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
      async restart(name) { restarts += 1; env._restarted = name },
    },
    skills: {
      register(definition) {
        if (globalSkills.has(definition.name)) throw new Error(`duplicate global skill ${definition.name}`)
        globalSkills.set(definition.name, definition)
        let disposed = false
        return () => { if (disposed) return; disposed = true; if (globalSkills.get(definition.name) === definition) globalSkills.delete(definition.name) }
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
      if (service === 'tools') return toolsRegistry
      if (service === 'agents') return agentsService
      if (service === 'workingDirectory') return workingDirectory
      return undefined
    },
  }

  if (settingsAvailable) {
    env.settings = {
      async update(ns, patch) {
        assert.equal(ns, ROW_ID)
        for (const [id, value] of Object.entries(patch.enabled ?? {})) {
          configState.enabled[id] = value
          writes.push(['enabled', id, value])
        }
        for (const [key, value] of Object.entries(patch)) {
          if (key === 'enabled') continue
          configState[key] = value
          writes.push(['config', key, value])
        }
        for (const listener of listeners.get('loader/volatile-update') ?? []) listener()
      },
    }
  }

  const config = { enabled: { get: () => configState.enabled } }
  for (const key of ['readDenyBytes', 'replaceTriggerBytes', 'idleTtlMinutes']) {
    Object.defineProperty(config, key, { enumerable: true, get: () => configState[key] })
  }
  env.hub = createHub({
    ctx, config, providers: providerList.map(provider => provider.lifecycle === undefined ? { ...provider, lifecycle: toolLifecycleOf(provider) } : provider), version: '0.1.0', idleTtlMs, scopeDefinitions, runHook, pipelines,
    ...(bootstrap === undefined ? {} : { bootstrap }),
    ...(autoRetryDelaysMs === undefined ? {} : { autoRetryDelaysMs }),
    createScope: (_context, agent) => ({
      ctx: { skills: agent.ctx.skills, tools: agent.ctx.tools },
      dispose: async () => {},
    }),
  })
  env.dispose = async () => { for (const cleanup of cleanups.reverse()) await cleanup() }

  env.emit = (event, payload) => {
    for (const listener of listeners.get(event) ?? []) listener(payload)
  }
  env.connect = (name, suffixes = ['tool']) => {
    const record = servers.get(name)
    if (record === undefined) throw new Error(`no server ${name}`)
    record.status = { state: 'connected', toolCount: suffixes.length }
    for (const suffix of suffixes) toolNames.add(`mcp__${name}__${suffix}`)
    return record
  }
  env.addAgent = (id, cwd, { emit = true } = {}) => {
    const skills = new Map()
    const restrictions = []
    const agent = { id, session: { cwd } }
    agent.ctx = {
      skills: {
        register(definition) {
          if (skills.has(definition.name)) throw new Error(`duplicate agent skill ${definition.name}`)
          skills.set(definition.name, definition)
          let disposed = false
          return () => { if (disposed) return; disposed = true; if (skills.get(definition.name) === definition) skills.delete(definition.name) }
        },
      },
      tools: {
        restrict(filter) {
          const record = { filter, active: true }
          restrictions.push(record)
          return () => { record.active = false }
        },
      },
    }
    agent.artifacts = { skills, restrictions }
    liveAgents.push(agent)
    if (emit) env.emit('agent/created', { agent })
    return agent
  }
  env.disposeAgent = id => {
    const index = liveAgents.findIndex(agent => agent.id === id)
    if (index < 0) return
    const [agent] = liveAgents.splice(index, 1)
    env.emit('agent/disposed', { agent })
  }
  env.claim = (agent, message) => { env.emit('agent/inbox/claimed', { agent, turn: 1, ...(message === undefined ? {} : { message }) }) }
  env.preStep = async (agent, baseline = { kind: 'enter', messages: [] }) => {
    const list = listeners.get('agent/pre-step') ?? []
    const dispatch = async index => (index >= list.length ? baseline : list[index]({ agent }, () => dispatch(index + 1)))
    return dispatch(0)
  }
  env.emitArgs = (event, ...args) => {
    for (const listener of listeners.get(event) ?? []) listener(...args)
  }
  const waterfall = async (event, makeArgs, baseline) => {
    const list = listeners.get(event) ?? []
    const dispatch = async index => {
      if (index >= list.length) return baseline
      return list[index](...makeArgs, () => dispatch(index + 1))
    }
    return dispatch(0)
  }
  env.preTool = (exec, baseline = { kind: 'allow' }) => waterfall('tools/pre-execute', [exec], baseline)
  env.postTool = (exec, result, baseline = { kind: 'accept', content: result.content }) => waterfall('tools/post-execute', [exec, result], baseline)
  env.visibleTools = agent => {
    const denied = new Set()
    for (const record of agent.artifacts.restrictions) {
      if (!record.active) continue
      for (const name of record.filter.deny ?? []) denied.add(name)
    }
    return [...toolNames].filter(name => !denied.has(name)).sort()
  }
  env.wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  env.waitUntil = async (predicate, timeoutMs = 1500) => {
    const start = Date.now()
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for a condition')
      await env.wait(5)
    }
  }
  return env
}

/** A throwaway project root with a `.git` directory so project-root detection works. */
function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'context-enhance-project-'))
  mkdirSync(join(dir, '.git'))
  return dir
}

function samePath(a, b) {
  return String(a).replace(/\\/g, '/').toLowerCase() === String(b).replace(/\\/g, '/').toLowerCase()
}

// ------------------------------------------------------------------ global

test('enabling global codegraph is lazy: skills register, no MCP starts until a session takes a turn', async () => {
  const env = createEnv()
  env.hub.start()
  await env.hub.reconcile()

  let state = await env.hub.setEnabled('codegraph', true)
  let view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.scope, 'global')
  assert.equal(view.enabled, true)
  assert.equal(view.phase, 'waiting')
  assert.equal(view.mcpSource, null)
  assert.deepEqual(view.presentation.badge, { en: 'Global', zh: '全局' })
  assert.equal(view.presentation.waiting.zh, '已开启 · 会话使用时启动')
  assert.equal(view.presentation.showSkillsLoaded, true)
  assert.equal(env.registered.size, 0, 'the switch alone must not spawn an MCP process')
  assert.equal(env.globalSkills.size, 1)
  const skill = env.globalSkills.get('codegraph-explore')
  assert.ok(skill)
  assert.match(skill.content, /mcp__codegraph__codegraph_explore/)

  const agent = env.addAgent('a', '/tmp/unused')
  assert.equal(env.registered.size, 0, 'creating an idle session must not spawn an MCP process')
  assert.equal(env.hub.state().providers.find(provider => provider.id === 'codegraph').phase, 'waiting')

  env.claim(agent)
  assert.equal(env.registered.size, 1, 'the first claimed turn starts the single global instance')
  view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.phase, 'starting')
  const server = env.registered.get('codegraph')
  assert.ok(server)
  assert.deepEqual(server.entry.args, ['serve', '--mcp'])
  assert.equal('cwd' in server.entry, false)

  env.connect('codegraph', ['codegraph_explore'])
  view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.phase, 'ready')
  assert.equal(view.toolCount, 1)

  state = await env.hub.setEnabled('codegraph', false)
  view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.phase, 'off')
  assert.equal(env.registered.size, 0)
  assert.equal(env.globalSkills.size, 0)
  await env.dispose()
})

test('the global instance is shared across sessions and stops after the idle TTL when its users are gone, restarting lazily on the next turn', async () => {
  const env = createEnv({ idleTtlMs: 30 })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('codegraph', true)
    const a = env.addAgent('a', '/tmp/a')
    const b = env.addAgent('b', '/tmp/b')
    env.claim(a)
    env.claim(b)
    assert.equal(env.registered.size, 1, 'one global process for every session')
    env.connect('codegraph', ['codegraph_explore'])
    await env.hub.reconcile()
    assert.equal(env.hub.state().providers.find(provider => provider.id === 'codegraph').phase, 'ready')

    env.disposeAgent('a')
    assert.equal(env.registered.has('codegraph'), true, 'b still uses the global instance')
    env.disposeAgent('b')
    await env.waitUntil(() => env.registered.has('codegraph') === false)
    const waiting = env.hub.state().providers.find(provider => provider.id === 'codegraph')
    assert.equal(waiting.phase, 'waiting')
    assert.equal(env.globalSkills.size, 1, 'skills stay registered while the provider is enabled')

    const c = env.addAgent('c', '/tmp/c')
    env.claim(c)
    assert.equal(env.registered.has('codegraph'), true, 'the next turn starts it again')
  } finally {
    await env.dispose()
  }
})

test('a skills-only provider registers its skill without starting an MCP server', async () => {
  const env = createEnv()
  try {
    env.hub.start()
    let state = await env.hub.setEnabled('context-engineering', true)
    let view = state.providers.find(provider => provider.id === 'context-engineering')
    assert.equal(view.phase, 'ready')
    assert.equal(view.toolCount, null)
    assert.equal(view.mcpSource, null)
    assert.equal(view.mcpTransport, null)
    assert.equal(env.registered.size, 0, 'no MCP process was started')
    assert.equal(env.globalSkills.has('context-engineering'), true)
    assert.equal(view.presentation.badge.en, 'Skills only')

    state = await env.hub.setEnabled('context-engineering', false)
    view = state.providers.find(provider => provider.id === 'context-engineering')
    assert.equal(view.phase, 'off')
    assert.equal(env.globalSkills.has('context-engineering'), false)
  } finally {
    await env.dispose()
  }
})

test('an active external server with the wanted name is reused and never removed by the hub', async () => {
  const env = createEnv({ serverList: [{ name: 'codegraph' }] })
  env.hub.start()
  const state = await env.hub.setEnabled('codegraph', true)
  const view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.mcpSource, 'external')
  assert.equal(view.phase, 'ready')
  assert.equal(env.registered.size, 0)
  assert.equal(env.globalSkills.size, 1)
  await env.hub.setEnabled('codegraph', false)
  assert.equal(env.globalSkills.size, 0)
  assert.equal(env.servers.has('codegraph'), true)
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
  assert.equal(env.registered.size, 0)
  await env.dispose()
  assert.equal(env.globalSkills.size, 0)
})

test('a standalone mcp-client holding the name before publishing tools is reused instead of failing persistently', async () => {
  const env = createEnv({ mountCollisions: ['codegraph'] })
  try {
    env.hub.start()
    await env.hub.setEnabled('codegraph', true)
    const agent = env.addAgent('a', '/tmp/a')
    env.claim(agent)
    assert.equal(env.registered.has('codegraph'), true, 'our registration first collides with the standalone row')

    await env.hub.reconcile()
    assert.equal(env.registered.has('codegraph'), false, 'the colliding registration is released')
    assert.equal(env.servers.has('codegraph'), false, 'the failed manager record is gone')
    assert.match(env.globalSkills.get('codegraph-explore').content, /mcp__codegraph__codegraph_explore/)
    let view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
    assert.equal(view.mcpSource, 'external')
    assert.equal(view.phase, 'reconnecting')

    env.toolNames.add('mcp__codegraph__codegraph_explore')
    view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
    assert.equal(view.phase, 'ready')
    assert.equal(view.toolCount, 1)

    env.claim(agent)
    assert.equal(env.registered.size, 0, 'later turns reuse the standalone row and register nothing')

    // The standalone row is gone: retry drops the reservation and starts our own instance.
    env.toolNames.delete('mcp__codegraph__codegraph_explore')
    env.mountCollisions.delete('codegraph')
    await env.hub.retry('codegraph')
    assert.equal(env.registered.has('codegraph'), true, 'retry starts our own instance once the standalone row is gone')
    view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
    assert.equal(view.mcpSource, 'hub')
    assert.equal(view.phase, 'starting')
  } finally {
    await env.dispose()
  }
})

test('retrying a standalone external server never asks the manager to restart an unknown entry', async () => {
  const env = createEnv({ externalTools: ['mcp__codegraph__codegraph_explore'] })
  try {
    env.hub.start()
    await env.hub.setEnabled('codegraph', true)
    const before = env.hub.state().providers.find(provider => provider.id === 'codegraph')
    assert.equal(before.mcpSource, 'external')

    const state = await env.hub.retry('codegraph')
    const view = state.providers.find(provider => provider.id === 'codegraph')
    assert.equal(view.mcpSource, 'external')
    assert.equal(view.phase, 'ready')
    assert.equal(env.restarts, 0, 'a standalone row is not restarted through the manager')
  } finally {
    await env.dispose()
  }
})

test('a failed hub MCP connection is retried automatically, then recovers', async () => {
  const env = createEnv({ autoRetryDelaysMs: [10] })
  try {
    env.hub.start()
    await env.hub.setEnabled('codegraph', true)
    const agent = env.addAgent('a', '/tmp/a')
    env.claim(agent)
    const first = env.registers
    env.servers.get('codegraph').status = { state: 'failed', reason: 'load', lastError: 'boom' }
    let view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
    assert.equal(view.phase, 'failed')
    assert.equal(view.retryable, true)

    await env.hub.reconcile()
    assert.equal(env.registers, first, 'the retry waits for its backoff')
    await env.wait(25)
    assert.equal(env.registers, first + 1, 'one automatic reconnect was registered')
    view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
    assert.equal(view.phase, 'starting')

    env.connect('codegraph', ['codegraph_explore'])
    await env.hub.reconcile()
    view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
    assert.equal(view.phase, 'ready')
    assert.equal(view.toolCount, 1)
  } finally {
    await env.dispose()
  }
})

test('waiting for credentials or authorization is never auto-retried', async () => {
  for (const state of ['waiting-credentials', 'waiting-authorization']) {
    const env = createEnv({ autoRetryDelaysMs: [5] })
    try {
      env.hub.start()
      await env.hub.setEnabled('codegraph', true)
      env.claim(env.addAgent('a', '/tmp/a'))
      const before = env.registers
      env.servers.get('codegraph').status = { state, lastError: 'need user action' }
      const view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
      assert.equal(view.phase, 'failed')
      assert.equal(view.retryable, false)
      await env.hub.reconcile()
      await env.wait(20)
      assert.equal(env.registers, before, `${state} must stay a manual action`)
    } finally {
      await env.dispose()
    }
  }
})

test('disabling a failed provider cancels its pending automatic retry', async () => {
  const env = createEnv({ autoRetryDelaysMs: [25] })
  try {
    env.hub.start()
    await env.hub.setEnabled('codegraph', true)
    env.claim(env.addAgent('a', '/tmp/a'))
    const before = env.registers
    env.servers.get('codegraph').status = { state: 'failed', lastError: 'boom' }
    await env.hub.reconcile()
    await env.hub.setEnabled('codegraph', false)
    await env.wait(40)
    assert.equal(env.registers, before, 'no reconnect after the switch is off')
  } finally {
    await env.dispose()
  }
})

test('automatic retries are bounded, and a manual retry starts a new budget', async () => {
  const env = createEnv({ autoRetryDelaysMs: [8, 8] })
  try {
    env.hub.start()
    await env.hub.setEnabled('codegraph', true)
    env.claim(env.addAgent('a', '/tmp/a'))
    const first = env.registers
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      env.servers.get('codegraph').status = { state: 'failed', reason: 'load', lastError: 'still broken' }
      await env.hub.reconcile()
      await env.wait(20)
      assert.equal(env.registers, first + attempt, `automatic attempt ${attempt}`)
    }
    env.servers.get('codegraph').status = { state: 'failed', reason: 'load', lastError: 'still broken' }
    await env.hub.reconcile()
    await env.wait(20)
    assert.equal(env.registers, first + 2, 'the retry budget is exhausted')

    await env.hub.retry('codegraph')
    assert.equal(env.registers, first + 3, 'manual retry registers again')
    env.servers.get('codegraph').status = { state: 'failed', reason: 'load', lastError: 'still broken' }
    await env.hub.reconcile()
    await env.wait(20)
    assert.equal(env.registers, first + 4, 'manual retry resets the automatic budget')
  } finally {
    await env.dispose()
  }
})

test('a disabled external row keeps its preferred name, so global codegraph uses a fallback and the skill follows it', async () => {
  const env = createEnv({ serverList: [{ name: 'codegraph', status: { state: 'disabled' } }] })
  env.hub.start()
  const state = await env.hub.setEnabled('codegraph', true)
  const view = state.providers.find(provider => provider.id === 'codegraph')
  assert.equal(view.serverName, 'codegraph-enhance')
  assert.equal(env.registered.size, 0, 'planning only: no process yet')
  assert.match(env.globalSkills.get('codegraph-explore').content, /mcp__codegraph-enhance__codegraph_explore/)
  const agent = env.addAgent('a', '/tmp/a')
  env.claim(agent)
  assert.equal(env.registered.has('codegraph-enhance'), true)
  await env.dispose()
})

test('a retained record for a removed server is not mistaken for a reusable external server', async () => {
  const env = createEnv({ serverList: [{ name: 'codegraph', configured: false, status: { state: 'closed', result: { closeConfirmed: true } } }] })
  env.hub.start()
  await env.hub.setEnabled('codegraph', true)
  const agent = env.addAgent('a', '/tmp/a')
  env.claim(agent)
  assert.equal(env.registered.has('codegraph-enhance'), true)
  await env.dispose()
})

// ----------------------------------------------------------------- project

test('a project provider starts nothing from its switch; it waits for a session workspace', async () => {
  const env = createEnv()
  env.hub.start()
  await env.hub.reconcile()
  const state = await env.hub.setEnabled('sidegraph', true)
  const view = state.providers.find(provider => provider.id === 'sidegraph')
  assert.equal(view.scope, 'project')
  assert.equal(view.enabled, true)
  assert.equal(view.phase, 'waiting')
  assert.deepEqual(view.presentation.badge, { en: 'Project-level', zh: '项目级' })
  assert.equal(view.presentation.waiting.zh, '已开启 · 按会话项目根启动')
  assert.equal(view.presentation.showDetailWhenActive, true)
  assert.deepEqual(view.instances, [])
  assert.equal(view.toolCount, null)
  assert.equal(env.registered.size, 0)
  assert.equal(env.globalSkills.size, 0)
  await env.dispose()
})

test('sessions in one project root share a single MCP instance and its skills; different roots get separate instances with isolated tools', async () => {
  const rootA = makeProject()
  const rootB = makeProject()
  const subA = join(rootA, 'packages', 'app')
  mkdirSync(subA, { recursive: true })
  const env = createEnv()
  try {
    env.hub.start()
    await env.hub.reconcile()
    let state = await env.hub.setEnabled('sidegraph', true)
    assert.equal(state.providers.find(provider => provider.id === 'sidegraph').phase, 'waiting')

    // A session in a subdirectory resolves to the project root and starts one instance.
    const a1 = env.addAgent('a1', subA)
    assert.equal(env.registered.size, 0, 'creating a session alone must not start the project provider')
    env.claim(a1)
    assert.equal(env.registered.size, 1)
    const [nameA, recA] = [...env.registered.entries()][0]
    assert.match(nameA, /^sidegraph-[0-9a-f]{12}$/)
    assert.ok(samePath(recA.entry.cwd, rootA))
    assert.equal(env.globalSkills.size, 0, 'project skills must not be registered globally')
    assert.ok(a1.artifacts.skills.has('sidegraph-explain-why'))
    assert.match(a1.artifacts.skills.get('sidegraph-explain-why').content, new RegExp(`mcp__${nameA}__get_task_context`))

    env.connect(nameA, ['get_task_context', 'list_domains'])
    await env.hub.reconcile()
    state = env.hub.state()
    let view = state.providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.phase, 'ready')
    assert.equal(view.instances.length, 1)
    assert.equal(view.instances[0].agents, 1)
    assert.equal(view.toolCount, 2)

    // A second session in the same project reuses the same instance.
    const a2 = env.addAgent('a2', rootA)
    env.claim(a2)
    assert.equal(env.registered.size, 1)
    assert.ok(a2.artifacts.skills.has('sidegraph-record-decision'))
    view = env.hub.state().providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.instances.length, 1)
    assert.equal(view.instances[0].agents, 2)

    // A session in another project gets its own instance.
    const b1 = env.addAgent('b1', rootB)
    env.claim(b1)
    assert.equal(env.registered.size, 2)
    const nameB = [...env.registered.keys()].find(name => name !== nameA)
    assert.match(nameB, /^sidegraph-[0-9a-f]{12}$/)
    env.connect(nameB, ['get_task_context', 'list_domains'])
    await env.hub.reconcile()

    // Each session sees its own project's tools; the other project's tools are denied.
    const visibleA = env.visibleTools(a1)
    assert.ok(visibleA.includes(`mcp__${nameA}__get_task_context`))
    assert.equal(visibleA.some(name => name.startsWith(`mcp__${nameB}__`)), false)
    assert.ok(env.visibleTools(a2).includes(`mcp__${nameA}__get_task_context`))
    const visibleB = env.visibleTools(b1)
    assert.ok(visibleB.includes(`mcp__${nameB}__get_task_context`))
    assert.equal(visibleB.some(name => name.startsWith(`mcp__${nameA}__`)), false)

    // Both skills sets point at their own server name.
    assert.match(b1.artifacts.skills.get('sidegraph-explain-why').content, new RegExp(`mcp__${nameB}__get_task_context`))
    assert.ok(env.warnings.every(warning => !warning.includes('failed')))
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
    rmSync(rootB, { recursive: true, force: true })
  }
})

test('serena resolves a .serena/project.yml marker without git and passes that project root as cwd', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-enhance-serena-'))
  try {
    mkdirSync(join(dir, '.serena'), { recursive: true })
    writeFileSync(join(dir, '.serena', 'project.yml'), 'name: demo\n')
    const sub = join(dir, 'src', 'nested')
    mkdirSync(sub, { recursive: true })
    const env = createEnv()
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('serena', true)
    const agent = env.addAgent('s1', sub)
    env.claim(agent)
    assert.equal(env.registered.size, 1)
    const [name, rec] = [...env.registered.entries()][0]
    assert.match(name, /^serena-[0-9a-f]{12}$/)
    assert.ok(samePath(rec.entry.cwd, dir))
    assert.deepEqual(rec.entry.args.slice(-7), ['--agent-interface', 'tools', '--project-from-cwd', '--enable-web-dashboard', 'false', '--open-web-dashboard', 'false'])
    assert.ok(agent.artifacts.skills.has('serena'))
    assert.match(agent.artifacts.skills.get('serena').content, new RegExp(`mcp__${name}__initial_instructions`))
    await env.dispose()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('moving a session to another project root rebinds it on the next step', async () => {
  const rootA = makeProject()
  const rootB = makeProject()
  const env = createEnv()
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('sidegraph', true)

    const a = env.addAgent('a', rootA)
    const b = env.addAgent('b', rootB)
    env.claim(a)
    env.claim(b)
    assert.equal(env.registered.size, 2)
    const nameA = [...env.registered.keys()].find(name => samePath(env.registered.get(name).entry.cwd, rootA))
    assert.ok(nameA, 'expected an instance for root A')
    const nameForB = [...env.registered.keys()].find(name => name !== nameA)
    env.connect(nameA, ['get_task_context'])
    env.connect(nameForB, ['get_task_context'])
    await env.hub.reconcile()

    assert.match(a.artifacts.skills.get('sidegraph-explain-why').content, new RegExp(`mcp__${nameA}__`))
    assert.equal(env.visibleTools(a).some(name => name.startsWith(`mcp__${nameForB}__`)), false)

    // Session a moves to project B; the next model step rebinds it.
    a.session.cwd = rootB
    await env.preStep(a)

    assert.match(a.artifacts.skills.get('sidegraph-explain-why').content, new RegExp(`mcp__${nameForB}__`))
    assert.ok(env.visibleTools(a).includes(`mcp__${nameForB}__get_task_context`))
    assert.equal(env.visibleTools(a).some(name => name.startsWith(`mcp__${nameA}__`)), false)

    // Project A now has no sessions: its instance stays warm until the idle TTL, then disappears.
    await env.waitUntil(() => env.registered.has(nameA) === false)
    assert.equal(env.registered.has(nameA), false)
    assert.equal(env.registered.has(nameForB), true, 'project B still has two sessions')
    assert.ok(env.visibleTools(b).includes(`mcp__${nameForB}__get_task_context`))
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
    rmSync(rootB, { recursive: true, force: true })
  }
})

test('closing sessions releases the shared instance only after the last one, and the idle timer unmounts it', async () => {
  const rootA = makeProject()
  const env = createEnv({ idleTtlMs: 30 })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('sidegraph', true)
    const a1 = env.addAgent('a1', rootA)
    const a2 = env.addAgent('a2', rootA)
    env.claim(a1)
    env.claim(a2)
    assert.equal(env.registered.size, 1)
    const name = [...env.registered.keys()][0]
    env.connect(name, ['get_task_context'])
    await env.hub.reconcile()

    env.disposeAgent('a1')
    assert.equal(env.registered.has(name), true, 'a2 still uses the instance')
    assert.equal(env.hub.state().providers.find(provider => provider.id === 'sidegraph').instances[0].agents, 1)

    env.disposeAgent('a2')
    assert.equal(env.registered.has(name), true, 'still warm during the idle TTL')
    assert.equal(env.hub.state().providers.find(provider => provider.id === 'sidegraph').instances[0].agents, 0)
    await env.waitUntil(() => env.registered.has(name) === false)
    assert.equal(env.hub.state().providers.find(provider => provider.id === 'sidegraph').phase, 'waiting')
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('disabling a project provider stops every instance and removes agent skills and restrictions; re-enabling restarts for live sessions', async () => {
  const rootA = makeProject()
  const rootB = makeProject()
  const env = createEnv()
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('sidegraph', true)
    const a = env.addAgent('a', rootA)
    env.claim(a)
    const b = env.addAgent('b', rootB)
    env.claim(b)
    assert.equal(env.registered.size, 2)
    for (const name of env.registered.keys()) env.connect(name, ['get_task_context'])
    await env.hub.reconcile()
    assert.ok(a.artifacts.restrictions.some(record => record.active))

    let state = await env.hub.setEnabled('sidegraph', false)
    let view = state.providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.phase, 'off')
    assert.equal(env.registered.size, 0)
    assert.equal(a.artifacts.skills.size, 0)
    assert.equal(b.artifacts.skills.size, 0)
    assert.equal(a.artifacts.restrictions.some(record => record.active), false)
    assert.equal(b.artifacts.restrictions.some(record => record.active), false)

    state = await env.hub.setEnabled('sidegraph', true)
    view = state.providers.find(provider => provider.id === 'sidegraph')
    assert.equal(env.registered.size, 0, 're-enabling is lazy until the next turn')
    assert.equal(view.phase, 'waiting')
    assert.equal(a.artifacts.skills.size, 0)
    env.claim(a)
    env.claim(b)
    assert.equal(env.registered.size, 2)
    assert.equal(env.hub.state().providers.find(provider => provider.id === 'sidegraph').phase, 'starting')
    assert.ok(a.artifacts.skills.has('sidegraph-explain-why'))
    assert.ok(b.artifacts.skills.has('sidegraph-explain-why'))
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
    rmSync(rootB, { recursive: true, force: true })
  }
})

test('retry rebuilds project instances for live sessions; settings-unavailable and unknown provider still refuse cleanly', async () => {
  const rootA = makeProject()
  const env = createEnv({ idleTtlMs: 1000 })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('sidegraph', true)
    const a = env.addAgent('a', rootA)
    env.claim(a)
    const name = [...env.registered.keys()][0]
    env.servers.get(name).status = { state: 'failed', reason: 'gave-up', lastError: 'spawn failed' }
    await env.hub.reconcile()
    let view = env.hub.state().providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.phase, 'failed')
    assert.match(view.message, /spawn failed/)

    const state = await env.hub.retry('sidegraph')
    view = state.providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.phase, 'starting')
    assert.equal(env.registered.size, 1)
    assert.ok(a.artifacts.skills.has('sidegraph-explain-why'))
    await assert.rejects(() => env.hub.setEnabled('unknown', true), error => error.code === 'UNKNOWN_PROVIDER' && error.status === 404)
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('global and project providers do not share registrations; project tools are hidden from a session with no matching assignment, global tools stay visible to all', async () => {
  const rootA = makeProject()
  const env = createEnv()
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('codegraph', true)
    await env.hub.setEnabled('sidegraph', true)

    const a = env.addAgent('a', rootA)
    env.claim(a)
    env.connect('codegraph', ['codegraph_explore'])
    const nameSg = [...env.registered.keys()].find(name => name !== 'codegraph')
    assert.ok(nameSg, 'the project provider should have started on the session turn')
    env.connect(nameSg, ['get_task_context'])
    await env.hub.reconcile()

    assert.equal(env.globalSkills.has('codegraph-explore'), true)
    assert.equal(env.globalSkills.has('sidegraph-explain-why'), false)
    assert.ok(a.artifacts.skills.has('sidegraph-explain-why'))
    const visible = env.visibleTools(a)
    assert.ok(visible.includes('mcp__codegraph__codegraph_explore'))
    assert.ok(visible.includes(`mcp__${nameSg}__get_task_context`))

    // A session that never got an assignment (no cwd) must not see project tools.
    const orphan = env.addAgent('orphan', undefined)
    env.claim(orphan)
    assert.equal(env.visibleTools(orphan).includes(`mcp__${nameSg}__get_task_context`), false)
    assert.ok(env.visibleTools(orphan).includes('mcp__codegraph__codegraph_explore'))
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('the settings service being unavailable refuses writes with a clear error', async () => {
  const env = createEnv({ settingsAvailable: false })
  env.hub.start()
  await env.hub.reconcile()
  await assert.rejects(() => env.hub.setEnabled('codegraph', true), error => error.code === 'SETTINGS_UNAVAILABLE' && error.status === 503)
  await env.dispose()
})

test('context-mode uses a lazy session-scoped instance per agent, hides denied admin tools, and isolates sessions', async () => {
  const rootA = makeProject()
  const env = createEnv({ idleTtlMs: 1000 })
  try {
    env.hub.start()
    await env.hub.reconcile()
    let state = await env.hub.setEnabled('context-mode', true)
    let view = state.providers.find(provider => provider.id === 'context-mode')
    assert.equal(view.scope, 'session')
    assert.equal(view.category.id, 'saving')
    assert.deepEqual(view.risks.map(risk => risk.id), ['host-exec'])
    assert.equal(view.phase, 'waiting')
    assert.deepEqual(view.instances, [])
    assert.equal(env.registered.size, 0, 'the switch alone must not start a process')
    assert.equal(env.globalSkills.size, 0)

    const a = env.addAgent('a', rootA)
    assert.equal(env.registered.size, 0, 'opening a session alone must not start a process')
    env.claim(a)
    assert.equal(env.registered.size, 1)
    const nameA = [...env.registered.keys()][0]
    const recA = env.registered.get(nameA)
    assert.match(nameA, /^context-mode-[0-9a-f]{12}$/)
    assert.ok(samePath(recA.entry.cwd, rootA))
    assert.deepEqual(recA.entry.args, ['--yes', 'context-mode@2.2.24', 'server', '--agent', 'claude-code'])
    assert.ok(samePath(recA.entry.env.CLAUDE_PROJECT_DIR, rootA))
    assert.equal(recA.entry.env.CLAUDE_CODE_SESSION_ID, 'a', 'the MCP server and hook calls share the DSH session id')
    assert.ok(a.artifacts.skills.has('context-mode-usage'))
    assert.match(a.artifacts.skills.get('context-mode-usage').content, new RegExp(`mcp__${nameA}__ctx_execute`))

    env.connect(nameA, ['ctx_execute', 'ctx_index', 'ctx_search', 'ctx_upgrade', 'ctx_doctor'])
    await env.hub.reconcile()
    state = env.hub.state()
    view = state.providers.find(provider => provider.id === 'context-mode')
    assert.equal(view.phase, 'ready')
    assert.equal(view.instances.length, 1)
    assert.equal(view.instances[0].agents, 1)
    assert.ok(view.presentation.waiting.zh.includes('会话'))

    let visibleA = env.visibleTools(a)
    assert.ok(visibleA.includes(`mcp__${nameA}__ctx_execute`))
    assert.equal(visibleA.includes(`mcp__${nameA}__ctx_upgrade`), false)
    assert.equal(visibleA.includes(`mcp__${nameA}__ctx_doctor`), false)

    // A second session in the same project gets its own process, not a shared one.
    const b = env.addAgent('b', rootA)
    env.claim(b)
    assert.equal(env.registered.size, 2)
    const nameB = [...env.registered.keys()].find(name => name !== nameA)
    env.connect(nameB, ['ctx_execute', 'ctx_index', 'ctx_search'])
    await env.hub.reconcile()
    assert.ok(env.visibleTools(a).includes(`mcp__${nameA}__ctx_execute`))
    assert.equal(env.visibleTools(a).some(name => name.startsWith(`mcp__${nameB}__`)), false)
    assert.ok(env.visibleTools(b).includes(`mcp__${nameB}__ctx_execute`))
    assert.equal(env.visibleTools(b).some(name => name.startsWith(`mcp__${nameA}__`)), false)

    env.disposeAgent('a')
    await env.waitUntil(() => env.registered.has(nameA) === false)
    assert.equal(a.artifacts.skills.size, 0)
    assert.ok(env.visibleTools(b).includes(`mcp__${nameB}__ctx_execute`))

    state = await env.hub.setEnabled('context-mode', false)
    view = state.providers.find(provider => provider.id === 'context-mode')
    assert.equal(view.phase, 'off')
    assert.equal(env.registered.size, 0)
    assert.equal(b.artifacts.skills.size, 0)
    assert.equal(b.artifacts.restrictions.some(record => record.active), false)
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('the context-mode pipeline denies an oversized whole read, allows a ranged read, and indexes/replaces a large result', async () => {
  const root = makeProject()
  const bigFile = join(root, 'big.txt')
  writeFileSync(bigFile, 'x'.repeat(20 * 1024))
  const env = createEnv({ idleTtlMs: 1000 })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('context-mode', true)
    const a = env.addAgent('a', root)
    env.claim(a)
    const name = [...env.registered.keys()][0]
    env.connect(name, ['ctx_execute', 'ctx_index', 'ctx_search'])
    await env.hub.reconcile()
    const signal = new AbortController().signal

    const denied = await env.preTool({ callId: 'c1', name: 'read', arguments: { file_path: bigFile }, agent: a, signal })
    assert.equal(denied.kind, 'deny')
    assert.match(denied.reason, /ctx_execute/)
    assert.match(denied.reason, /20480 bytes/)

    const ranged = await env.preTool({ callId: 'c2', name: 'read', arguments: { file_path: bigFile, offset: 1, limit: 10 }, agent: a, signal })
    assert.equal(ranged.kind, 'allow')

    const large = 'y'.repeat(5000)
    const result = { isError: false, value: {}, content: [{ type: 'text', text: large }] }
    const replaced = await env.postTool({ callId: 'c3', name: 'bash', arguments: {}, agent: a, signal }, result)
    assert.equal(replaced.kind, 'accept')
    assert.equal(replaced.content.length, 1)
    assert.match(replaced.content[0].text, /was indexed as "context-enhance:bash:c3"/)
    assert.ok(replaced.content[0].text.length < large.length)
    assert.equal(env.indexed.length, 1)
    assert.equal(env.indexed[0].content, large)
    assert.equal(env.indexed[0].source, 'context-enhance:bash:c3')
    assert.equal(env.internalCalls[0].name, `mcp__${name}__ctx_index`)
    assert.equal(env.internalCalls[0].agent, a)

    const small = { isError: false, value: {}, content: [{ type: 'text', text: 'small output' }] }
    const unchanged = await env.postTool({ callId: 'c4', name: 'bash', arguments: {}, agent: a, signal }, small)
    assert.deepEqual(unchanged, { kind: 'accept', content: small.content })

    const own = { isError: false, value: {}, content: [{ type: 'text', text: 'z'.repeat(5000) }] }
    const ownResult = await env.postTool({ callId: 'c5', name: `mcp__${name}__ctx_execute`, arguments: {}, agent: a, signal }, own)
    assert.deepEqual(ownResult, { kind: 'accept', content: own.content })

    env.disposeAgent('a')
    await env.waitUntil(() => env.registered.size === 0)
    const afterDispose = await env.preTool({ callId: 'c6', name: 'read', arguments: { file_path: bigFile }, agent: a, signal })
    assert.equal(afterDispose.kind, 'allow', 'pipeline attachments are removed when the agent is disposed')
  } finally {
    await env.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a new scope strategy plugs into the hub with its own lifecycle and localized labels', async () => {
  let activations = 0
  let shutdowns = 0
  const customScope = {
    id: 'custom',
    create({ host }) {
      return {
        scope: 'custom',
        presentation: {
          badge: { en: 'Lab mode', zh: '实验模式' },
          waiting: { en: 'Enabled · lab waiting', zh: '已开启 · 实验等待' },
          detail: { en: 'Custom loading detail', zh: '实验加载说明' },
          ready: { en: 'Lab ready · {count} items', zh: '实验就绪 · {count} 项' },
          showDetailWhenActive: false,
          showSkillsLoaded: false,
        },
        reconcile() {},
        activate(agent, state) {
          assert.ok(state.scope, 'the hub still supplies an agent scope')
          if (host.enabledOf('lab')) activations += 1
        },
        onAgentCreated() {},
        onAgentDisposed() {},
        retry() {},
        view() {
          if (!host.enabledOf('lab')) return { phase: 'off', mcpSource: null }
          return activations > 0
            ? { phase: 'ready', toolCount: 3, mcpSource: 'custom' }
            : { phase: 'waiting', mcpSource: 'custom' }
        },
        shutdown() { shutdowns += 1 },
      }
    },
  }
  const customProvider = {
    id: 'lab',
    scope: 'custom',
    name: { en: 'Lab', zh: '实验室' },
    description: { en: 'A custom loading policy', zh: '自定义加载策略' },
    serverName: 'lab',
    mcp: { transport: 'stdio', command: 'lab-mcp' },
    skills: [],
  }
  const env = createEnv({
    providers: [customProvider],
    scopeDefinitions: [...defaultScopeDefinitions, customScope],
  })
  try {
    env.hub.start()
    await env.hub.reconcile()
    let state = await env.hub.setEnabled('lab', true)
    let view = state.providers.find(provider => provider.id === 'lab')
    assert.equal(view.scope, 'custom')
    assert.deepEqual(view.presentation.badge, { en: 'Lab mode', zh: '实验模式' })
    assert.equal(view.presentation.waiting.zh, '已开启 · 实验等待')
    assert.equal(view.phase, 'waiting')
    assert.equal(activations, 0)

    const agent = env.addAgent('a', '/tmp/lab')
    env.claim(agent)
    assert.equal(activations, 1)
    view = env.hub.state().providers.find(provider => provider.id === 'lab')
    assert.equal(view.phase, 'ready')
    assert.equal(view.toolCount, 3)
    assert.equal(view.mcpSource, 'custom')

    state = await env.hub.setEnabled('lab', false)
    view = state.providers.find(provider => provider.id === 'lab')
    assert.equal(view.phase, 'off')
  } finally {
    await env.dispose()
  }
  assert.equal(shutdowns, 1, 'the hub shuts down every registered strategy')
})

test('context-mode indexes failed and mixed-content results, keeps non-text blocks, and exposes stats', async () => {
  const root = makeProject()
  const env = createEnv({ idleTtlMs: 1000 })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('context-mode', true)
    const a = env.addAgent('a', root)
    env.claim(a)
    const name = [...env.registered.keys()][0]
    env.connect(name, ['ctx_execute', 'ctx_index', 'ctx_search'])
    await env.hub.reconcile()
    const signal = new AbortController().signal

    let view = env.hub.state().providers.find(provider => provider.id === 'context-mode')
    assert.deepEqual(view.stats, {
      intercepted: 0, indexed: 0, indexedBytes: 0, savedBytes: 0, errors: 0,
      prompts: 0, compactions: 0, resumed: 0,
    })

    const errorText = 'E'.repeat(5000)
    const failed = { isError: true, content: [{ type: 'text', text: errorText }] }
    const replacedError = await env.postTool({ callId: 'e1', name: 'bash', arguments: {}, agent: a, signal }, failed)
    assert.equal(replacedError.kind, 'accept')
    assert.match(replacedError.content[0].text, /failed and its error output was 5000 bytes/)
    assert.match(replacedError.content[0].text, /First 300 characters/)
    assert.ok(replacedError.content[0].text.length < errorText.length)
    assert.equal(env.indexed[0].source, 'context-enhance:bash:e1:error')
    assert.equal(env.indexed[0].content, errorText)

    const image = { type: 'image', data: 'AAAA', mimeType: 'image/png' }
    const mixed = { isError: false, content: [{ type: 'text', text: 'M'.repeat(5000) }, image] }
    const replacedMixed = await env.postTool({ callId: 'm1', name: 'webfetch', arguments: {}, agent: a, signal }, mixed)
    assert.equal(replacedMixed.content.length, 2)
    assert.match(replacedMixed.content[0].text, /output was 5000 bytes/)
    assert.deepEqual(replacedMixed.content[1], image, 'non-text blocks survive untouched')
    assert.equal(env.indexed[1].source, 'context-enhance:webfetch:m1')

    view = env.hub.state().providers.find(provider => provider.id === 'context-mode')
    assert.equal(view.stats.intercepted, 2)
    assert.equal(view.stats.indexed, 2)
    assert.equal(view.stats.indexedBytes, 10000)
    assert.ok(view.stats.savedBytes > 0)

    // Stats survive the session that produced them.
    env.disposeAgent('a')
    await env.waitUntil(() => env.registered.size === 0)
    view = env.hub.state().providers.find(provider => provider.id === 'context-mode')
    assert.equal(view.stats.indexed, 2)
    assert.equal(view.stats.indexedBytes, 10000)

    // A tiny result is untouched by default.
    const b = env.addAgent('b', root)
    env.claim(b)
    const nameB = [...env.registered.keys()][0]
    env.connect(nameB, ['ctx_execute', 'ctx_index', 'ctx_search'])
    await env.hub.reconcile()
    const small = { isError: false, content: [{ type: 'text', text: 'S'.repeat(300) }] }
    const kept = await env.postTool({ callId: 's1', name: 'bash', arguments: {}, agent: b, signal }, small)
    assert.deepEqual(kept.content, small.content)

    // Limits are validated, persisted, and take effect on the next call.
    await assert.rejects(() => env.hub.setLimits({ readDenyBytes: 10 }), error => error.code === 'INVALID_LIMITS' && error.status === 400)
    await assert.rejects(() => env.hub.setLimits({}), error => error.code === 'INVALID_LIMITS')
    const saved = await env.hub.setLimits({ readDenyBytes: 1024, replaceTriggerBytes: 256, idleTtlMinutes: 2 })
    assert.deepEqual(saved.limits, { readDenyBytes: 1024, replaceTriggerBytes: 256, idleTtlMinutes: 2 })
    assert.equal(env.configState.readDenyBytes, 1024)
    assert.equal(env.configState.idleTtlMinutes, 2)
    const file = join(root, 'two-k.txt')
    writeFileSync(file, 't'.repeat(2048))
    const denied = await env.preTool({ callId: 'r1', name: 'read', arguments: { file_path: file }, agent: b, signal })
    assert.equal(denied.kind, 'deny', 'a file over the lowered threshold is now denied')
    const replacedSmall = await env.postTool({ callId: 's2', name: 'bash', arguments: {}, agent: b, signal }, { isError: false, content: [{ type: 'text', text: 'T'.repeat(300) }] })
    assert.match(replacedSmall.content[0].text, /output was 300 bytes/)
    assert.equal(env.configState.idleTtlMinutes, 2)
  } finally {
    await env.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('context-mode journals user prompts, injects the SessionStart notice once, and resumes the journal after compaction', async () => {
  const root = makeProject()
  const hookCalls = []
  let compactAnswer = 'compact-block'
  const env = createEnv({
    idleTtlMs: 1000,
    runHook: async ({ event, fields, cwd, sessionId, serverName }) => {
      hookCalls.push({ event, fields, cwd, sessionId, serverName })
      if (event === 'UserPromptSubmit') return ''
      if (event === 'SessionStart' && fields.source === 'startup') return `start-notice ${serverName}`
      if (event === 'SessionStart' && fields.source === 'compact') return compactAnswer
      return ''
    },
  })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('context-mode', true)
    const a = env.addAgent('a', root)
    const name = (env.claim(a), [...env.registered.keys()][0])
    env.connect(name, ['ctx_execute', 'ctx_index', 'ctx_search'])
    await env.hub.reconcile()

    // Only real user prompts are journalled; injected context is ignored.
    env.emit('agent/inbox/claimed', { agent: a, turn: 1, message: { id: 'u0', role: 'user', content: [{ type: 'text', text: 'not a prompt' }], source: { kind: 'runtime-context' } } })
    env.emit('agent/inbox/claimed', { agent: a, turn: 1, message: { id: 'u1', role: 'user', content: [{ type: 'text', text: 'remember the widget' }], source: { kind: 'user' } } })
    await env.waitUntil(() => hookCalls.some(call => call.event === 'UserPromptSubmit'))
    const promptCall = hookCalls.find(call => call.event === 'UserPromptSubmit')
    assert.equal(promptCall.fields.prompt, 'remember the widget')
    assert.equal(promptCall.sessionId, 'a')
    assert.equal(promptCall.serverName, name)
    assert.ok(samePath(promptCall.cwd, root))
    assert.equal(hookCalls.filter(call => call.event === 'UserPromptSubmit').length, 1)

    const userMessage = { id: 'u2', role: 'user', content: [{ type: 'text', text: 'next' }], source: { kind: 'user' } }
    const first = await env.preStep(a, { kind: 'enter', messages: [userMessage] })
    assert.equal(first.kind, 'enter')
    assert.equal(first.messages.length, 2)
    assert.deepEqual(first.messages[0], userMessage)
    assert.equal(first.messages[1].role, 'user')
    assert.equal(first.messages[1].content[0].text, `start-notice ${name}`)
    assert.equal(first.messages[1].source.kind, 'context-enhance')
    assert.equal(first.messages[1].source.provider, 'context-mode')
    assert.ok(first.messages[1].id)

    const second = await env.preStep(a, { kind: 'enter', messages: [userMessage] })
    assert.equal(second.messages.length, 1, 'the SessionStart notice is injected only once')

    // compaction/end marks the attachment; the next entering step gets the state block.
    env.emitArgs('session/event', a.session, { type: 'compaction/end' })
    env.emitArgs('session/event', a.session, { type: 'step/end' })
    const afterCompact = await env.preStep(a, { kind: 'enter', messages: [userMessage] })
    assert.equal(afterCompact.messages.length, 2)
    assert.equal(afterCompact.messages[1].content[0].text, 'compact-block')
    assert.equal(hookCalls.filter(call => call.event === 'SessionStart' && call.fields.source === 'compact').length, 1)

    // A rejected step never receives injected messages.
    env.emitArgs('session/event', a.session, { type: 'compaction/end' })
    const rejected = await env.preStep(a, { kind: 'reject' })
    assert.equal(rejected.kind, 'reject')
    assert.equal('messages' in rejected, false)

    // Empty hook answer falls back to the ctx_resume tool.
    compactAnswer = ''
    env.emitArgs('session/event', a.session, { type: 'compaction/end' })
    const fallback = await env.preStep(a, { kind: 'enter', messages: [userMessage] })
    assert.equal(fallback.messages.length, 2)
    assert.ok(env.internalCalls.some(call => call.name === `mcp__${name}__ctx_resume`))

    const view = env.hub.state().providers.find(provider => provider.id === 'context-mode')
    assert.equal(view.stats.prompts, 1)
    assert.equal(view.stats.compactions, 3)
    assert.equal(view.stats.resumed, 2)
  } finally {
    await env.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------- provider auto-init

test('auto-init: a gated project provider starts its MCP only after bootstrap ready; state exposes bootstrap and retry does not re-run a ready init', async () => {
  const rootA = makeProject()
  const bins = new Set(['uv', 'uvx', 'git'])
  const calls = []
  const exec = async spec => {
    calls.push(spec)
    if (spec.command === 'uv' && spec.args[0] === 'tool' && spec.args[1] === 'install') { bins.add('graphify'); return { ok: true, code: 0 } }
    if (spec.command === 'graphify') {
      mkdirSync(join(spec.cwd, 'graphify-out'), { recursive: true })
      writeFileSync(join(spec.cwd, 'graphify-out', 'graph.json'), '{}')
      return { ok: true, code: 0 }
    }
    if (spec.command === 'uvx' && spec.args.includes('sidegraph-init')) {
      mkdirSync(join(spec.cwd, '.sidegraph'), { recursive: true })
      return { ok: true, code: 0 }
    }
    return { ok: true, code: 0 }
  }
  const asked = []
  const userQuestions = {
    async ask(request) {
      asked.push(request)
      return { answers: [{ id: request.questions[0].id, selected: ['让 Agent 安装'] }] }
    },
  }
  const bootstrap = createBootstrap({
    exec,
    which: command => (bins.has(command) ? `/fake/bin/${command}` : undefined),
    getUserQuestions: () => userQuestions,
    warn: () => {},
  })
  const env = createEnv({ bootstrap })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('sidegraph', true)
    const a = env.addAgent('a', rootA)
    env.claim(a)
    assert.equal(env.registered.size, 0, 'gated: the MCP instance waits for the initialization')
    let view = env.hub.state().providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.phase, 'waiting', 'a gated instance that has not started is not reported as ready')
    assert.ok(['checking', 'asking', 'running'].includes(view.bootstrap.state), `unexpected bootstrap state ${view.bootstrap.state}`)
    await env.waitUntil(() => env.registered.size === 1)
    view = env.hub.state().providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.bootstrap.state, 'ready')
    assert.equal(view.bootstrap.command, null)
    assert.ok(samePath(view.bootstrap.root, rootA))
    const name = [...env.registered.keys()][0]
    env.connect(name, ['get_task_context'])
    await env.hub.reconcile()
    view = env.hub.state().providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.phase, 'ready')
    assert.equal(asked.length, 1)
    assert.match(asked[0].questions[0].detail, /graphifyy==0\.9\.90/)
    assert.ok(calls.some(spec => spec.command === 'graphify' && spec.env.GRAPHIFY_NO_AUTO_REFRESH === '1'))
    assert.ok(calls.some(spec => spec.command === 'uvx' && spec.args.includes('--no-hooks') && spec.args.includes('--no-settings')))

    // A failed MCP connection is retried by restarting the instance; the ready bootstrap is reused.
    env.servers.get(name).status = { state: 'failed', reason: 'gave-up', lastError: 'spawn failed' }
    await env.hub.reconcile()
    view = env.hub.state().providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.phase, 'failed')
    const callCount = calls.length
    const state = await env.hub.retry('sidegraph')
    view = state.providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.phase, 'starting')
    assert.equal(env.registered.size, 1)
    assert.equal(view.bootstrap.state, 'ready')
    assert.equal(calls.length, callCount, 'ready initialization is not run again')

    // Switching off cancels the initialization and clears its state.
    await env.hub.setEnabled('sidegraph', false)
    view = env.hub.state().providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.bootstrap, null)
    assert.equal(env.registered.size, 0)
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('auto-init: the global CodeGraph MCP waits for the project index and state carries the bootstrap summary', async () => {
  const rootA = makeProject()
  const bins = new Set(['codegraph'])
  const calls = []
  const exec = async spec => {
    calls.push(spec)
    if (spec.command === 'codegraph' && spec.args[0] === 'init') {
      mkdirSync(join(spec.cwd, '.codegraph'), { recursive: true })
      return { ok: true, code: 0 }
    }
    return { ok: true, code: 0 }
  }
  const bootstrap = createBootstrap({
    exec,
    which: command => (bins.has(command) ? `/fake/bin/${command}` : undefined),
    warn: () => {},
  })
  const env = createEnv({ bootstrap })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('codegraph', true)
    const a = env.addAgent('a', rootA)
    env.claim(a)
    assert.equal(env.registered.size, 0, 'no global MCP before the project has an index')
    await env.waitUntil(() => env.registered.size === 1)
    const view = env.hub.state().providers.find(provider => provider.id === 'codegraph')
    assert.equal(view.bootstrap.state, 'ready')
    assert.ok(samePath(view.bootstrap.root, rootA))
    const init = calls.find(spec => spec.command === 'codegraph')
    assert.equal(init.args[0], 'init')
    assert.equal(init.args[1], '-y')
    assert.ok(samePath(init.args[2], rootA))

    // Another activation inside the debounce window does not run the indexer again.
    const count = calls.length
    env.claim(a)
    await env.wait(30)
    assert.equal(calls.length, count)
    assert.equal(env.hub.state().providers.find(provider => provider.id === 'codegraph').bootstrap.state, 'ready')
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('auto-init: a missing tool surfaces the install command on the card (needs-install) and no MCP starts', async () => {
  const rootA = makeProject()
  const bins = new Set(['uv', 'uvx', 'git'])
  const calls = []
  const bootstrap = createBootstrap({
    exec: async spec => { calls.push(spec); return { ok: true, code: 0 } },
    which: command => (bins.has(command) ? `/fake/bin/${command}` : undefined),
    getUserQuestions: () => undefined,
    warn: () => {},
  })
  const env = createEnv({ bootstrap })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('sidegraph', true)
    const a = env.addAgent('a', rootA)
    env.claim(a)
    await env.waitUntil(() => env.hub.state().providers.find(provider => provider.id === 'sidegraph').bootstrap?.state === 'needs-install')
    const view = env.hub.state().providers.find(provider => provider.id === 'sidegraph')
    assert.equal(view.bootstrap.state, 'needs-install')
    assert.equal(view.bootstrap.command, 'uv tool install "graphifyy==0.9.90"')
    assert.match(view.bootstrap.message, /重新检查/)
    assert.equal(env.registered.size, 0)
    assert.equal(calls.length, 0, 'nothing runs until the person chooses or installs it')
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
  }
})

// ------------------------------------------------------------ project init

test('project init: initProject initializes every enabled tool for the session project, then preheats the MCP; an explicit subset does not preheat', async () => {
  const rootA = makeProject()
  const bins = new Set(['codegraph'])
  const calls = []
  const bootstrap = createBootstrap({
    exec: async spec => {
      calls.push(spec)
      if (spec.command === 'codegraph' && spec.args[0] === 'init') {
        mkdirSync(join(spec.cwd, '.codegraph'), { recursive: true })
      }
      return { ok: true, code: 0 }
    },
    which: command => (bins.has(command) ? `/fake/bin/${command}` : undefined),
    warn: () => {},
  })
  const env = createEnv({ bootstrap })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('codegraph', true)
    const a = env.addAgent('a', rootA)
    assert.equal(env.registered.size, 0, 'enabling and opening a session do not start anything')

    const status = env.hub.projectInitStatus({ agent: a })
    assert.deepEqual(status.results.map(entry => [entry.providerId, entry.state]), [['codegraph', 'pending']])
    assert.equal(calls.length, 0, 'status is read-only')

    const result = await env.hub.initProject({ agent: a })
    assert.deepEqual(result.results.map(entry => [entry.providerId, entry.state]), [['codegraph', 'ready']])
    assert.ok(samePath(result.results[0].root, rootA))
    assert.ok(calls.some(spec => spec.command === 'codegraph' && spec.args[0] === 'init'), 'the explicit init ran the recipe')
    assert.equal(env.registered.size, 1, 'the invoking session was preheated through the normal activation path')
    assert.ok(env.registered.has('codegraph'))
    assert.equal(env.hub.projectInitStatus({ agent: a }).results[0].state, 'ready')
    const full = env.hub.state()
    assert.equal(full.storage, 'memory', 'no storageDomain service in this fake host')
    assert.equal(full.setups.length, 1)
    assert.deepEqual([full.setups[0].providerId, full.setups[0].state], ['codegraph', 'ready'])
    const view = full.providers.find(provider => provider.id === 'codegraph')
    assert.equal(view.setup.state, 'ready')
    assert.equal(view.setup.projects.ready, 1)
    assert.equal(view.setup.projects.total, 1)
    assert.ok(Array.isArray(full.tools))
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
  }
})

test('project init: an explicit provider subset does not preheat unrelated enabled providers', async () => {
  const rootA = makeProject()
  const bins = new Set(['codegraph'])
  const bootstrap = createBootstrap({
    exec: async spec => {
      if (spec.command === 'codegraph' && spec.args[0] === 'init') mkdirSync(join(spec.cwd, '.codegraph'), { recursive: true })
      return { ok: true, code: 0 }
    },
    which: command => (bins.has(command) ? `/fake/bin/${command}` : undefined),
    warn: () => {},
  })
  const env = createEnv({ bootstrap })
  try {
    env.hub.start()
    await env.hub.reconcile()
    await env.hub.setEnabled('codegraph', true)
    await env.hub.setEnabled('serena', true)
    const a = env.addAgent('a', rootA)
    const result = await env.hub.initProject({ agent: a, providerIds: ['codegraph'] })
    assert.deepEqual(result.results.map(entry => entry.providerId), ['codegraph'])
    assert.equal(result.results[0].state, 'ready')
    assert.equal(env.registered.size, 0, 'no preheat and no MCP start for an explicit subset')
    // Serena was not targeted; the lifecycle service only touched codegraph.
    const serena = env.hub.projectInitStatus({ agent: a, providerIds: ['serena'] }).results[0]
    assert.equal(serena.state, 'pending')
  } finally {
    await env.dispose()
    rmSync(rootA, { recursive: true, force: true })
  }
})
