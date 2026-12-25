/**
 * DSH adapter: `ctx.userQuestions` -> kit questioner port.
 *
 * The kit's `askInstallChoice` builds the question item and calls the port with
 * `{ agent, signal, question }`; this adapter forwards the item to DSH's native
 * question service and normalizes the answer to `{ selected, custom? }`.
 *
 * Missing service / non-live agent falls back to `manual` (unavailable), which
 * the kit maps to the `needs-install` state (the install command stays visible).
 */
export function createUserQuestioner(resolveService) {
  return async function questioner({ agent, signal, question } = {}) {
    let service
    try {
      service = typeof resolveService === 'function' ? resolveService() : resolveService
    } catch { service = undefined }
    if (service === undefined || service === null || typeof service.ask !== 'function' || agent === undefined || agent === null) {
      return { action: 'manual', unavailable: true }
    }
    const answer = await service.ask({ agent, signal, questions: [question] })
    const items = Array.isArray(answer?.answers) ? answer.answers : []
    const reply = items.find(entry => entry?.id === question?.id) ?? items[0]
    const selected = Array.isArray(reply?.selected) ? reply.selected.map(String) : []
    const custom = typeof reply?.custom === 'string' && reply.custom.trim() !== '' ? reply.custom.trim() : undefined
    return custom === undefined ? { selected } : { selected, custom }
  }
}
