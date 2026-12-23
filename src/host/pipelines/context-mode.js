/**
 * DSH adapter for context-mode.
 *
 * The upstream plugin intercepts Claude/Codex tool hooks. In DSH the same
 * behaviour is implemented on the host's tool waterfalls:
 *   - a whole `read` of a large file is denied with an exact `ctx_execute`
 *     suggestion (the model can also use a ranged read);
 *   - a large successful text result is indexed through the session's own
 *     context-mode MCP server and replaced by a short search pointer.
 *
 * The adapter never touches context-mode's SQLite database directly. It asks
 * the already-mounted MCP server to index the content via `ctx_index`, which
 * keeps the provider's own session/project database and indexing pipeline.
 */
import { statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

/** Upstream OUTPUT_CAP: a whole file read over this is routed to ctx_execute. */
export const READ_DENY_BYTES = 16 * 1024
/** Upstream REPLACE_TRIGGER_BYTES: larger tool results are indexed and replaced. */
export const REPLACE_TRIGGER_BYTES = 4 * 1024

function bytesOf(text) {
  return Buffer.byteLength(text, 'utf8')
}

function textOf(content) {
  if (!Array.isArray(content) || content.length === 0) return undefined
  let text = ''
  for (const block of content) {
    if (block === null || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string') return undefined
    text += block.text
  }
  return text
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
  }
}

/**
 * `tools/pre-execute` adapter. Return undefined to leave the decision alone.
 */
export function preExecute({ exec, instance, state }) {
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
  if (size <= READ_DENY_BYTES) return undefined
  if (state !== undefined) state.intercepted += 1
  return { kind: 'deny', reason: readDenyReason(instance, path, size) }
}

/**
 * `tools/post-execute` adapter.
 *
 * `callTool(rawName, arguments)` is the hub's controlled bridge to this
 * provider's own MCP server. It returns `{ ok, text?, error? }`.
 */
export async function postExecute({ exec, result, decision, instance, callTool, state }) {
  if (exec === null || typeof exec !== 'object' || instance === undefined) return undefined
  if (!result || result.isError !== false) return undefined
  if (decision === null || typeof decision !== 'object' || decision.kind !== 'accept') return undefined
  // Never intercept context-mode's own tools (this also avoids indexing the
  // indexing call). Ranged reads must reach the model whole, as upstream does.
  if (exec.name.startsWith(`mcp__${instance.serverName}__`)) return undefined
  if (exec.name === 'read' || exec.name === 'read_image') return undefined

  const content = decision.content ?? result.content
  const text = textOf(content)
  if (text === undefined) return undefined
  const bytes = bytesOf(text)
  if (bytes <= REPLACE_TRIGGER_BYTES) return undefined
  if (typeof callTool !== 'function') return undefined

  const source = `context-enhance:${exec.name}:${String(exec.callId)}`
  const indexed = await callTool('ctx_index', { content: text, source })
  if (!indexed || indexed.ok !== true) {
    if (state !== undefined) state.errors += 1
    throw new Error(`ctx_index failed${indexed?.error ? `: ${indexed.error}` : ''}`)
  }

  const searchTool = toolName(instance, 'ctx_search')
  const summary = `context-mode: ${exec.name} output was ${bytes} bytes. The full output was indexed as "${source}" instead of being added to the conversation. Use ${searchTool} with queries describing what you need to see the relevant parts; the full output remains in the local Context Mode index.`
  if (state !== undefined) {
    state.intercepted += 1
    state.indexed += 1
    state.indexedBytes += bytes
    state.savedBytes += Math.max(0, bytes - bytesOf(summary))
  }
  return {
    kind: 'accept',
    content: [{ type: 'text', text: summary }],
    ...(decision.additionalContexts === undefined ? {} : { additionalContexts: decision.additionalContexts }),
  }
}

/** `tools/result` observer: reserved for stats/diagnostics. */
export function onResult({ state, result }) {
  if (state !== undefined && result?.isError === true) state.errors += 1
}

export const contextModePipeline = {
  id: 'context-mode',
  priority: 50,
  createState,
  preExecute,
  postExecute,
  onResult,
}
