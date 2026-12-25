/**
 * Provider pack with a machine prerequisite: the pack brings its own host tool
 * definition (`hostTools`) instead of relying on the host's built-in table, and
 * the lifecycle requires it before provisioning the project.
 *
 * Static conformance: node scripts/conformance.mjs examples/provider-pack/tool-dependency.mjs
 * Behavioral run:     node scripts/conformance.mjs examples/provider-pack/tool-dependency.mjs --run
 */
import { defineToolLifecycle, defineHostTool } from '@morning-start/dsh-context-enhance-sdk/kit'
import { defineProviderPack } from '@morning-start/dsh-context-enhance-sdk/integration'

export const toolDefinitions = {
  'tool-dependency-demo-cli': defineHostTool({
    id: 'tool-dependency-demo-cli',
    title: 'Tool Dependency Demo CLI',
    managed: false, // probe only: the person installs it; no automatic installer
    probe: ctx => ctx.which('tool-dependency-demo-cli') !== undefined,
  }),
}

const lifecycle = defineToolLifecycle({
  id: 'tool-dependency-demo',
  title: 'Tool Dependency Demo',
  machine: { requires: ['tool-dependency-demo-cli'] },
  project: {
    gated: true,
    revision: 1,
    probe: () => false,
    async setup(ctx) {
      const tool = await ctx.requireTool('tool-dependency-demo-cli')
      return tool.ok === true
        ? { state: 'ready' }
        : { state: 'needs-install', message: 'tool-dependency-demo-cli is not available' }
    },
  },
})

export const pack = defineProviderPack({
  id: 'tool-dependency-demo',
  manifest: {
    name: 'Tool Dependency Demo',
    description: 'A managed pack that declares a machine prerequisite it also owns.',
    category: 'augment',
    risks: [],
  },
  lifecycle,
  hostTools: toolDefinitions,
  runtime: {
    kind: 'managed',
    scope: 'project',
    mcp: { transport: 'stdio', command: 'tool-dependency-demo-mcp' },
  },
})

export default pack
