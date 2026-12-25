/**
 * Compatibility entry for command helpers.
 * The implementation now lives in the independent kit (`src/kit/infra/shell.js`).
 */
export {
  IS_WINDOWS,
  envPath,
  whichSync,
  formatCommand,
  createExec,
} from '../kit/infra/shell.js'
export { normalizeExecResult } from '../kit/contracts/ports.js'
