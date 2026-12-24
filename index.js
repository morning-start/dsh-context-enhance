/**
 * Context Enhance — one Host plugin that turns a data-driven catalog of
 * context-enrichment projects into MCP servers + skills, each switchable from
 * Settings.
 *
 * Shipped providers live in ./providers; adding another one needs no change to
 * this file (see docs/PROVIDERS.md). The selected providers are kept in the
 * plugin's volatile Config so flipping a switch updates live registrations
 * without remounting the plugin. Loading is lazy: a provider starts only when
 * a session takes a model turn, according to its scope's loading strategy.
 *
 * This package is the DSH bundle: the Host entry, the web settings page
 * (`client.js`), the provider catalog and its skills. The host-side runtime
 * lives in the workspace SDK package `@morning-start/dsh-context-enhance-sdk`
 * (`packages/sdk`), declared as a `workspace:^` dependency.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'
import { createScope } from '@deepseek-ai/dsh-scope'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { loadCatalog, createHub, ROW_ID, registerHttpApi, createBootstrap, registerCommands } from '@morning-start/dsh-context-enhance-sdk'

export const name = 'dsh-context-enhance'

/** The hub cannot register either half (or scope them per agent) without these registries. */
export const inject = ['skills', 'mcpManager', 'tools']

/**
 * `enabled`: provider id -> on/off, persisted in the profile's cordis patch.
 * The numeric keys tune the tool pipeline and idle reclamation; they are
 * volatile too so the Settings page can change them without a reload.
 */
export const Config = Schema.object({
  enabled: Schema.dict(Schema.boolean()).default({}).volatile(),
  // Remembered "always let the Agent install" answers, keyed by tool
  // (graphify, uv, codegraph-cli). Provider-owned steps need no consent.
  installConsent: Schema.dict(Schema.boolean()).default({}).volatile(),
  readDenyBytes: Schema.number().min(1024).max(1048576).default(16 * 1024).volatile(),
  replaceTriggerBytes: Schema.number().min(256).max(1048576).default(4 * 1024).volatile(),
  idleTtlMinutes: Schema.number().min(1).max(1440).default(5).volatile(),
})

/**
 * Durable setup ledger: which recipe (revision + pins) produced a provider's
 * project artifacts at a root. Small sidecar data, never session content.
 */
// storage-domain validates records with zod (its own Config stays schemastery).
const setupRecordSchema = z.object({
  providerId: z.string(),
  root: z.string(),
  definitionRevision: z.string(),
  pins: z.record(z.string(), z.string()).default({}),
  state: z.string(),
  readyAt: z.number().default(0),
  checkedAt: z.number().default(0),
  message: z.string().default(''),
  command: z.string().default(''),
  lastError: z.string().default(''),
  warning: z.string().default(''),
})

export const SETUP_DOMAIN = defineDomain({
  name: 'context_enhance_state',
  version: 1,
  tables: { setups: domainTable(setupRecordSchema) },
})

export function apply(ctx, config) {
  const rootDir = fileURLToPath(new URL('./', import.meta.url))
  const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
  const catalog = loadCatalog(rootDir)
  const readRef = value => value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
  const rememberedConsent = new Set()
  const consentOf = key => rememberedConsent.has(key) || readRef(config.installConsent)?.[key] === true
  const rememberConsent = async key => {
    rememberedConsent.add(key)
    try {
      const settings = ctx.get('settings')
      if (settings !== undefined && settings !== null && typeof settings.update === 'function') {
        await settings.update(ROW_ID, { installConsent: { [key]: true } })
      }
    } catch { /* the in-memory consent still holds for this process */ }
  }
  const bootstrap = createBootstrap({
    getUserQuestions: () => {
      try { return ctx.get('userQuestions') } catch { return undefined }
    },
    consentOf,
    rememberConsent,
    warn: (...args) => { try { ctx.logger?.warn?.(...args) } catch { /* ignore */ } },
  })
  const hub = createHub({
    ctx,
    config,
    providers: catalog.providers,
    problems: catalog.problems,
    version: pkg.version,
    createScope,
    bootstrap,
    setupDomain: SETUP_DOMAIN,
  })
  hub.start()
  registerHttpApi(ctx, hub)
  // Optional: no command registry on headless hosts, the plugin still works.
  registerCommands(ctx, hub)
}

export { ROW_ID }
