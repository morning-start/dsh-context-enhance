/**
 * Provider pack conformance suite (testing half).
 *
 * A plugin author can run this against their own `defineProviderPack` spec
 * without installing a Context Enhance host:
 *
 *   import { checkProviderPack } from '@morning-start/dsh-context-enhance-sdk/testing'
 *   const report = checkProviderPack(myPack)
 *   // { ok, pass, warn, fail, findings: [{ id, status, message, path? }] }
 *
 * The static suite checks shape and projection. `runProviderPackConformance`
 * additionally executes the same public contract the way a host would: the
 * pack's project lifecycle runs through the standalone setup flow with fake
 * ports, and its own host tool definitions are probed — still with no host
 * installed. Both `managed` and `external` packs (with or without a project
 * stage) go through the same suite; built-in and third-party packs share it.
 *
 * The suite checks the public pack contract only (both `managed` and
 * `external`), never a particular provider's behaviour, so built-in packs,
 * third-party packs and the test examples run through the same checks.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineProviderPack, packToProvider } from '../integration/provider-pack.js'
import { createStandaloneHandle } from '../integration/connect.js'
import { createFakePorts } from '../kit/testing.js'
import { createHostToolManager } from '../kit/flows/host-tools.js'
import { LIFECYCLE_OUTCOME_STATES } from '../kit/contracts/lifecycle.js'

function finding(id, status, message, path) {
  return { id, status, message, ...(path === undefined ? {} : { path }) }
}

function count(findings) {
  let pass = 0
  let warn = 0
  let fail = 0
  for (const item of findings) {
    if (item.status === 'fail') fail += 1
    else if (item.status === 'warn') warn += 1
    else pass += 1
  }
  return { ok: fail === 0, pass, warn, fail, findings }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function withTimeout(promise, ms) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * @param {object} packOrSpec output of defineProviderPack (or a raw spec)
 * @returns {{ ok: boolean, pass: number, warn: number, fail: number, findings: Array<{id: string, status: 'pass'|'warn'|'fail', message: string, path?: string}> }}
 */
export function checkProviderPack(packOrSpec) {
  let pack
  try {
    pack = defineProviderPack(packOrSpec)
  } catch (error) {
    return count([finding('pack/define', 'fail', error instanceof Error ? error.message : String(error), '')])
  }
  const findings = [finding('pack/define', 'pass', `pack "${pack.id}" accepted by defineProviderPack`)]

  const runtime = pack.runtime ?? {}
  findings.push(finding('pack/runtime-kind', runtime.kind === 'managed' || runtime.kind === 'external' ? 'pass' : 'fail', `runtime.kind is "${String(runtime.kind)}" (managed or external)`, 'runtime.kind'))
  findings.push(finding('pack/scope', typeof runtime.scope === 'string' && runtime.scope !== '' ? 'pass' : 'fail', `runtime.scope is "${String(runtime.scope)}"`, 'runtime.scope'))

  if (pack.lifecycle !== undefined) {
    const hasProject = pack.lifecycle.hasProject === true
    findings.push(finding('pack/lifecycle-shape', hasProject ? 'pass' : 'warn', hasProject ? 'lifecycle declares a project setup stage' : 'lifecycle has no project stage (setupStatus will report no setup)', 'lifecycle'))
    if (hasProject) {
      findings.push(finding('pack/lifecycle-bootstrap', typeof pack.lifecycle.id === 'string' && pack.lifecycle.id !== '' ? 'pass' : 'fail', 'project lifecycle has an id usable as the provider bootstrap key', 'lifecycle.id'))
    }
    const requires = Array.isArray(pack.lifecycle.requires) ? pack.lifecycle.requires : []
    if (requires.length > 0) {
      const own = Object.keys(pack.hostTools ?? {})
      const missing = requires.filter(key => !own.includes(key))
      findings.push(finding(
        'pack/machine-requires',
        missing.length === 0 ? 'pass' : 'warn',
        missing.length === 0
          ? 'machine.requires keys are provided by the pack hostTools'
          : `machine.requires [${missing.join(', ')}] are not bundled in hostTools; the host must provide their definitions`,
        'lifecycle.requires',
      ))
    }
  } else {
    findings.push(finding('pack/lifecycle-optional', 'pass', 'no lifecycle declared (allowed for both managed and external packs)', 'lifecycle'))
  }

  const mcp = pack.runtime.mcp ?? pack.manifest.mcp
  if (runtime.scope === 'skills') {
    const skills = Array.isArray(pack.runtime.skills)
      ? pack.runtime.skills
      : Array.isArray(pack.manifest.skills) ? pack.manifest.skills : []
    findings.push(finding(
      'pack/skill-only',
      mcp === undefined && skills.length > 0 ? 'pass' : 'fail',
      mcp === undefined && skills.length > 0
        ? 'skills-only pack declares skills and no MCP server'
        : 'skills-only pack must declare skills and omit MCP',
      'runtime.skills',
    ))
  } else if (runtime.kind === 'managed') {
    findings.push(finding('pack/managed-mcp', mcp !== null && typeof mcp === 'object' && !Array.isArray(mcp) ? 'pass' : 'fail', 'managed pack declares an MCP server', 'runtime.mcp'))
    if (runtime.scope !== 'global') {
      findings.push(finding('pack/managed-transport', mcp?.transport === 'stdio' ? 'pass' : 'fail', 'project/session managed packs use the stdio transport', 'runtime.mcp.transport'))
    }
  } else {
    findings.push(finding('pack/external-mcp', 'pass', 'external pack keeps its own runtime/MCP', 'runtime.kind'))
  }

  try {
    const provider = packToProvider(pack)
    const idOk = provider.id === pack.id
    const lifecycleOk = pack.lifecycle === undefined || provider.lifecycle === pack.lifecycle
    findings.push(finding('pack/projection', idOk && lifecycleOk ? 'pass' : 'fail', 'pack projects to a provider record the hub can register', 'id'))
    if (pack.lifecycle?.hasProject === true) {
      const expected = typeof pack.manifest.bootstrap === 'string' ? pack.manifest.bootstrap : pack.lifecycle.id
      findings.push(finding('pack/projection-bootstrap', provider.bootstrap === expected ? 'pass' : 'fail', `provider bootstrap is "${String(provider.bootstrap)}"`, 'bootstrap'))
    }
  } catch (error) {
    findings.push(finding('pack/projection', 'fail', error instanceof Error ? error.message : String(error), 'id'))
  }

  return count(findings)
}

/**
 * Static conformance plus a real standalone run of the pack's public contract.
 *
 * - The project lifecycle (when present) runs through `createStandaloneHandle`
 *   → kit setup flow with fake ports and a temporary project root. Any valid
 *   terminal outcome (`ready` / `needs-install` / `skipped`) passes; a thrown
 *   setup, an invalid state or `failed` fails the run.
 * - Pack-owned host tool definitions are probed through the kit manager.
 * - The run asserts no DSH host was loaded in this process.
 *
 * @param {object} packOrSpec
 * @param {object} [options]
 * @param {object} [options.ports] fake-port overrides (exec / which / questioner / ...)
 * @param {object|Map|Array} [options.toolDefinitions] host-provided host tool definitions
 * @param {string} [options.root] existing project root to use instead of a temp dir
 * @param {number} [options.timeoutMs]
 */
export async function runProviderPackConformance(packOrSpec, { ports = {}, toolDefinitions, root: givenRoot, timeoutMs = 30_000 } = {}) {
  const base = checkProviderPack(packOrSpec)
  if (!base.ok) return base
  const pack = defineProviderPack(packOrSpec)
  const extra = []
  const hostFree = typeof globalThis.__DSH_BOOT__ === 'undefined'
  extra.push(finding(
    'pack/run-host-free',
    hostFree ? 'pass' : 'fail',
    hostFree ? 'ran without loading a DSH host' : 'a DSH host (globalThis.__DSH_BOOT__) is loaded in this process',
    '',
  ))

  const usesTempRoot = !(typeof givenRoot === 'string' && givenRoot !== '')
  const root = usesTempRoot ? mkdtempSync(join(tmpdir(), 'ce-conformance-')) : givenRoot
  try {
    const merged = { ...createFakePorts(), ...ports }
    const hostDefs = toolDefinitions ?? merged.toolDefinitions ?? {}

    if (pack.lifecycle !== undefined && pack.lifecycle.hasProject === true) {
      const handle = createStandaloneHandle(pack, { ports: { ...merged, toolDefinitions: hostDefs } })
      try {
        const gate = handle.ensureReady(root, { id: 'conformance', session: { cwd: root } })
        if (gate === undefined || gate.settled === undefined) {
          extra.push(finding('pack/run-lifecycle', 'fail', 'ensureReady did not start a project setup task', 'lifecycle'))
        } else {
          const state = await withTimeout(Promise.resolve(gate.settled), timeoutMs)
          const valid = LIFECYCLE_OUTCOME_STATES.includes(state)
          const ok = valid && state !== 'failed'
          extra.push(finding(
            'pack/run-lifecycle',
            ok ? 'pass' : 'fail',
            ok
              ? `standalone lifecycle settled in "${state}"`
              : `standalone lifecycle settled in "${String(state)}" (expected one of ready, needs-install, skipped)`,
            'lifecycle',
          ))
        }
      } catch (error) {
        extra.push(finding('pack/run-lifecycle', 'fail', `standalone lifecycle threw: ${messageOf(error)}`, 'lifecycle'))
      } finally {
        try { await handle.dispose() } catch { /* ignore */ }
      }
    } else {
      extra.push(finding('pack/run-lifecycle', 'pass', 'no project lifecycle declared; nothing to run standalone', 'lifecycle'))
    }

    const hostToolKeys = Object.keys(pack.hostTools ?? {})
    if (hostToolKeys.length > 0) {
      const manager = createHostToolManager({
        definitions: pack.hostTools,
        exec: merged.exec,
        which: merged.which,
        questioner: merged.questioner,
        consentOf: merged.consentOf,
        rememberConsent: merged.rememberConsent,
        now: merged.now,
        warn: merged.warn,
        baseEnv: {},
      })
      try {
        const probed = await manager.probeAll(hostToolKeys)
        const ok = Array.isArray(probed) && probed.length === hostToolKeys.length && probed.every(entry => typeof entry.ok === 'boolean')
        extra.push(finding(
          'pack/host-tools-probe',
          ok ? 'pass' : 'fail',
          ok ? `probed ${hostToolKeys.length} pack host tool definition(s)` : 'could not probe every pack host tool definition',
          'hostTools',
        ))
      } catch (error) {
        extra.push(finding('pack/host-tools-probe', 'fail', `probing pack host tools threw: ${messageOf(error)}`, 'hostTools'))
      } finally {
        manager.shutdown()
      }
    }
  } finally {
    if (usesTempRoot) rmSync(root, { recursive: true, force: true })
  }
  return count([...base.findings, ...extra])
}

/** Throw a marked error when a pack fails conformance; returns the report otherwise. */
export function assertProviderPackConformance(packOrSpec) {
  const report = checkProviderPack(packOrSpec)
  if (!report.ok) {
    const failed = report.findings.filter(item => item.status === 'fail').map(item => `${item.id}: ${item.message}`).join('; ')
    const error = new Error(`provider pack conformance failed: ${failed}`)
    error.report = report
    throw error
  }
  return report
}
