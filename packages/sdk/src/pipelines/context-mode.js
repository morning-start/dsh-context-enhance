/**
 * DSH adapter for context-mode.
 *
 * The upstream plugin intercepts Claude/Codex tool hooks and writes a session
 * journal. In DSH the same behaviour is implemented on the host's tool
 * waterfalls and session lifecycle:
 *   - a whole `read` of a large file is denied with an exact `ctx_execute`
 *     suggestion (the model can also use a ranged read);
 *   - a large text result (success or error, text-only or mixed content) is
 *     indexed through the session's own context-mode MCP server and replaced
 *     by a short search pointer while non-text blocks are kept;
 *   - the user prompt is journalled through the upstream hook protocol, a
 *     session start tells the model that `ctx_resume` exists, and after a
 *     compaction the upstream state block is injected into the next step.
 *
 * The adapter never touches context-mode's SQLite database directly. It asks
 * the already-mounted MCP server to index the content via `ctx_index`, which
 * keeps the provider's own session/project database and indexing pipeline.
 */
import { statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { runContextModeHook } from './context-mode-hooks.js'

/** Upstream OUTPUT_CAP: a whole file read over this is routed to ctx_execute. */
export const READ_DENY_BYTES = 16 * 1024
/** Upstream REPLACE_TRIGGER_BYTES: larger tool results are indexed and replaced. */
export const REPLACE_TRIGGER_BYTES = 4 * 1024
/** How much of a failed result is kept visible next to the search pointer. */
export const ERROR_PREVIEW_CHARS = 300

function bytesOf(text) {
  return Buffer.byteLength(text, 'utf8')
}

function textBlocksOf(content) {
  if (!Array.isArray(content)) return []
  const blocks = []
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      blocks.push(block.text)
    }
  }
  return blocks
}

function textOf(content) {
  const blocks = textBlocksOf(content)
  if (blocks.length === 0) return undefined
  return blocks.join('\n')
}

function hasNonTextBlock(content) {
  return Array.isArray(content) && content.some(block => !(block !== null && typeof block === 'object' && block.type === 'text'))
}

function toolName(instance, raw) {
  return `mcp__${instance.serverName}__${raw}`
}

function readDenyReason(instance, path, size) {
  const execTool = toolName(instance, 'ctx_execute')
  const code = [
    "const fs = require('node:fs');",
    "const lines = fs.readFileSync(process.env.CTX_FILE, 'utf8').split('\\n');",
    "console.log(lines.slice(0, 200).join('\\n'));",
  ].join(' ')
  const example = JSON.stringify({
    language: 'javascript',
    code,
    file: path,
    intent: 'inspect the relevant part of this file',
  })
  return `context-mode: "${path}" is ${size} bytes; reading it whole would put all of it in the conversation. Use a ranged read (offset/limit), or call ${execTool} with ${example} and adjust the printed range/intent.`
}

function createState() {
  return {
    intercepted: 0,
    indexed: 0,
    indexedBytes: 0,
    savedBytes: 0,
    errors: 0,
    // Lifecycle (context-mode only): prompt journal + compaction resume.
    prompts: 0,
    compactions: 0,
    resumed: 0,
    sessionStarted: false,
    compactionPending: false,
  }
}

function limitOf(limits, key, fallback) {
  const value = limits?.[key]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * `tools/pre-execute` adapter. Return undefined to leave the decision alone.
 */
export function preExecute({ exec, instance, state, limits }) {
  if (exec === null || typeof exec !== 'object') return undefined
  if (exec.name !== 'read') return undefined
  const args = exec.arguments
  if (args === null || typeof args !== 'object') return undefined
  // An explicit offset/limit is a bounded, intentional read.
  if (args.offset !== undefined || args.limit !== undefined) return undefined
  const path = args.file_path
  if (typeof path !== 'string' || path === '') return undefined
  if (!isAbsolute(path) && typeof instance?.cwd !== 'string') return undefined

  const absolute = isAbsolute(path) ? path : resolve(instance.cwd, path)
  let size
  try {
    const stat = statSync(absolute)
    if (!stat.isFile()) return undefined
    size = stat.size
  } catch {
    return undefined
  }
  if (size <= limitOf(limits, 'readDenyBytes', READ_DENY_BYTES)) return undefined
  if (state !== undefined) state.intercepted += 1
  return { kind: 'deny', reason: readDenyReason(instance, path, size) }
}

/**
 * Rebuild the model-visible content: one pointer text block where the first
 * text block was, every non-text block (image, resource, ...) untouched.
 */
function replaceTextContent(content, pointer) {
  const out = []
  let inserted = false
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text') {
      if (!inserted) { out.push({ type: 'text', text: pointer }); inserted = true }
      continue
    }
    out.push(block)
  }
  if (!inserted) out.push({ type: 'text', text: pointer })
  return out
}

/**
 * `tools/post-execute` adapter.
 *
 * `callTool(rawName, arguments)` is the hub's controlled bridge to this
 * provider's own MCP server. It returns `{ ok, text?, error? }`.
 */
export async function postExecute({ exec, result, decision, instance, callTool, state, limits }) {
  if (exec === null || typeof exec !== 'object' || instance === undefined) return undefined
  if (!result || typeof result !== 'object') return undefined
  if (decision === null || typeof decision !== 'object' || decision.kind !== 'accept') return undefined
  // Never intercept context-mode's own tools (this also avoids indexing the
  // indexing call). Ranged reads must reach the model whole, as upstream does.
  if (exec.name.startsWith(`mcp__${instance.serverName}__`)) return undefined
  if (exec.name === 'read' || exec.name === 'read_image') return undefined

  const isError = result.isError === true
  const content = decision.content ?? result.content
  const text = textOf(content)
  if (text === undefined) return undefined
  const bytes = bytesOf(text)
  if (bytes <= limitOf(limits, 'replaceTriggerBytes', REPLACE_TRIGGER_BYTES)) return undefined
  if (typeof callTool !== 'function') return undefined

  const suffix = isError ? ':error' : ''
  const source = `context-enhance:${exec.name}:${String(exec.callId)}${suffix}`
  const indexed = await callTool('ctx_index', { content: text, source })
  if (!indexed || indexed.ok !== true) {
    if (state !== undefined) state.errors += 1
    throw new Error(`ctx_index failed${indexed?.error ? `: ${indexed.error}` : ''}`)
  }

  const searchTool = toolName(instance, 'ctx_search')
  let summary = isError
    ? `context-mode: ${exec.name} failed and its error output was ${bytes} bytes. The full error output was indexed as "${source}" instead of being added to the conversation. Use ${searchTool} with queries describing what you need; the full output remains in the local Context Mode index.`
    : `context-mode: ${exec.name} output was ${bytes} bytes. The full output was indexed as "${source}" instead of being added to the conversation. Use ${searchTool} with queries describing what you need to see the relevant parts; the full output remains in the local Context Mode index.`
  if (isError) {
    const preview = text.slice(0, ERROR_PREVIEW_CHARS)
    summary += `\nFirst ${Math.min(text.length, ERROR_PREVIEW_CHARS)} characters:\n${preview}`
  }
  const pointer = summary
  const nextContent = hasNonTextBlock(content) ? replaceTextContent(content, pointer) : [{ type: 'text', text: pointer }]

  if (state !== undefined) {
    state.intercepted += 1
    state.indexed += 1
    state.indexedBytes += bytes
    state.savedBytes += Math.max(0, bytes - bytesOf(pointer))
  }
  return {
    kind: 'accept',
    content: nextContent,
    ...(decision.additionalContexts === undefined ? {} : { additionalContexts: decision.additionalContexts }),
  }
}

/** `tools/result` observer: reserved for stats/diagnostics. */
export function onResult({ state, result }) {
  if (state !== undefined && result?.isError === true) state.errors += 1
}

/* ------------------------------------------------------------ lifecycle */

function promptTextOf(message) {
  if (message === null || typeof message !== 'object') return ''
  if (typeof message.content === 'string') return message.content.trim()
  return textBlocksOf(message.content).join('\n').trim()
}

/**
 * UserPromptSubmit equivalent: journal the real user prompt through the
 * upstream hook. Fire-and-forget: the hook writes its own journal row and the
 * turn does not wait for it.
 */
export function onUserPrompt({ state, message, runHook }) {
  if (typeof runHook !== 'function') return
  if (message?.source?.kind !== 'user') return
  const prompt = promptTextOf(message)
  if (prompt === '') return
  if (state !== undefined) state.prompts += 1
  void Promise.resolve(runHook('UserPromptSubmit', { prompt })).catch(() => {})
}

/** compaction/end on the session: remember to bring the journal back next step. */
export function onCompaction({ state }) {
  if (state === undefined) return
  state.compactions += 1
  state.compactionPending = true
}

/**
 * Called on the pre-step waterfall, after the downstream decision is known.
 * Returns texts to append to the step's user batch:
 *   - once per session: the SessionStart notice that `ctx_resume` exists;
 *   - after a compaction: the upstream state block (or `ctx_resume` reply).
 */
export async function preStepMessages({ state, runHook, callTool }) {
  if (state === undefined) return []
  const out = []
  if (!state.sessionStarted) {
    state.sessionStarted = true
    if (typeof runHook === 'function') {
      const notice = await runHook('SessionStart', { source: 'startup' })
      if (typeof notice === 'string' && notice !== '') out.push(notice)
    }
  }
  if (state.compactionPending) {
    state.compactionPending = false
    let block = ''
    if (typeof runHook === 'function') {
      block = await runHook('SessionStart', { source: 'compact' })
    }
    if ((typeof block !== 'string' || block === '') && typeof callTool === 'function') {
      try {
        const resumed = await callTool('ctx_resume', {})
        if (resumed?.ok === true && typeof resumed.text === 'string') block = resumed.text
      } catch { /* fail-open */ }
    }
    if (typeof block === 'string' && block !== '') {
      state.resumed += 1
      out.push(block)
    }
  }
  return out
}

export const contextModePipeline = {
  id: 'context-mode',
  priority: 50,
  createState,
  preExecute,
  postExecute,
  onResult,
  onUserPrompt,
  onCompaction,
  preStepMessages,
  // exposed for tests
  runContextModeHook,
}
