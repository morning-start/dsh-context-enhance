/**
 * Semgrep lifecycle: machine prerequisite only.
 *
 * The provider scans files inside the project root; uvx downloads the pinned
 * semgrep package on first use. There is no project artifact to create or
 * probe, so only the `uv` machine prerequisite is declared.
 */
import { defineToolLifecycle } from '@morning-start/dsh-context-enhance-sdk/contracts'

export const semgrepLifecycle = defineToolLifecycle({
  id: 'semgrep',
  title: 'Semgrep',
  machine: { requires: ['uv'] },
})
