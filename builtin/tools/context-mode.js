/**
 * Context Mode lifecycle: machine prerequisites only.
 *
 * It is a session-scoped provider with no project artifacts, no gate and no
 * project initialization. Declaring it through the same contract makes the
 * "only part of the lifecycle" case explicit: the orchestrator reports it as
 * needing no project setup instead of treating it as an error or skipping it
 * silently.
 */
import { defineToolLifecycle } from '@morning-start/dsh-context-enhance-sdk/contracts'

export const contextModeLifecycle = defineToolLifecycle({
  id: 'context-mode',
  title: 'Context Mode',
  machine: { requires: ['node', 'npx'] },
})
