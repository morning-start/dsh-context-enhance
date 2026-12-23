---
name: usage
description: Use when a step reads or produces large output (logs, test or build output, big JSON/CSV, long files, web pages). Run or index the data with Context Mode and search the local index instead of putting raw output in the conversation.
---

# Context Mode

Context Mode keeps large tool output out of the conversation. Use its tools when a step counts, sums, filters, or searches more than a few lines of data. Use normal tools for small output and edits.

- `{{tool:ctx_execute}}` runs JavaScript, TypeScript, shell, PowerShell, or Python on this machine and returns only what the code prints. Print the answer, not the raw data. For a large file, pass `file` (the code can read it through `process.env.CTX_FILE`) and an `intent`.
- `{{tool:ctx_batch}}` runs several shell commands and answers several search queries over their combined output in one call.
- `{{tool:ctx_index}}` stores a file, text, or URL in the local project index (SQLite FTS5). Use it for documentation or large files you will query again.
- `{{tool:ctx_search}}` searches indexed content and earlier sandbox output. Default scope is the current worktree; `project` covers all worktrees, `session` only this process's session.
- `{{tool:ctx_resume}}` returns whatever this session's journal recorded so far. Call it when you need to re-orient after a long break, but do not assume automatic compaction snapshots exist in DSH.
- `{{tool:ctx_stats}}` reports how much Context Mode kept out of the conversation.
- `{{tool:ctx_purge}}` permanently deletes indexed data by session, source, or project. Use it only when the user asks to forget data.

The hub also intercepts two common cases automatically:

- A whole `read` of a file larger than 16 KiB without `offset`/`limit` is denied with a `ctx_execute` example. Use a ranged read or run the file through `ctx_execute`.
- After a successful non-Context-Mode tool call returns more than 4 KiB of text, the hub indexes the full output and replaces the reply with a short pointer. Search for the details with `{{tool:ctx_search}}`.

Do not call `ctx_upgrade` or `ctx_doctor`: this integration runs Context Mode under a DSH session scope and those two tools would act on a Gemini adapter configuration.
