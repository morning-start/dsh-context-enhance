/**
 * Provider bootstrap runner: the DSH-facing wrapper over the kit setup flow.
 *
 * The generic single-flight state machine lives in
 * `src/kit/flows/setup-flow.js`; this wrapper adds only the DSH-facing wiring:
 *  - DSH `userQuestions` as the install-consent questioner;
 *  - provider lookup by `provider.lifecycle` (packs) or `provider.bootstrap`
 *    against the definitions the host bundle injects.
 * Definitions and host tool definitions are product content owned by the
 * bundle (root `builtin/`) and passed in by the composition root; the SDK ships
 * no built-in recipes.
 *
 * Kept as a compatibility module: `createBootstrap`, `rootKey`,
 * `normalizeExecResult` and `messageOf` are re-exported with the same shapes.
 */
import { createSetupFlow, messageOf, DEFAULT_REFRESH_MS } from '../kit/flows/setup-flow.js'
import { rootKey } from '../kit/infra/root.js'
import { normalizeExecResult } from '../kit/contracts/ports.js'
import { askInstallChoice } from './questions.js'

export { messageOf, rootKey, normalizeExecResult }

function definitionFor(definitions, id) {
  if (definitions === null || definitions === undefined || typeof id !== 'string') return undefined
  if (definitions instanceof Map) return definitions.get(id)
  if (Array.isArray(definitions)) return definitions.find(definition => definition?.id === id)
  if (Object.prototype.hasOwnProperty.call(definitions, id)) return definitions[id]
  return undefined
}

function resolveUserQuestions(getUserQuestions) {
  try {
    const value = typeof getUserQuestions === 'function' ? getUserQuestions() : getUserQuestions
    return value === null ? undefined : value
  } catch { return undefined }
}

/**
 * @param {object} [options]
 * @param {object|Map|Array} [options.definitions] lifecycle definitions keyed by id (injected by the bundle)
 * @param {object|Map|Array} [options.toolDefinitions] host tool definitions keyed by id (injected by the bundle)
 * @param {(spec: object) => Promise<object>} [options.exec] replaces the process executor (tests)
 * @param {(command: string, context: object) => string|undefined} [options.which] replaces PATH lookup (tests)
 * @param {object|(() => object|undefined)} [options.getUserQuestions] `ctx.userQuestions` or a getter
 * @param {(request: object) => Promise<object>} [options.questioner] kit questioner port (overrides getUserQuestions)
 * @param {(key: string) => boolean} [options.consentOf] remembered "always allow" answers
 * @param {(key: string) => Promise<void>|void} [options.rememberConsent] persist an "always allow"
 * @param {() => number} [options.now]
 * @param {(...args: unknown[]) => void} [options.warn]
 * @param {number} [options.refreshMs]
 * @param {object} [options.baseEnv]
 * @param {object} [options.tools] HostToolManager (defaults to a manager over
 *   the built-in host tools, sharing this runner's ports).
 */
export function createBootstrap(options = {}) {
  const {
    definitions = {},
    getUserQuestions,
    questioner,
    tools,
    toolDefinitions,
    ...rest
  } = options

  const ask = typeof questioner === 'function'
    ? questioner
    : request => askInstallChoice({ userQuestions: resolveUserQuestions(getUserQuestions), ...request })

  return createSetupFlow({
    definitions,
    definitionOf: subject => subject?.lifecycle ?? definitionFor(definitions, subject?.bootstrap),
    idOf: subject => subject?.id,
    questioner: ask,
    refreshMs: DEFAULT_REFRESH_MS,
    baseEnv: process.env,
    ...rest,
    ...(tools !== undefined && tools !== null
      ? { tools }
      : { toolDefinitions: toolDefinitions ?? {} }),
  })
}
