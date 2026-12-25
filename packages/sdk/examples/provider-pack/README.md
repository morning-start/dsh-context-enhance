# Provider pack examples

Three third-party packs showing the integration forms:

- [`managed.mjs`](managed.mjs) — Context Enhance owns the MCP instance and skills.
- [`external.mjs`](external.mjs) — the plugin keeps its own runtime/MCP; CE only tracks setup state.
- [`tool-dependency.mjs`](tool-dependency.mjs) — a pack that brings its own machine
  prerequisite definition (`hostTools`) for `lifecycle.machine.requires`.

Run the conformance CLI on either pack without a host:

```sh
node scripts/conformance.mjs examples/provider-pack/managed.mjs
node scripts/conformance.mjs examples/provider-pack/external.mjs --json
node scripts/conformance.mjs examples/provider-pack/tool-dependency.mjs --run
```

The same suite is available programmatically:

```js
import { checkProviderPack } from '@morning-start/dsh-context-enhance-sdk/testing'
const report = checkProviderPack(myPack) // { ok, pass, warn, fail, findings }
```

`--run` (or `runProviderPackConformance(myPack, { ports, toolDefinitions, root })`)
also executes the pack's public contract through the standalone setup flow — the
project lifecycle runs to a terminal outcome with fake ports and a temporary
project root, pack-owned host tools are probed, and the run asserts no DSH host
was loaded.
