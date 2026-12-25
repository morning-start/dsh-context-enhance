/**
 * Testing helpers for plugins built on the SDK: fake ports, scripted
 * questioners and in-memory / file KV stores. No host required.
 */
export {
  createFakePorts,
  createQueueQuestioner,
  unavailableQuestioner,
  createMemoryKv,
} from '../kit/testing.js'
export { createFileKv } from '../kit/infra/kv.js'
export { defineToolLifecycle, LIFECYCLE_OUTCOME_STATES, defineHostTool, HOST_TOOL_STATES } from '../kit/contracts/index.js'
export { checkProviderPack, runProviderPackConformance, assertProviderPackConformance } from './conformance.js'
