---
name: serena
description: Use when working in a repository where Serena is enabled and you need semantic code intelligence — a symbol overview, finding symbols or references, symbol-level edits/refactors, or language-server diagnostics. Load Serena's own instructions first so you use the available tools correctly.
---

# Serena

Serena is an MCP server for symbol-level code retrieval, editing, refactoring and debugging
through language servers. The hub starts it in Serena's single-project `ide` context, in the
repository directory configured on its settings card. Basic file and shell operations remain
with DSH's own tools.

## First step in a session

Call `{{tool:initial_instructions}}` once before the first Serena operation and follow the
"Serena Instructions Manual" it returns. That manual is authoritative for the available
tools, required parameters, memory conventions, and any session or REPL details of this
version. The server also sends a short connection prompt; this skill gives you the qualified
DSH name of the tool it asks for.

Serena's tools are namespaced as `mcp__{{server}}__<tool>`. For example, if the manual refers
to `get_symbols_overview`, call `{{tool:get_symbols_overview}}`; if it refers to the REPL tool
`serena_repl`, call `{{tool:serena_repl}}` only when that tool appears in your tool list.
The context and modes may disable some tools — use the names actually present in your tool
list, not every name the manual mentions.

## Working in the repository

- The hub launches Serena with `--project-from-cwd`, so the active project is the repository
  directory configured in Settings → Context enhance. If Serena reports no active project or
  a different one, stop and tell the user which directory the hub is configured for; do not
  silently work on another project. Changing that directory on the card restarts the server.
- Prefer Serena's symbolic tools for code: get an overview first, read only the symbol
  bodies you need, and use its reference/rename/refactor tools where appropriate. Use DSH
  Read/Grep/shell for non-code files, plain text work, and anything Serena does not cover.
- Follow the manual for Serena memories (`.serena/memories`) and project configuration
  (`.serena/project.yml`); those writes are part of normal Serena use.

## First use and failures

- The first symbolic operation in a language may wait while Serena starts its language
  server. If a tool reports a missing language server or runtime, relay the message to the
  user; do not install system tools or switch projects without their approval.
- A timeout or an error does not mean the code changed. Check the message, the active
  project, and the tool parameters from the manual before retrying.
