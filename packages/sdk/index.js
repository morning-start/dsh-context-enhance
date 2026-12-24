/**
 * `@morning-start/dsh-context-enhance-sdk`
 *
 * The host-side provider runtime used by the `@morning-start/dsh-context-enhance`
 * DSH bundle: catalog loading, the hub and its loading strategies, provider
 * auto-initialization, DSH tool pipelines and the settings HTTP API.
 *
 * The root bundle depends on this package (`workspace:^` in the repo). The
 * subpath exports below keep the runtime split into catalog / hub / scopes /
 * pipelines / bootstrap for this repository's tests and scripts, and for any
 * host that wants to embed the provider runtime directly.
 */
export { loadCatalog, PROVIDER_ID_PATTERN, SERVER_NAME_PATTERN, SKILL_NAME_PATTERN } from './src/catalog.js'
export { buildSkillRegistration } from './src/skills.js'
export { createHub, ROW_ID, HubError, LIMIT_SPECS } from './src/hub.js'
export { registerHttpApi, handleApiRequest, API_PREFIX } from './src/http.js'
export { registerCommands, createEnhanceCommand, parseEnhanceCommand, helpText } from './src/commands.js'
export { defineToolLifecycle, defineHostTool, normalizeProbeResult, assertLifecycleOutcome } from './src/lifecycle/contract.js'
export { createLifecycleService } from './src/lifecycle/service.js'
export { toolLifecycles, toolLifecycleOf } from './src/lifecycle/tools/index.js'
export { createHostToolManager } from './src/lifecycle/machine/manager.js'
export { hostToolDefinitions, hostToolOf } from './src/lifecycle/machine/index.js'
export { providerRootFor } from './src/scopes/root.js'
export { defaultScopeDefinitions, scopeIds, resolveScope } from './src/scopes/index.js'
export {
  createBootstrap,
  rootKey,
  normalizeExecResult,
  bootstrapDefinitions,
  bootstrapIds,
  ensureGitignoreEntry,
  REFRESH_MS,
  GRAPHIFY_VERSION,
  INSTALL_CHOICES,
  askInstallChoice,
  buildInstallQuestion,
  createExec,
  whichSync,
  formatCommand,
} from './src/bootstrap/index.js'
