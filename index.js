/**
 * Context Enhance — one Host plugin that turns a data-driven catalog of
 * context-enrichment projects into MCP servers + skills, each switchable from
 * Settings.
 *
 * Shipped providers live in ./providers; adding another one needs no change to
 * this file (see docs/PROVIDERS.md). The selected providers are kept in the
 * plugin's volatile Config so flipping a switch updates the live registration
 * without remounting the plugin.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'
import { loadCatalog } from './src/host/catalog.js'
import { createHub, ROW_ID } from './src/host/hub.js'
import { registerHttpApi } from './src/host/http.js'

export const name = 'dsh-context-enhance'

/** The hub cannot provide either half without these registries. */
export const inject = ['skills', 'mcpManager']

/**
 * `enabled`: provider id -> on/off. `roots`: provider id -> working directory
 * for providers that need a repository root (Sidegraph launches one stdio MCP
 * server anchored to a directory). Both live in the profile's cordis patch.
 */
export const Config = Schema.object({
  enabled: Schema.dict(Schema.boolean()).default({}).volatile(),
  roots: Schema.dict(Schema.string()).default({}).volatile(),
})

export function apply(ctx, config) {
  const rootDir = fileURLToPath(new URL('./', import.meta.url))
  const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
  const catalog = loadCatalog(rootDir)
  const hub = createHub({
    ctx,
    config,
    providers: catalog.providers,
    problems: catalog.problems,
    version: pkg.version,
  })
  hub.start()
  registerHttpApi(ctx, hub)
}

export { ROW_ID }
