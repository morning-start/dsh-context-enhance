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
- `{{tool:ctx_resume}}` returns the journal state for this session (last prompt, indexed sources, search terms). The hub injects this state block automatically after a compaction; call it on demand when you need to re-orient after a long break.
- `{{tool:ctx_stats}}` reports how much Context Mode kept out of the conversation.
- `{{tool:ctx_purge}}` permanently deletes indexed data by session, source, or project. Use it only when the user asks to forget data.

The hub also intercepts two common cases automatically:

- A whole `read` of a file larger than 16 KiB without `offset`/`limit` is denied with a `ctx_execute` example. Use a ranged read or run the file through `ctx_execute`.
- After a non-Context-Mode tool call returns more than 4 KiB of text, the hub indexes the full output and replaces the text with a short pointer. This includes failed calls (a 300-character preview is kept visible) and mixed content (images or other non-text blocks stay in place). Search for the details with `{{tool:ctx_search}}`.
- User prompts are journalled for this session. After a compaction the hub injects the Context Mode state block into the next step, and it tells you at session start that `{{tool:ctx_resume}}` exists; calling it still works on demand.

The hub reads the thresholds (default 16 KiB for whole-file reads, 4 KiB for large results) from the plugin's Advanced limits in Settings; they can be changed there without restarting.

Do not call `ctx_upgrade` or `ctx_doctor`: this integration runs Context Mode under a DSH session scope and those two tools would act on a Gemini adapter configuration.
