/**
 * DSH adapter for the generic host tool manager.
 *
 * The generic single-flight / serial-lane / consent / PATH-overlay manager
 * lives in the kit (`src/kit/flows/host-tools.js`). This wrapper supplies the
 * DSH `userQuestions` questioner; tool definitions are injected by the bundle
 * (root `builtin/`), keeping the historical
 * `createHostToolManager({ getUserQuestions, definitions, ... })` signature.
 */
import { createHostToolManager as createKitHostToolManager } from '../../kit/flows/host-tools.js'
import { askInstallChoice } from '../../bootstrap/questions.js'

function resolveUserQuestions(getUserQuestions) {
  try {
    const value = typeof getUserQuestions === 'function' ? getUserQuestions() : getUserQuestions
    return value === null ? undefined : value
  } catch { return undefined }
}

export function createHostToolManager(options = {}) {
  const { definitions = {}, getUserQuestions, questioner, ...rest } = options
  const ask = typeof questioner === 'function'
    ? questioner
    : request => askInstallChoice({ userQuestions: resolveUserQuestions(getUserQuestions), ...request })
  return createKitHostToolManager({ definitions, questioner: ask, ...rest })
}

export { createKitHostToolManager }
