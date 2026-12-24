/**
 * Provider auto-initialization recipes (historical module).
 *
 * Each tool now implements only its own lifecycle stages under
 * `src/lifecycle/tools/` and declares them through `defineToolLifecycle`.
 * This module keeps the names the bootstrap runner, catalog and tests have
 * always imported; new code should import from `src/lifecycle/` directly.
 */
export {
  bootstrapDefinitions,
  bootstrapIds,
  toolLifecycles,
  toolLifecycleOf,
} from '../lifecycle/tools/index.js'
export {
  REFRESH_MS,
  GRAPHIFY_VERSION,
  ensureGitignoreEntry,
  messageOf as bootstrapMessageOf,
} from '../lifecycle/tools/shared.js'
