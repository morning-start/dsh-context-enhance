/**
 * Built-in DSH tool-pipeline adapters (product content).
 *
 * A provider manifest selects one by `toolPipeline`; the adapters are injected
 * into the SDK runtime by the root bundle, so the SDK package contains no
 * provider-specific pipeline.
 */
import { contextModePipeline } from './context-mode.js'
import { runContextModeHook, CONTEXT_MODE_HOOK_ARGS } from './context-mode-hooks.js'

const pipelines = new Map([
  [contextModePipeline.id, contextModePipeline],
])

export const toolPipelines = Object.freeze([...pipelines.values()])

export const toolPipelineIds = [...pipelines.keys()]

export function getToolPipeline(id) {
  return pipelines.get(id)
}

export { runContextModeHook, CONTEXT_MODE_HOOK_ARGS }
