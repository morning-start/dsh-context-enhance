/**
 * External provider pack example: the plugin keeps its own runtime/MCP and CE
 * only tracks its setup state and exposes `ensureReady` / `setupStatus`.
 *
 * Conformance: `node scripts/conformance.mjs examples/provider-pack/external.mjs`
 */
import { defineToolLifecycle } from '@morning-start/dsh-context-enhance-sdk/kit'
import { defineProviderPack } from '@morning-start/dsh-context-enhance-sdk/integration'

const lifecycle = defineToolLifecycle({
  id: 'external-demo',
  title: 'External Demo',
  project: {
    refreshMs: 60_000,
    revision: 1,
    probe: () => false,
    setup: async () => ({ state: 'needs-install' }),
  },
})

export const pack = defineProviderPack({
  id: 'external-demo',
  manifest: {
    name: 'External Demo',
    description: 'A third-party external pack with its own runtime.',
    category: 'augment',
    risks: [],
  },
  lifecycle,
  runtime: {
    kind: 'external',
    scope: 'project',
  },
})

export default pack
