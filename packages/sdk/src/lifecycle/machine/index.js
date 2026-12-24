/**
 * Built-in host tool definitions, keyed by the ids tool lifecycles name in
 * `machine.requires`.
 */
import { codegraphCliTool, CODEGRAPH_VERSION } from './codegraph-cli.js'
import { graphifyTool } from './graphify.js'
import { gitTool, nodeTool, npxTool } from './runtime.js'
import { uvTool } from './uv.js'

export const hostToolDefinitions = Object.freeze({
  uv: uvTool,
  'codegraph-cli': codegraphCliTool,
  graphify: graphifyTool,
  git: gitTool,
  node: nodeTool,
  npx: npxTool,
})

export function hostToolOf(key) {
  return hostToolDefinitions[key]
}

export { CODEGRAPH_VERSION }
export { uvCandidateBinDirs } from './uv.js'
export { NODE_MIN_VERSION } from './runtime.js'
