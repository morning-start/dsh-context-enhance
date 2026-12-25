/**
 * `@morning-start/dsh-context-enhance-sdk/kit` — the independent half.
 *
 * Contracts, ports, infrastructure and reusable flows that run in plain Node:
 * no DSH, no Context Enhance runtime, no third-party dependencies. Everything
 * outside the kit is reached through injected ports.
 */
export { defineToolLifecycle, isToolLifecycle, LIFECYCLE_OUTCOME_STATES, defineHostTool, isHostTool, HOST_TOOL_STATES, normalizeProbeResult, assertLifecycleOutcome, normalizeExecResult, createNoopLogger, defineKvStore, defineExecPort, defineWhichPort, defineQuestioner, errorMessage, createResult, createStep } from './contracts/index.js'
export { createExec, whichSync, formatCommand, envPath, rootKey, createMemoryKv, createFileKv, askInstallChoice, buildInstallQuestion, INSTALL_CHOICES, INSTALL_ACTION } from './infra/index.js'
export { createSetupFlow, DEFAULT_REFRESH_MS, messageOf } from './flows/setup-flow.js'
export { createHostToolManager } from './flows/host-tools.js'
export { createSetupLedger } from './flows/ledger.js'
export { createFakePorts, createQueueQuestioner } from './testing.js'
