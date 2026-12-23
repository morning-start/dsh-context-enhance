# Third-party notices

Context Enhance is MIT-licensed (see `LICENSE`). It redistributes no upstream
program code; it launches the projects' own MCP servers from the user's machine
and ships skill text adapted from the projects below. The full upstream license
texts are kept beside the vendored material.

## CodeGraph

- Project: <https://github.com/colbymchenry/codegraph>
- Pinned upstream version: 1.6.7
- License: MIT (`providers/codegraph/LICENSE`, Copyright (c) 2026 Colby Mchenry)
- What is used here: the MCP launch command (`codegraph serve --mcp`) is taken
  from the project's documentation and DSH installer; the skill
  `providers/codegraph/skills/explore/SKILL.md` is original text written for
  this plugin, based on the project's published MCP server instructions
  (`src/mcp/server-instructions.ts`).
- The `codegraph` CLI itself is installed and upgraded by the user, not bundled.

## Sidegraph

- Project: <https://github.com/SantyagoSeaman/sidegraph>
- Pinned upstream version: 0.41.0
- License: Apache License 2.0 (`providers/sidegraph/LICENSE`)
- What is used here: the MCP launch command from
  `plugin/sidegraph/mcp_config.json`; the skill directories under
  `providers/sidegraph/skills/` are copied unmodified from
  `plugin/sidegraph/skills/` of the upstream repository at tag/version 0.41.0
  (14 skills, including their `resources/` / `scripts/` / host metadata
  subfolders). At runtime the hub prepends a DSH-specific runtime note and
  registers each skill under the `sidegraph-` prefix; the vendored files
  themselves carry no changes.
- The Sidegraph Python package and its `graphify` engine are installed by the
  user (or fetched by `uvx` on first launch), not bundled.

## Serena

- Project: <https://github.com/oraios/serena>
- Pinned upstream version: 2.1.0
- License: Serena application GPL-3.0-or-later; SolidLSP component MIT
  (see the upstream `LICENSE` and `LICENSES/` directory)
- What is used here: the MCP launch command documented in the upstream
  `docs/02-usage/020_running.md` and `docs/02-usage/030_clients.md`; the skill
  at `providers/serena/skills/serena/SKILL.md` is original text written for
  this plugin. No upstream program code or manual text is redistributed.
- The `serena-agent` Python package and its language servers are installed or
  fetched by `uvx` on the user's machine, not bundled.

## Context Mode

- Project: <https://github.com/mksglu/context-mode>
- Pinned upstream version: 2.2.24
- License: Elastic License 2.0 (`LICENSE` in the upstream repository)
- What is used here: the pinned npm launch command
  `npx --yes context-mode@2.2.24 server --agent gemini` and the public `ctx_*`
  MCP tool names. The DSH tool-pipeline adapter and the skill
  `providers/context-mode/skills/usage/SKILL.md` are original code/text written
  for this plugin; no upstream program code, hook scripts, or skill text is
  redistributed.
- The `context-mode` npm package and its local SQLite data are fetched and kept
  by `npx` / the upstream tool on the user's machine, not bundled. This plugin
  runs the local OSS package only; it does not run the separately hosted
  Context Mode Gateway CLI.

## Notes

- "DeepSeek Harness", "DSH", "MCP" and other names are the property of their
  respective owners.
- The skill texts are instructions for the model, not an endorsement by the
  upstream projects of this plugin or vice versa.
