/**
 * Standalone plugin example — uses only the independent kit.
 *
 * No DSH, no Context Enhance runtime, no third-party dependency: the lifecycle
 * is declared with the same `defineToolLifecycle`/`createSetupFlow` contract a
 * Context Enhance provider pack uses. The same lifecycle can later be wrapped
 * in `defineProviderPack` and registered with CE (`see ../index.js`).
 *
 * Run `node examples/standalone-plugin/demo.mjs` from packages/sdk to try it.
 */
import { mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  defineToolLifecycle,
  createSetupFlow,
  createExec,
  createMemoryKv,
} from '@morning-start/dsh-context-enhance-sdk/kit'

export const myLifecycle = defineToolLifecycle({
  id: 'my-tool',
  title: 'My Tool',
  project: {
    gated: true,
    refreshMs: 60_000,
    revision: 1,
    probe({ root }) {
      return existsSync(join(root, '.my-tool', 'index.json'))
    },
    async setup(ctx) {
      ctx.step('creating .my-tool/index.json')
      mkdirSync(join(ctx.root, '.my-tool'), { recursive: true })
      writeFileSync(join(ctx.root, '.my-tool', 'index.json'), `${JSON.stringify({ root: ctx.root })}\n`, 'utf8')
      ctx.log('my-tool index written')
      return { state: 'ready' }
    },
  },
})

/**
 * Create a standalone setup flow for the tool. Every outside-world effect goes
 * through injected ports; the defaults are usable in plain Node.
 */
export function createMyTool({ ports = {}, store = createMemoryKv() } = {}) {
  const flow = createSetupFlow({
    definitions: { [myLifecycle.id]: myLifecycle },
    exec: ports.exec ?? createExec().exec,
    which: ports.which,
    questioner: ports.questioner,
    consentOf: ports.consentOf,
    rememberConsent: ports.rememberConsent,
    now: ports.now,
    warn: ports.warn,
    toolDefinitions: ports.toolDefinitions ?? {},
  })
  return {
    lifecycle: myLifecycle,
    flow,
    /** Await `gate.settled === 'ready'` before your own MCP server starts. */
    ensureReady: (root, agent) => flow.ensure({ id: myLifecycle.id, lifecycle: myLifecycle }, root, agent),
    setupStatus: root => flow.roots(myLifecycle.id).find(entry => entry.root === root) ?? null,
    dispose: async () => { flow.shutdown() },
  }
}
