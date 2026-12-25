---
name: context-engineering
description: Use at the start of a task, when switching tasks, when results drift because context is noisy or stale, or when deciding what to read, keep, or hand off. A workflow for selecting the smallest high-signal context, layering project rules, and keeping working state fresh.
---

# Context Engineering

Context engineering is deciding **what the agent sees, when, and in what form**. More context is
not automatically better: a long dump can hide the one line that matters. Aim for the smallest
set of authoritative inputs that makes the next step correct, then refresh it as the work moves.

## When to use

- Starting work in an unfamiliar repository, or returning after a long gap.
- The task has accumulated stale assumptions, duplicated instructions, or noisy tool output.
- Moving from exploration to implementation, review, or handoff.
- Deciding which project instructions, files, and tool results should survive into the next step.

## Workflow

1. **Frame the task.** Restate the goal, the success condition, and the current phase
   (explore, change, verify, hand off). If any of them is unclear, resolve that before loading
   more material.
2. **Read the governing rules first.** Project instructions (`AGENTS.md`, repository docs) and
   the current working state (changed files, test baseline) outrank old chat summaries. Note
   conflicts instead of silently choosing one source.
3. **Load the narrowest evidence.**
   - For local code, prefer symbol-aware tools (CodeGraph, Serena) to broad grep/read loops; use
     Sidegraph when the question is *why* a decision exists.
   - For large files, logs, or tool results, use Context Mode to index or filter and keep only
     the answer, not the raw payload.
   - For third-party libraries and public repositories, use Context7 or DeepWiki when they are
     enabled, then verify against the installed source or tests.
   - Prefer links, line ranges, and short quoted facts over pasting whole files.
4. **Separate durable from transient.** Durable conventions belong in the repository's
   instructions or docs. Code-anchored decisions belong in Sidegraph when it is enabled.
   Session memory and history compression are separate capabilities with their own owners —
   this skill does not write memory or replace conversation history.
5. **Keep it fresh.** After edits or tests, re-read the changed surface and update assumptions.
   Remove or mark as stale anything the new evidence contradicts. Do not treat an old summary
   as proof.
6. **Hand off explicitly.** End with the outcome, the files or symbols changed, the checks that
   ran, and what remains unverified. That is the context the next step should trust.

## Anti-patterns

- Dumping whole files, logs, or search results because they might be useful later.
- Keeping several conflicting instructions in context without naming the conflict.
- Repeating a task already covered by a durable decision; look it up first.
- Adding a new memory, compression, or instruction writer when an existing capability owns
  that job.
