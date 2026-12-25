/**
 * Machine-checkable closed sets of the SDK contract surface.
 *
 * The single source for every closed set is the module that owns it:
 *  - error codes + default HTTP status: `errors.js`
 *  - lifecycle outcome states: `kit/contracts/lifecycle.js`
 *  - host tool states: `kit/contracts/host-tool.js`
 *  - install actions: `kit/infra/questions.js`
 *
 * `scripts/closed-set.mjs --write` regenerates `contracts/closed-set.json`;
 * `--check` (and the drift test) fails when the generated file is stale.
 * Contract changes ship with the SDK package semver; there is no separate
 * contract-version constant.
 */
import { ErrorCodes, ErrorStatus } from './errors.js'
import { LIFECYCLE_OUTCOME_STATES } from './kit/contracts/lifecycle.js'
import { HOST_TOOL_STATES } from './kit/contracts/host-tool.js'
import { INSTALL_ACTION } from './kit/infra/questions.js'

export function buildClosedSet() {
  return {
    errors: Object.keys(ErrorCodes)
      .sort()
      .map(code => ({ code, status: ErrorStatus[code] })),
    lifecycleOutcomes: [...LIFECYCLE_OUTCOME_STATES],
    hostToolStates: [...HOST_TOOL_STATES],
    installActions: Object.values(INSTALL_ACTION).sort(),
  }
}
