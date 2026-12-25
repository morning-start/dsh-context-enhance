/**
 * Managed provider pack example: CE owns the MCP instance and skills.
 *
 * Conformance: `node scripts/conformance.mjs examples/provider-pack/managed.mjs`
 */
import { defineToolLifecycle } from '@morning-start/dsh-context-enhance-sdk/kit'
import { defineProviderPack } from '@morning-start/dsh-context-enhance-sdk/integration'

const lifecycle = defineToolLifecycle({
  id: 'managed-demo',
  title: 'Managed Demo',
  project: {
    gated: true,
    refreshMs: 60_000,
    revision: 1,
    probe: () => false,
    setup: async () => ({ state: 'ready' }),
  },
})

export const pack = defineProviderPack({
  id: 'managed-demo',
  manifest: {
    name: 'Managed Demo',
    description: 'A third-party managed pack that follows the public provider pack contract.',
    category: 'augment',
    risks: [],
  },
  lifecycle,
  runtime: {
    kind: 'managed',
    scope: 'project',
    mcp: { transport: 'stdio', command: 'managed-demo-mcp' },
  },
})

export default pack
