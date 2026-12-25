/**
 * Built-in tool lifecycles, keyed by the manifest's `bootstrap` id (project
 * setup) or provider id (runtime-only tools).
 *
 * `bootstrapDefinitions` contains only tools that have a project stage; that is
 * the set a provider may name in `provider.json`'s `bootstrap` field and the
 * default definition table for the bootstrap runner.
 */
import { codegraphLifecycle } from './codegraph.js'
import { contextModeLifecycle } from './context-mode.js'
import { semgrepLifecycle } from './semgrep.js'
import { serenaLifecycle } from './serena.js'
import { sidegraphLifecycle } from './sidegraph.js'

/** Every tool lifecycle that ships with the SDK. */
export const toolLifecycles = Object.freeze({
  codegraph: codegraphLifecycle,
  serena: serenaLifecycle,
  sidegraph: sidegraphLifecycle,
  'context-mode': contextModeLifecycle,
  semgrep: semgrepLifecycle,
})

/** Tools with a project stage (allowed values of `provider.bootstrap`). */
export const bootstrapDefinitions = Object.freeze({
  codegraph: codegraphLifecycle,
  serena: serenaLifecycle,
  sidegraph: sidegraphLifecycle,
})

export const bootstrapIds = Object.freeze(Object.keys(bootstrapDefinitions))

/**
 * The lifecycle a provider participates in, if any: its declared `bootstrap`
 * recipe first, otherwise the lifecycle registered under the provider id (for
 * runtime-only tools such as Context Mode).
 */
export function toolLifecycleOf(provider) {
  if (provider === null || provider === undefined || typeof provider !== 'object') return undefined
  if (typeof provider.bootstrap === 'string' && provider.bootstrap !== '') {
    return bootstrapDefinitions[provider.bootstrap]
  }
  return toolLifecycles[provider.id]
}
