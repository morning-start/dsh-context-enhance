import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { loadCatalog } from '../src/catalog.js'
import { toolLifecycleOf, bootstrapDefinitions, hostToolDefinitions, toolPipelines } from '../../../builtin/index.js'
import { createEnhanceHost } from '../src/host.js'
import { ErrorCodes, ErrorStatus, HubError, failureBody, toFailure } from '../src/errors.js'
import { LIMIT_SPECS, limitsOf, validateLimits } from '../src/limits.js'
import { buildClosedSet } from '../src/names.js'
import { defineToolLifecycle, createSetupFlow, createSetupLedger, createHostToolManager, createMemoryKv, createFakePorts, createQueueQuestioner, askInstallChoice, defineHostTool } from '../src/kit/index.js'

const rootDir = fileURLToPath(new URL('../../..', import.meta.url))
const catalog = loadCatalog(rootDir)

test('limits: LIMIT_SPECS is the single source for defaults, bounds and validation', () => {
  assert.deepEqual(Object.keys(LIMIT_SPECS), ['readDenyBytes', 'replaceTriggerBytes', 'idleTtlMinutes'])
  const limits = limitsOf({ readDenyBytes: { get: () => 99 }, idleTtlMinutes: 10 })
  assert.equal(limits.readDenyBytes, LIMIT_SPECS.readDenyBytes.default, 'out-of-range falls back to default')
  assert.equal(limits.idleTtlMinutes, 10)
  assert.equal(limits.replaceTriggerBytes, LIMIT_SPECS.replaceTriggerBytes.default)
  assert.deepEqual(validateLimits({ idleTtlMinutes: 10 }), { ok: true, value: { idleTtlMinutes: 10 } })
  assert.equal(validateLimits({ idleTtlMinutes: 0 }).ok, false)
  assert.equal(validateLimits({ idleTtlMinutes: 0 }).key, 'idleTtlMinutes')
  assert.equal(validateLimits({ unknown: 1 }).ok, false)
  assert.equal(validateLimits({}).ok, false)
})

test('errors: ErrorCodes/ErrorStatus cover HubError defaults and normalize failures', () => {
  assert.equal(ErrorCodes.UNKNOWN_PROVIDER, 'UNKNOWN_PROVIDER')
  assert.equal(ErrorStatus.UNKNOWN_PROVIDER, 404)
  assert.equal(new HubError(ErrorCodes.UNKNOWN_PROVIDER, 'x').status, 404)
  assert.equal(new HubError(ErrorCodes.INVALID_LIMITS, 'x', 418).status, 418)
  assert.equal(new HubError('SOMETHING_ELSE', 'x').status, 500)
  assert.deepEqual(toFailure(new HubError(ErrorCodes.ROOT_NOT_FOUND, 'missing', 400)), {
    status: 400, code: 'ROOT_NOT_FOUND', message: 'missing',
  })
  const internal = toFailure(new Error('boom'))
  assert.equal(internal.status, 500)
  assert.equal(internal.code, ErrorCodes.INTERNAL)
  assert.deepEqual(failureBody(new HubError(ErrorCodes.NOT_FOUND, 'nope')), {
    ok: false, error: { code: 'NOT_FOUND', message: 'nope' },
  })
})

test('state: hub state reflects the catalog providers and exposes no contract version constant', () => {
  const ctx = {
    logger: { warn() {} },
    mcpManager: { list: () => [] },
    get: () => undefined,
  }
  const config = { enabled: {} }
  const { hub } = createEnhanceHost({
    ctx,
    config,
    catalog,
    createScope: () => ({ ctx: {}, dispose: async () => {} }),
    version: '0.0.0-test',
    lifecycleOf: toolLifecycleOf,
    definitions: bootstrapDefinitions,
    toolDefinitions: hostToolDefinitions,
    pipelines: toolPipelines,
  })
  const state = hub.state()
  assert.deepEqual(state.providers.map(provider => provider.id).sort(), ['codegraph', 'context-engineering', 'context-mode', 'context7', 'deepwiki', 'semgrep', 'serena', 'sidegraph'])
  assert.equal(state.storage, 'memory')
})

test('closed set: generated artifact matches the single-source contract sets and the CLI agrees', () => {
  const sdkRoot = fileURLToPath(new URL('..', import.meta.url))
  const artifact = JSON.parse(readFileSync(join(sdkRoot, 'contracts', 'closed-set.json'), 'utf8'))
  assert.deepEqual(artifact, buildClosedSet())
  for (const entry of artifact.errors) assert.equal(typeof entry.status, 'number')
  const cli = spawnSync(process.execPath, ['scripts/closed-set.mjs', '--check'], { cwd: sdkRoot, encoding: 'utf8' })
  assert.equal(cli.status, 0, cli.stderr || cli.stdout)
})

test('events: setup flow, host tool manager and ledger emit structured events without user copy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ce-events-'))
  try {
    const events = []
    const lifecycle = defineToolLifecycle({
      id: 'event-tool',
      project: {
        probe: ({ root: r }) => existsSync(join(r, '.event-tool')),
        async setup(ctx) {
          writeFileSync(join(ctx.root, '.event-tool'), 'ok')
          return { state: 'ready', message: 'user-facing copy' }
        },
      },
    })
    const ports = createFakePorts()
    const flow = createSetupFlow({
      definitions: { 'event-tool': lifecycle },
      exec: ports.exec,
      which: ports.which,
      questioner: ports.questioner,
      onEvent: event => events.push(event),
    })
    const gate = flow.ensure({ id: 'event-tool', lifecycle }, root, { id: 'agent' })
    assert.equal(await gate.settled, 'ready')
    assert.ok(events.some(event => event.type === 'setup/started' && event.id === 'event-tool'))
    assert.ok(events.some(event => event.type === 'setup/settled' && event.state === 'ready' && event.id === 'event-tool'))
    for (const event of events) {
      assert.equal(typeof event.type, 'string')
      assert.equal('message' in event, false, 'events carry structured state, not user copy')
    }
    flow.shutdown()

    const toolEvents = []
    let installed = false
    const manager = createHostToolManager({
      definitions: {
        'event-cli': defineHostTool({
          id: 'event-cli',
          title: 'Event CLI',
          probe: () => installed,
          command: () => 'event-cli install',
          question: () => ({ header: 'Event', question: 'Install?' }),
          async install() { installed = true },
        }),
      },
      exec: async () => ({ ok: true, code: 0 }),
      which: () => '/fake/bin/event-cli',
      questioner: request => askInstallChoice({ questioner: createQueueQuestioner(['让 Agent 安装']).questioner, ...request }),
      consentOf: () => false,
      onEvent: event => toolEvents.push(event),
    })
    const acquired = await manager.acquire('event-cli', { agent: { id: 'a' } })
    assert.equal(acquired.ok, true)
    assert.ok(toolEvents.some(event => event.type === 'tool/asked' && event.key === 'event-cli'))
    assert.ok(toolEvents.some(event => event.type === 'tool/installed' && event.key === 'event-cli'))
    assert.ok(toolEvents.some(event => event.type === 'tool/settled' && event.state === 'ready' && event.ok === true))
    manager.shutdown()

    const ledgerEvents = []
    const ledger = createSetupLedger({ store: createMemoryKv(), onEvent: event => ledgerEvents.push(event) })
    await ledger.open()
    await ledger.put('event-tool', root, { state: 'ready', definitionRevision: '1', pins: {} })
    assert.ok(ledgerEvents.some(event => event.type === 'ledger/written' && event.providerId === 'event-tool' && event.state === 'ready'))
    await ledger.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
