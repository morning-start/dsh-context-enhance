/**
 * Registry of DSH tool-pipeline adapters.
 *
 * A provider manifest selects one by id through `toolPipeline`; the adapter
 * code ships with this plugin (never loaded from provider data).
 */
import { contextModePipeline } from './context-mode.js'

const pipelines = new Map([
  [contextModePipeline.id, contextModePipeline],
])

export const toolPipelineIds = [...pipelines.keys()]

export function getToolPipeline(id) {
  return pipelines.get(id)
}
