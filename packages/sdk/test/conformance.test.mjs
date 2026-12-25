import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { loadCatalog } from '../src/catalog.js'
import { defineProviderPack } from '../src/integration/provider-pack.js'
import { assertProviderPackConformance, checkProviderPack, runProviderPackConformance } from '../src/testing/index.js'
import { toolLifecycleOf } from '../../../builtin/index.js'
import managedExample from '../examples/provider-pack/managed.mjs'
import externalExample from '../examples/provider-pack/external.mjs'
import toolDependencyExample from '../examples/provider-pack/tool-dependency.mjs'

const sdkRoot = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

test('conformance: third-party managed and external example packs pass the same suite', () => {
  const managed = checkProviderPack(managedExample)
  assert.equal(managed.ok, true, JSON.stringify(managed.findings, null, 2))
  assert.equal(managed.fail, 0)
  assert.ok(managed.findings.some(item => item.id === 'pack/managed-mcp' && item.status === 'pass'))

  const external = checkProviderPack(externalExample)
  assert.equal(external.ok, true, JSON.stringify(external.findings, null, 2))
  assert.equal(external.fail, 0)
  assert.ok(external.findings.some(item => item.id === 'pack/external-mcp' && item.status === 'pass'))

  // External pack without a lifecycle is valid too.
  const minimal = checkProviderPack(defineProviderPack({ id: 'minimal-external', runtime: { kind: 'external' } }))
  assert.equal(minimal.ok, true)
})

test('conformance: every built-in provider goes through defineProviderPack and passes', () => {
  const { providers } = loadCatalog(repoRoot)
  assert.ok(providers.length >= 1)
  for (const provider of providers) {
    const pack = defineProviderPack({
      id: provider.id,
      manifest: provider,
      lifecycle: toolLifecycleOf(provider),
      runtime: { kind: 'managed', scope: provider.scope, ...(provider.mcp === undefined ? {} : { mcp: provider.mcp }) },
    })
    const report = checkProviderPack(pack)
    assert.equal(report.ok, true, `${provider.id}: ${JSON.stringify(report.findings, null, 2)}`)
  }
})

test('conformance: an invalid pack produces structured failures and assert throws the report', () => {
  const report = checkProviderPack({ id: 'Bad Id', runtime: { kind: 'external' } })
  assert.equal(report.ok, false)
  assert.ok(report.fail >= 1)
  assert.equal(report.findings[0].id, 'pack/define')
  assert.equal(report.findings[0].status, 'fail')
  assert.throws(
    () => assertProviderPackConformance({ id: 'Bad Id', runtime: { kind: 'external' } }),
    error => error.report?.ok === false,
  )
})

test('conformance CLI: can be pointed at either example pack without a host', () => {
  for (const relative of ['examples/provider-pack/managed.mjs', 'examples/provider-pack/external.mjs']) {
    const result = spawnSync(process.execPath, ['scripts/conformance.mjs', relative, '--json'], { cwd: sdkRoot, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const report = JSON.parse(result.stdout)
    assert.equal(report.ok, true, relative)
    assert.equal(report.fail, 0)
  }
})

test('conformance run: every example form executes the public contract without a host', async () => {
  for (const example of [managedExample, externalExample, toolDependencyExample]) {
    const report = await runProviderPackConformance(example)
    assert.equal(report.ok, true, `${example.id}: ${JSON.stringify(report.findings, null, 2)}`)
    assert.equal(report.fail, 0)
    assert.ok(report.findings.some(item => item.id === 'pack/run-lifecycle' && item.status === 'pass'), example.id)
    assert.ok(report.findings.some(item => item.id === 'pack/run-host-free' && item.status === 'pass'), example.id)
  }
  const machine = await runProviderPackConformance(toolDependencyExample)
  assert.ok(machine.findings.some(item => item.id === 'pack/machine-requires' && item.status === 'pass'))
  assert.ok(machine.findings.some(item => item.id === 'pack/host-tools-probe' && item.status === 'pass'))
})

test('conformance run: a throwing lifecycle or failing state is a structured failure', async () => {
  const { defineToolLifecycle } = await import('../src/kit/contracts/index.js')
  const throwing = defineProviderPack({
    id: 'throwing-pack',
    runtime: { kind: 'external', scope: 'project' },
    lifecycle: defineToolLifecycle({
      id: 'throwing-pack',
      project: { probe: () => false, setup: async () => { throw new Error('setup exploded') } },
    }),
  })
  const thrown = await runProviderPackConformance(throwing)
  assert.equal(thrown.ok, false)
  assert.ok(thrown.findings.some(item => item.id === 'pack/run-lifecycle' && item.status === 'fail'))

  const failed = defineProviderPack({
    id: 'failed-pack',
    runtime: { kind: 'external', scope: 'project' },
    lifecycle: defineToolLifecycle({
      id: 'failed-pack',
      project: { probe: () => false, setup: async () => ({ state: 'failed', message: 'nope' }) },
    }),
  })
  const failedRun = await runProviderPackConformance(failed)
  assert.equal(failedRun.ok, false)
  assert.ok(failedRun.findings.some(item => item.id === 'pack/run-lifecycle' && item.status === 'fail'))
})

test('conformance run CLI: --run executes the pack through the standalone flow', () => {
  for (const relative of [
    'examples/provider-pack/managed.mjs',
    'examples/provider-pack/external.mjs',
    'examples/provider-pack/tool-dependency.mjs',
  ]) {
    const result = spawnSync(process.execPath, ['scripts/conformance.mjs', relative, '--run', '--json'], { cwd: sdkRoot, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const report = JSON.parse(result.stdout)
    assert.equal(report.ok, true, relative)
    assert.ok(report.findings.some(item => item.id === 'pack/run-lifecycle' && item.status === 'pass'), relative)
  }
})
