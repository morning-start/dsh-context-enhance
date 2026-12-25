/**
 * Compatibility entry for the tool lifecycle contract.
 * The implementation now lives in the independent kit (`src/kit/contracts`).
 */
export {
  defineToolLifecycle,
  isToolLifecycle,
  defineHostTool,
  isHostTool,
  normalizeProbeResult,
  assertLifecycleOutcome,
  LIFECYCLE_ID_PATTERN,
  LIFECYCLE_OUTCOME_STATES,
} from '../kit/contracts/index.js'
