/**
 * KV store implementations (kit).
 *
 * The ledger and any other kit flow only need a tiny port:
 *
 *   get(key)            -> value | Promise<value>
 *   put(key, value)     -> void | Promise<void>
 *   keys()              -> string[] | Promise<string[]>
 *   open?() / close?()  -> optional lifecycle hooks
 *
 * `createMemoryKv` is the default (useful for tests and ephemeral setups).
 * `createFileKv` persists as a JSON object with an atomic write (temp file +
 * rename) and reads synchronously once loaded, so a caller can inspect state
 * without awaiting. Neither imports anything outside the kit.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function clone(value) {
  if (value === undefined) return undefined
  try { return structuredClone(value) } catch { return JSON.parse(JSON.stringify(value)) }
}

/**
 * In-memory KV. Values are cloned on the way in and out so callers cannot
 * mutate stored records by accident.
 * @param {Record<string, unknown>|Map<string, unknown>} [initial]
 */
export function createMemoryKv(initial) {
  const data = new Map()
  if (initial instanceof Map) {
    for (const [key, value] of initial) data.set(String(key), clone(value))
  } else if (initial !== null && typeof initial === 'object') {
    for (const [key, value] of Object.entries(initial)) data.set(key, clone(value))
  }
  return {
    get(key) {
      return data.has(key) ? clone(data.get(key)) : undefined
    },
    put(key, value) {
      data.set(String(key), clone(value))
    },
    delete(key) {
      return data.delete(String(key))
    },
    keys() {
      return [...data.keys()]
    },
    async open() {},
    async close() {},
    clear() {
      data.clear()
    },
    get size() {
      return data.size
    },
  }
}

/**
 * File-backed KV: one JSON object mapping key -> value. Loaded lazily on first
 * access (or `open()`); writes are atomic (`<file>.<pid>.<uuid>.tmp` + rename).
 * A missing file starts empty; a corrupt file is reported through `warn` and
 * treated as empty instead of throwing into the caller's lifecycle.
 *
 * @param {string} file
 * @param {{ warn?: (message: string) => void }} [options]
 */
export function createFileKv(file, { warn = () => {} } = {}) {
  let data = new Map()
  let loaded = false
  let closed = false

  function load() {
    if (loaded) return
    loaded = true
    if (!existsSync(file)) return
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) data.set(key, value)
      } else {
        warn('[kit] file kv root is not an object; starting empty')
      }
    } catch (error) {
      warn(`[kit] file kv unreadable (${file}): ${messageOf(error)}`)
      data = new Map()
    }
  }

  async function persist() {
    mkdirSync(dirname(file), { recursive: true })
    const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(temp, `${JSON.stringify(Object.fromEntries(data), null, 2)}\n`, 'utf8')
    renameSync(temp, file)
  }

  return {
    async open() {
      load()
      closed = false
    },
    get(key) {
      load()
      return data.has(key) ? clone(data.get(key)) : undefined
    },
    async put(key, value) {
      load()
      if (closed) closed = false
      data.set(String(key), clone(value))
      await persist()
    },
    delete(key) {
      load()
      return data.delete(String(key))
    },
    keys() {
      load()
      return [...data.keys()]
    },
    async close() {
      closed = true
    },
    get size() {
      load()
      return data.size
    },
  }
}
