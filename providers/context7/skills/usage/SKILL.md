---
name: usage
description: Use when you need current, version-specific documentation or code examples for a third-party library, framework, SDK, or CLI (for example Next.js, Supabase, Prisma, React) and Context7 is enabled. Resolve the library ID first, then query the docs. Not for local working-tree code.
---

# Context7

Context7 is a hosted MCP server that retrieves up-to-date documentation and code examples for
public libraries. It helps avoid answers based on an older library version. It does not read the
repository in your working tree; use CodeGraph, Serena, Sidegraph, or DSH's own tools for local
code.

## Tools

- `{{tool:resolve-library-id}}` — resolve a library name to a Context7 ID. Pass `libraryName`
  (the official punctuation, for example `Next.js`) and a short `query` describing what you are
  trying to do.
- `{{tool:query-docs}}` — fetch documentation and examples. Pass `libraryId` (from the previous
  call or a `/org/project` ID the user supplied) and a focused `query`. Optional `version` and
  `language` narrow the examples; pass the project's version when you know it.

## How to use

1. Call `resolve-library-id` first unless the user already gave a `/org/project` (or
   `/org/project/version`) library ID. Ask for the official library name when it is ambiguous
   (for example `Next.js` vs `nextjs`).
2. Call `query-docs` with the returned `libraryId`. Keep each `query` scoped to one topic; make
   separate calls for separate concepts instead of one broad query.
3. Include `version` when the repository's package manifest names one, and `language` when you
   know the project language. If the docs do not cover the question, say so and fall back to
   the library's own repository or release notes.
4. Do not put API keys, secrets, or private source code into `query`; it is sent to Context7's
   API. Treat examples from Context7 as documentation to verify against the installed version
   before changing code.
