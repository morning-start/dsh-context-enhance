---
name: usage
description: Use when you need documentation, architecture, or an answer about a public GitHub repository (for example a third-party library the project depends on) and want to use DeepWiki instead of reading the whole repository. Not for the local working tree or private repositories.
---

# DeepWiki

DeepWiki is a free remote MCP server that exposes AI-generated documentation for public GitHub
repositories. It is useful for understanding a dependency, library, or another public project
before you use it. It does not index the local working tree, and private repositories are out
of scope — for the repository you are editing, use CodeGraph, Serena, Sidegraph, or DSH's own
tools instead.

## Tools

- `{{tool:read_wiki_structure}}` — list the documentation topics DeepWiki has for a repository.
  Pass `repoName` in `owner/repo` form.
- `{{tool:read_wiki_contents}}` — read the generated documentation for a repository. Pass the
  same `repoName`.
- `{{tool:ask_wiki_question}}` — ask a question about a repository. Pass `repoName` and the
  natural-language `question`.

## How to use

1. Start with `read_wiki_structure` for a new repository so you know which topics exist; do not
   dump the entire wiki into the conversation.
2. Read only the topics you need with `read_wiki_contents`. For a focused question — an API
   behavior, the architecture of one subsystem, how a feature works — use
   `ask_wiki_question` with a specific question.
3. Always pass the repository as `owner/repo` (for example `facebook/react`). If the tool says
   it has no wiki or no answer, say so instead of inventing one.
4. DeepWiki's pages are AI-generated and can be stale or incomplete. Treat them as orientation,
   and verify behavior against the library's source, release notes, or tests before changing
   code.
5. Use this for public third-party repositories. Do not ask DeepWiki about local files or
   private repositories; those belong to the local providers.
