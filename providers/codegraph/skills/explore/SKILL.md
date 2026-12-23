---
name: explore
description: Use when working in a repository indexed by CodeGraph (a .codegraph/ directory at its root) and you need to understand, locate, or change code — architecture or "how does X work" questions, finding a symbol or file, tracing a flow, blast radius, or reading a known symbol's current source. Calls the CodeGraph MCP tool instead of starting a grep/read loop.
---

# CodeGraph explore

CodeGraph keeps a local semantic graph of an indexed repository in `.codegraph/`.
Its MCP tool returns the relevant symbols' verbatim, line-numbered source, the call
paths between them (including callbacks and other dynamic hops grep cannot follow),
and a blast-radius summary — usually in one capped call. Treat source it returns as
already read; only re-read what the tool says is missing or stale.

## When to use it

Use this skill in a repository that has `.codegraph/` at its root, before grepping or
reading code to understand it: architecture questions, "where / what is X", a bug, a
planned edit, or "how does X reach Y". If the tool reports that the project is not
indexed, stop calling CodeGraph for that project and fall back to the normal
Read/Grep/Glob tools. Do not run `codegraph init` or `codegraph index` unless the user
explicitly agrees.

## Call

Call `{{tool:codegraph_explore}}` with either:

- a natural-language question — "how does a tool call reach the provider"; or
- a bag of exact symbol or file names — `runReconcile src/host/hub.js`.

Pass `projectPath` to query a different indexed project while the session is in
another directory. One call usually answers the whole question; make another, more
specific call when it is not enough.

## Read the result

- Use the returned call path and blast radius when planning an edit.
- If the result starts with a staleness banner about files edited since the last index
  sync, those listed files may be behind: Read those files directly before editing
  them. Files not in the banner are fresh.
- "This project's CodeGraph index is out of date" means an older engine built the
  index; ask the user before rebuilding it.
- An empty result can include lexical candidates worth retrying with.

## Anti-patterns

- Do not re-verify CodeGraph's results with grep; that repeats work the index already did.
- Do not use CodeGraph on a project without `.codegraph/`; skip it there and say
  nothing more unless the user asks to index the project.
- Indexing is the user's decision: never run `codegraph init` / `codegraph index` unasked.
