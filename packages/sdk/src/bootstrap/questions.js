/**
 * DSH adapter for install consent questions.
 *
 * The generic question building / answer mapping lives in the kit
 * (`src/kit/infra/questions.js`). This module only bridges DSH's native
 * `userQuestions` service into the kit's questioner port, so existing
 * `askInstallChoice({ userQuestions, agent, signal, ...question })` callers keep
 * working unchanged.
 */
import { INSTALL_CHOICES, buildInstallQuestion, askInstallChoice as askKitInstallChoice } from '../kit/infra/questions.js'
import { createUserQuestioner } from '../dsh/user-questions.js'

export { INSTALL_CHOICES, buildInstallQuestion }

/**
 * @returns {Promise<{ action: 'agent'|'manual'|'skip', remember?: boolean, custom?: string, unavailable?: boolean, error?: string }>}
 */
export async function askInstallChoice({ userQuestions, agent, signal, choices, ...question } = {}) {
  const questioner = createUserQuestioner(userQuestions)
  return await askKitInstallChoice({ questioner, agent, signal, choices, ...question })
}
