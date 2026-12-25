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
 * (`client.js`), the provider catalog and its skills. The host-side runtime and
 * the SDK live in the workspace package `@morning-start/dsh-context-enhance-sdk`
 * (`packages/sdk`), declared as a `workspace:^` dependency.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'
import { createScope } from '@deepseek-ai/dsh-scope'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import {
  loadCatalog,
  ROW_ID,
  registerHttpApi,
  registerCommands,
  createEnhanceHost,
  LIMIT_SPECS,
} from '@morning-start/dsh-context-enhance-sdk'
import { toolLifecycleOf, bootstrapDefinitions, hostToolDefinitions, toolPipelines, runContextModeHook } from './builtin/index.js'

export const name = 'dsh-context-enhance'

/** The hub cannot register either half (or scope them per agent) without these registries. */
export const inject = ['skills', 'mcpManager', 'tools']

/**
 * `enabled`: provider id -> on/off, persisted in the profile's cordis patch.
 * The numeric keys tune the tool pipeline and idle reclamation; their bounds
 * and defaults come from the SDK's LIMIT_SPECS (single source with the hub
 * state and the HTTP API).
 */
const limitFields = Object.fromEntries(
  Object.entries(LIMIT_SPECS).map(([key, spec]) => [
    key,
    Schema.number().min(spec.min).max(spec.max).default(spec.default).volatile(),
  ]),
)

export const Config = Schema.object({
  enabled: Schema.dict(Schema.boolean()).default({}).volatile(),
  // Remembered "always let the Agent install" answers, keyed by tool
  // (graphify, uv, codegraph-cli). Provider-owned steps need no consent.
  installConsent: Schema.dict(Schema.boolean()).default({}).volatile(),
  ...limitFields,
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
  const { hub, service } = createEnhanceHost({
    ctx,
    config,
    catalog,
    createScope,
    setupDomain: SETUP_DOMAIN,
    version: pkg.version,
    lifecycleOf: toolLifecycleOf,
    definitions: bootstrapDefinitions,
    toolDefinitions: hostToolDefinitions,
    pipelines: toolPipelines,
    runHook: runContextModeHook,
  })
  hub.start()
  // Expose the integration service for other plugins:
  //   ctx.inject(['contextEnhance'], ce => ce.registerProvider(pack))
  if (typeof ctx.provide === 'function') {
    try {
      ctx.provide('contextEnhance', service)
    } catch (error) {
      try { ctx.logger?.warn?.(`[context-enhance] could not expose contextEnhance service: ${error instanceof Error ? error.message : String(error)}`) } catch { /* ignore */ }
    }
  }
  registerHttpApi(ctx, hub)
  // Optional: no command registry on headless hosts, the plugin still works.
  registerCommands(ctx, hub)
}

export { ROW_ID }
