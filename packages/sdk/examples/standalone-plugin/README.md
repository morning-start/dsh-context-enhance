# Standalone plugin example

This folder uses only the SDK's independent half (`@morning-start/dsh-context-enhance-sdk/kit`).
It runs in a plain Node process: no DSH, no `dsh-context-enhance` bundle, no host
services.

```sh
node examples/standalone-plugin/demo.mjs
```

The lifecycle is the same shape a Context Enhance provider pack declares
(`defineToolLifecycle`). To also participate in a running Context Enhance host:

```js
import { defineProviderPack, connectProvider } from '@morning-start/dsh-context-enhance-sdk/integration'

const pack = defineProviderPack({
  id: 'my-tool',
  manifest: { name: 'My Tool', description: 'Writes .my-tool/index.json for a project.' },
  lifecycle: myLifecycle,
  runtime: { kind: 'managed', scope: 'project', mcp: { transport: 'stdio', command: 'my-tool-mcp' } },
})

const handle = connectProvider(ctx, pack) // CE host present -> registered; absent -> standalone flows
const gate = handle.ensureReady(root, agent)
await gate.settled
```

See `docs/SDK.md` at the repository root for the full contract, layering and
rules.
