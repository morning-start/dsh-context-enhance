/**
 * Host runtime barrel: the pieces that turn a provider catalog into live MCP
 * instances, skills and tool pipelines on a host such as DSH. Embedders that
 * need the runtime directly can import this subpath; plugins that only want
 * the reusable flows should import `./kit` (or `./integration`) instead.
 */
export {
  createHub,
  ROW_ID,
  HubError,
  LIMIT_SPECS,
} from './hub.js'
export { createEnhanceHost } from './host.js'
export { ErrorCodes, ErrorStatus, isErrorCode, isHubError, toFailure, failureBody } from './errors.js'
export { limitsOf, validateLimits } from './limits.js'
export { loadCatalog, PROVIDER_ID_PATTERN, SERVER_NAME_PATTERN, SKILL_NAME_PATTERN } from './catalog.js'
export { buildSkillRegistration } from './skills.js'
export { registerHttpApi, handleApiRequest, API_PREFIX } from './http.js'
export { registerCommands, createEnhanceCommand, parseEnhanceCommand, helpText } from './commands.js'
export { createLifecycleService } from './lifecycle/service.js'
export { defaultScopeDefinitions, scopeIds, resolveScope } from './scopes/index.js'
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
} from './bootstrap/index.js'
export { parseFrontmatter } from './frontmatter.js'
export { categoryIds, riskIds, categoryView, riskView } from './taxonomy.js'
