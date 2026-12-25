/**
 * Integration handshake with a running Context Enhance host.
 *
 * Two ways a plugin can attach its `defineProviderPack`:
 *
 *  1. Standalone-first (recommended when CE is optional):
 *       const handle = connectProvider(ctx, pack)
 *       await handle.ensureReady(root, agent)
 *     CE registers the pack when its `contextEnhance` service is already
 *     available; otherwise the same lifecycle runs through a local kit flow.
 *
 *  2. Deferred host registration (CE may mount after the plugin starts):
 *       registerProviderOn(ctx, pack)   // uses ctx.inject(['contextEnhance'])
 *
 * The service contract a host exposes (see `createContextEnhanceService` in
 * the root bundle):
 *   version, registerProvider(pack) -> unregister, ensureReady(id, root, agent),
 *   setupStatus(id, root), state()
 */
import { defineProviderPack } from './provider-pack.js'
import { createSetupFlow } from '../kit/flows/setup-flow.js'
import { createExec } from '../kit/infra/shell.js'
import { rootKey } from '../kit/infra/root.js'

export const CONTEXT_ENHANCE_SERVICE = 'contextEnhance'

function serviceOf(ctx, name = CONTEXT_ENHANCE_SERVICE) {
  try {
    if (ctx !== null && typeof ctx === 'object' && typeof ctx.get === 'function') return ctx.get(name)
  } catch { /* optional service */ }
  try {
    return ctx?.[name]
  } catch { return undefined }
}

/**
 * Register a pack with CE through `ctx.inject(['contextEnhance'])`, so it is
 * registered when the service mounts (even after this plugin starts). Returns a
 * disposer; the registration is also owned by the host plugin's effect when the
 * service is available at callback time.
 */
export function registerProviderOn(ctx, pack, { service = CONTEXT_ENHANCE_SERVICE } = {}) {
  const normalized = defineProviderPack(pack)
  let disposed = false
  let dispose

  if (ctx !== null && typeof ctx === 'object' && typeof ctx.inject === 'function') {
    ctx.inject([service], serviceCtx => {
      if (disposed) return
      const ce = serviceCtx?.[service] ?? serviceOf(serviceCtx, service)
      if (ce === undefined || ce === null || typeof ce.registerProvider !== 'function') return
      const off = ce.registerProvider(normalized)
      const release = () => { try { off?.() } catch { /* ignore */ } }
      if (typeof serviceCtx.effect === 'function') {
        serviceCtx.effect(() => release, `context-enhance: provider ${normalized.id}`)
      } else {
        dispose = off
      }
    })
  } else {
    const ce = serviceOf(ctx, service)
    if (ce !== undefined && ce !== null && typeof ce.registerProvider === 'function') {
      dispose = ce.registerProvider(normalized)
    }
  }

  return () => {
    if (disposed) return
    disposed = true
    try { dispose?.() } catch { /* ignore */ }
  }
}

/**
 * Connect a pack to CE when available, otherwise run the kit setup flow.
 *
 * @param {object} ctx host plugin context (may have `get` / `inject`), optional
 * @param {object} pack declared by defineProviderPack
 * @param {object} [options]
 * @param {'auto'|'host'|'standalone'} [options.mode]
 * @param {object} [options.ports] ports for the standalone flow (exec, which, questioner, consentOf, rememberConsent, now, warn, baseEnv, toolDefinitions)
 * @param {object} [options.standalone] `{ flow }` to reuse an existing kit flow
 * @returns {{kind:'host'|'standalone', id:string, ensureReady:(root:string, agent?:object)=>object|undefined, setupStatus:(root:string)=>object|null, dispose:()=>Promise<void>|void, flow?:object}}
 */
export function connectProvider(ctx, pack, { mode = 'auto', ports = {}, standalone = {} } = {}) {
  const normalized = defineProviderPack(pack)
  if (mode !== 'standalone') {
    const ce = serviceOf(ctx)
    if (ce !== undefined && ce !== null && typeof ce.registerProvider === 'function') {
      const off = ce.registerProvider(normalized)
      return {
        kind: 'host',
        id: normalized.id,
        ensureReady: (root, agent) => (typeof ce.ensureReady === 'function' ? ce.ensureReady(normalized.id, root, agent) : undefined),
        setupStatus: root => (typeof ce.setupStatus === 'function' ? ce.setupStatus(normalized.id, root) : null),
        dispose: () => { try { off?.() } catch { /* ignore */ } },
      }
    }
    if (mode === 'host') {
      throw new Error(`contextEnhance service is not available; cannot register provider "${normalized.id}"`)
    }
  }
  return createStandaloneHandle(normalized, { ports, standalone })
}

/**
 * Build a standalone handle from the pack's lifecycle using a kit setup flow.
 * `ports` are the only outside-world surface; everything defaults to memory /
 * process implementations so a plugin can run in plain Node.
 */
export function createStandaloneHandle(pack, { ports = {}, standalone = {} } = {}) {
  const normalized = defineProviderPack(pack)
  const flow = standalone.flow ?? createSetupFlow({
    definitions: normalized.lifecycle === undefined ? {} : { [normalized.id]: normalized.lifecycle },
    definitionOf: () => normalized.lifecycle,
    idOf: () => normalized.id,
    exec: ports.exec ?? createExec().exec,
    which: ports.which,
    questioner: ports.questioner,
    consentOf: ports.consentOf,
    rememberConsent: ports.rememberConsent,
    now: ports.now,
    warn: ports.warn ?? (() => {}),
    baseEnv: ports.baseEnv ?? process.env,
    toolDefinitions: ports.toolDefinitions ?? {},
  })
  return {
    kind: 'standalone',
    id: normalized.id,
    flow,
    ensureReady: (root, agent) => flow.ensure(normalized, root, agent),
    setupStatus(root) {
      const key = rootKey(root)
      return flow.roots(normalized.id).find(entry => rootKey(entry.root) === key) ?? null
    },
    dispose: async () => { flow.shutdown() },
  }
}

/** Create the `contextEnhance` service object a host plugin exposes. */
export function createContextEnhanceService({ hub, version = 0 } = {}) {
  if (hub === undefined || hub === null) throw new TypeError('createContextEnhanceService requires a hub')
  return {
    version,
    hub,
    registerProvider: pack => hub.registerProvider(pack),
    unregisterProvider: id => hub.unregisterProvider(id),
    ensureReady: (providerId, root, agent) => hub.ensureReady(providerId, root, agent),
    setupStatus: (providerId, root) => hub.setupStatus(providerId, root),
    state: () => hub.state(),
  }
}
