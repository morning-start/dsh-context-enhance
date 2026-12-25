/**
 * `@morning-start/dsh-context-enhance-sdk`
 *
 * Context Enhance SDK. Public surface is split by subpath:
 *
 *   ./kit          independent half: contracts, ports, infra, flows, testing.
 *                  Plain Node, no DSH / Context Enhance runtime imports.
 *   ./integration  provider-pack contract + connect / register handshake.
 *   ./dsh          adapters for DSH services (storageDomain, userQuestions).
 *   ./testing      fake ports / questioners for tests.
 *   ./runtime      the host runtime (hub, scopes, lifecycle service, http,
 *                  commands, pipelines, catalog, skills), re-exported here for
 *                  embedding.
 *   .              stable compatibility surface (the historical exports plus
 *                  the integration service helpers).
 *
 * Historical subpath exports (`./hub`, `./catalog`, `./lifecycle`, ...) remain
 * available and point at the runtime modules under `src/`.
 */
export { loadCatalog, PROVIDER_ID_PATTERN, SERVER_NAME_PATTERN, SKILL_NAME_PATTERN } from './src/catalog.js'
export { buildSkillRegistration } from './src/skills.js'
export { createHub, ROW_ID, HubError, LIMIT_SPECS } from './src/hub.js'
export { ErrorCodes, ErrorStatus, isErrorCode, isHubError, toFailure, failureBody } from './src/errors.js'
export { limitsOf, validateLimits } from './src/limits.js'
export { createEnhanceHost } from './src/host.js'
export { registerHttpApi, handleApiRequest, API_PREFIX } from './src/http.js'
export { registerCommands, createEnhanceCommand, parseEnhanceCommand, helpText } from './src/commands.js'
export { defineToolLifecycle, isToolLifecycle, defineHostTool, isHostTool, normalizeProbeResult, assertLifecycleOutcome } from './src/lifecycle/contract.js'
export { createLifecycleService } from './src/lifecycle/service.js'
export { createHostToolManager } from './src/lifecycle/machine/manager.js'
export { providerRootFor } from './src/scopes/root.js'
export { defaultScopeDefinitions, scopeIds, resolveScope } from './src/scopes/index.js'
export {
  createBootstrap,
  rootKey,
  normalizeExecResult,
  INSTALL_CHOICES,
  askInstallChoice,
  buildInstallQuestion,
  createExec,
  whichSync,
  formatCommand,
} from './src/bootstrap/index.js'
export {
  defineProviderPack,
  isProviderPack,
  packToProvider,
  validateProviderPack,
  connectProvider,
  createStandaloneHandle,
  createContextEnhanceService,
  registerProviderOn,
  CONTEXT_ENHANCE_SERVICE,
} from './src/integration/index.js'
