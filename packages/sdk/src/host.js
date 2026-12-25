/**
 * Host composition root for the Context Enhance bundle.
 *
 * Wires the pieces the DSH Host entry used to assemble by hand:
 *  - consent persistence (`installConsent` in the plugin Config + settings.update);
 *  - the bootstrap runner (DSH `userQuestions` + built-in definitions);
 *  - the hub, with every catalog provider wrapped through the public
 *    `defineProviderPack -> hub.registerProvider` path;
 *  - the `contextEnhance` integration service.
 *
 * The host entry (`index.js` in the root bundle) keeps only the DSH specifics:
 * Config schema, DSH peer imports (`createScope`, `defineDomain`) and passing
 * `ctx` / `config` / the loaded catalog. The caller decides whether to call
 * `hub.start()` and how to expose the service.
 */
import { createHub, ROW_ID } from './hub.js'
import { createBootstrap } from './bootstrap/runner.js'
import { defineProviderPack } from './integration/provider-pack.js'
import { createContextEnhanceService } from './integration/connect.js'

function readRef(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

/**
 * @param {object} options
 * @param {object} options.ctx Host plugin context.
 * @param {object} options.config Plugin Config (volatile refs or plain values).
 * @param {{ providers?: Array<object>, problems?: Array<object> }} options.catalog Result of `loadCatalog(rootDir)`.
 * @param {Function} options.createScope `createScope` from the DSH host.
 * @param {object} [options.setupDomain] DSH storage-domain spec for the setup ledger.
 * @param {string} [options.version] Bundle version.
 * @param {object|Map|Array} [options.definitions] bootstrap lifecycle definitions (product content injected by the bundle).
 * @param {object|Map|Array} [options.toolDefinitions] host tool definitions (product content injected by the bundle).
 * @param {(provider: object) => object|undefined} [options.lifecycleOf] Built-in lifecycle resolver (tests / custom packs).
 * @param {Array<object>|Map<string, object>} [options.pipelines] Tool-pipeline adapters injected by the bundle.
 * @param {Function} [options.runHook] Pipeline hook runner injected by the bundle.
 */
export function createEnhanceHost({
  ctx,
  config,
  catalog,
  createScope,
  setupDomain,
  version = '0.0.0',
  definitions = {},
  toolDefinitions = {},
  lifecycleOf = provider => provider?.lifecycle,
  pipelines = [],
  runHook,
} = {}) {
  if (ctx === null || typeof ctx !== 'object') throw new TypeError('createEnhanceHost requires a host ctx')
  const providers = Array.isArray(catalog?.providers) ? catalog.providers : []
  const problems = Array.isArray(catalog?.problems) ? catalog.problems : []
  const rememberedConsent = new Set()
  const consentOf = key => rememberedConsent.has(key) || readRef(config?.installConsent)?.[key] === true
  const warn = (...args) => {
    try { ctx.logger?.warn?.(...args) } catch { /* logging must never break a toggle */ }
  }
  const rememberConsent = async key => {
    rememberedConsent.add(key)
    try {
      const settings = typeof ctx.get === 'function' ? ctx.get('settings') : undefined
      if (settings !== undefined && settings !== null && typeof settings.update === 'function') {
        await settings.update(ROW_ID, { installConsent: { [key]: true } })
      }
    } catch { /* the in-memory consent still holds for this process */ }
  }
  const bootstrap = createBootstrap({
    definitions,
    toolDefinitions,
    getUserQuestions: () => {
      try { return typeof ctx.get === 'function' ? ctx.get('userQuestions') : undefined } catch { return undefined }
    },
    consentOf,
    rememberConsent,
    warn,
  })
  const hub = createHub({
    ctx,
    config,
    providers: [],
    problems,
    version,
    createScope,
    bootstrap,
    setupDomain,
    pipelines,
    ...(runHook === undefined ? {} : { runHook }),
  })
  for (const provider of providers) {
    const lifecycle = typeof lifecycleOf === 'function' ? lifecycleOf(provider) : undefined
    hub.registerProvider(defineProviderPack({
      id: provider.id,
      manifest: provider,
      ...(lifecycle === undefined ? {} : { lifecycle }),
      runtime: {
        kind: 'managed',
        scope: provider.scope,
        ...(provider.mcp === undefined ? {} : { mcp: provider.mcp }),
      },
    }))
  }
  const service = createContextEnhanceService({ hub, version })
  return { hub, bootstrap, service, providers }
}
