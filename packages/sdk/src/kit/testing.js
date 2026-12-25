/**
 * Kit testing helpers.
 *
 * These are the pieces a developer needs to test a lifecycle or flow without a
 * host: recording ports, a scripted questioner and the memory KV. They import
 * nothing outside the kit.
 */
import { createMemoryKv } from './infra/kv.js'

/**
 * Create a complete set of fake ports for `createSetupFlow` / `defineToolLifecycle`.
 *
 * @param {object} [overrides]
 * @param {(spec: object) => Promise<object>|object} [overrides.exec] exec behavior
 * @param {(command: string, context: object) => string|undefined} [overrides.which] PATH lookup behavior
 * @param {(request: object) => Promise<object>|object} [overrides.questioner] questioner behavior
 * @param {Iterable<string>} [overrides.consent] initially remembered consent keys
 * @param {() => number} [overrides.now] clock
 */
export function createFakePorts(overrides = {}) {
  const calls = { exec: [], which: [], questioner: [], rememberConsent: [] }
  const consent = new Set(overrides.consent ?? [])
  const ports = {
    calls,
    consent,
    async exec(spec) {
      calls.exec.push(spec)
      const handler = overrides.exec
      if (typeof handler === 'function') return await handler(spec)
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
    which(command, context) {
      calls.which.push({ command, context })
      return typeof overrides.which === 'function' ? overrides.which(command, context) : command
    },
    async questioner(request) {
      calls.questioner.push(request)
      if (typeof overrides.questioner === 'function') return await overrides.questioner(request)
      return { action: 'manual', unavailable: true }
    },
    consentOf(key) {
      return consent.has(key)
    },
    async rememberConsent(key) {
      calls.rememberConsent.push(key)
      consent.add(key)
    },
    now: typeof overrides.now === 'function' ? overrides.now : () => Date.now(),
    warn: typeof overrides.warn === 'function' ? overrides.warn : () => {},
  }
  return ports
}

/**
 * Build a questioner that answers from a queue of labels (for example
 * `['让 Agent 安装']`), then for actions-ready objects. Falls back to the last
 * entry when the queue is exhausted.
 */
export function createQueueQuestioner(answers = []) {
  const queue = [...answers]
  const asked = []
  return {
    asked,
    async questioner(request) {
      asked.push(request)
      const next = queue.length > 0 ? queue.shift() : queue[queue.length - 1]
      if (next === null || typeof next !== 'object') return { selected: [String(next ?? '')] }
      if (typeof next.action === 'string') return next
      if (Array.isArray(next.selected)) return next
      return { selected: next.label === undefined ? [] : [next.label] }
    },
  }
}

export { createMemoryKv }

/** Cover the common failure path: questioner missing → manual/unavailable. */
export const unavailableQuestioner = async () => ({ action: 'manual', unavailable: true })
