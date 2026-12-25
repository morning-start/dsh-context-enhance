/**
 * Built-in reference provider pack.
 *
 * This folder is product content owned by the root bundle: the lifecycles of
 * CodeGraph / Serena / Sidegraph / Context Mode, the host tools they install
 * (uv, Graphify, the CodeGraph CLI, git/Node/npx) and the built-in DSH tool
 * pipeline adapters. It is deliberately outside the SDK package: the SDK has no
 * built-in recipes, and the root bundle injects these objects into the runtime
 * through `createEnhanceHost` (`lifecycleOf`, `definitions`, `toolDefinitions`,
 * `pipelines`, `runHook`).
 *
 * The catalog directories under `providers/` are the data side of this pack.
 * Built-in providers still go through the public `defineProviderPack ->
 * hub.registerProvider` path, same as third-party packs.
 */
export { toolLifecycles, bootstrapDefinitions, bootstrapIds, toolLifecycleOf } from './tools/index.js'
export { hostToolDefinitions, hostToolOf, CODEGRAPH_VERSION, uvCandidateBinDirs, NODE_MIN_VERSION } from './machine/index.js'
export { REFRESH_MS, GRAPHIFY_VERSION, ensureGitignoreEntry } from './tools/shared.js'
export { toolPipelines, toolPipelineIds, getToolPipeline, runContextModeHook, CONTEXT_MODE_HOOK_ARGS } from './pipelines/index.js'
export { messageOf as bootstrapMessageOf } from './tools/shared.js'
