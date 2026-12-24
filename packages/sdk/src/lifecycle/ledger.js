/**
 * Durable per-project setup ledger.
 *
 * The source of truth for "initialized" is still the project artifacts
 * (`lifecycle.project.probe`). The ledger only remembers that a recipe for a
 * given provider + root + revision + pinned versions produced those artifacts,
 * so a new process can skip re-running a recipe whose output is still there and
 * still belongs to the current recipe version.
 *
 * Storage uses DSH's `storageDomain` facility. The domain spec is created by the
 * host (root index.js) because `defineDomain`/`domainTable` come from DSH's
 * packages; this module is pure JS and works with an injected facility, which
 * also keeps unit tests free of host packages. Any failure to open or write
 * degrades to an in-memory map and reports the mode via `storage()`; it never
 * throws into the plugin lifecycle.
 */
import { createHash } from 'node:crypto'
import { rootKey } from '../bootstrap/runner.js'

const REVISION_FIELD = 'definitionRevision'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function keyOf(providerId, root) {
  return createHash('sha256').update(`${providerId}\0${rootKey(root)}`).digest('hex').slice(0, 32)
}

/**
 * @param {object} [options]
 * @param {object} [options.storage] DSH `storageDomain` facility (has open(spec))
 * @param {object} [options.spec] domain spec from defineDomain(...)
 * @param {(...args: unknown[]) => void} [options.warn]
 * @param {() => number} [options.now]
 */
export function createSetupLedger({ storage, spec, warn = () => {}, now = () => Date.now() } = {}) {
  const memory = new Map()
  let domain
  /** 'idle' | 'opening' | 'domain' | 'memory' */
  let mode = 'idle'
  let opening

  function normalize(record) {
    if (record === null || typeof record !== 'object') return undefined
    const definitionRevision = record.definitionRevision === undefined || record.definitionRevision === null
      ? ''
      : String(record.definitionRevision)
    return {
      providerId: String(record.providerId ?? ''),
      root: String(record.root ?? ''),
      [REVISION_FIELD]: definitionRevision,
      pins: record.pins !== null && typeof record.pins === 'object' ? { ...record.pins } : {},
      state: record.state === 'ready' ? 'ready' : 'pending',
      readyAt: typeof record.readyAt === 'number' ? record.readyAt : 0,
      checkedAt: typeof record.checkedAt === 'number' ? record.checkedAt : 0,
      message: typeof record.message === 'string' ? record.message : '',
      command: typeof record.command === 'string' ? record.command : '',
      lastError: typeof record.lastError === 'string' ? record.lastError : '',
      warning: typeof record.warning === 'string' ? record.warning : '',
    }
  }

  async function open() {
    if (mode !== 'idle' && mode !== 'opening') return mode
    if (mode === 'opening' && opening !== undefined) return await opening
    mode = 'opening'
    opening = (async () => {
      if (storage === undefined || storage === null || typeof storage.open !== 'function' || spec === undefined || spec === null) {
        mode = 'memory'
        return mode
      }
      try {
        const opened = await storage.open(spec)
        const table = opened.table('setups')
        if (typeof table.keys === 'function' && typeof table.get === 'function') {
          for (const key of table.keys()) {
            const record = normalize(table.get(key))
            if (record !== undefined && record.providerId !== '' && record.root !== '') memory.set(key, record)
          }
        }
        domain = opened
        mode = 'domain'
      } catch (error) {
        warn(`[context-enhance] setup ledger unavailable, using memory: ${messageOf(error)}`)
        domain = undefined
        mode = 'memory'
      }
      return mode
    })()
    try {
      return await opening
    } finally {
      opening = undefined
    }
  }

  function get(providerId, root) {
    const key = keyOf(providerId, root)
    const record = memory.get(key)
    return record === undefined ? undefined : { ...record, pins: { ...record.pins } }
  }

  function records() {
    return [...memory.values()].map(record => ({ ...record, pins: { ...record.pins } }))
  }

  /** Persist one full record; memory is updated first so readers never wait for durability. */
  async function put(providerId, root, record) {
    const key = keyOf(providerId, root)
    const next = normalize({ ...record, providerId, root })
    memory.set(key, next)
    if (domain === undefined) return
    try {
      await domain.table('setups').put(key, next)
    } catch (error) {
      warn(`[context-enhance] could not persist setup ledger record: ${messageOf(error)}`)
      mode = 'memory'
    }
  }

  async function close() {
    const closed = domain
    domain = undefined
    if (closed !== undefined && typeof closed.close === 'function') {
      try { await closed.close() } catch (error) { warn(`[context-enhance] could not close setup ledger: ${messageOf(error)}`) }
    }
    if (mode === 'domain') mode = 'idle'
  }

  function storageMode() {
    return mode === 'domain' ? 'domain' : 'memory'
  }

  /**
   * Attach (or re-attach) the DSH storageDomain facility later. The plugin may
   * be activated before the storage service mounts, so the host calls this from
   * `ctx.inject(['storageDomain'], ...)` once the service exists.
   */
  async function attach(nextStorage) {
    if (nextStorage === undefined || nextStorage === null || typeof nextStorage.open !== 'function') return storageMode()
    // Never race the initial open: wait for it, then decide whether a retry is
    // needed (when storage was unavailable at service-construction time).
    if (mode === 'opening' && opening !== undefined) {
      try { await opening } catch { /* handled by open() */ }
    }
    if (mode === 'domain') return 'domain'
    storage = nextStorage
    mode = 'idle'
    opening = undefined
    return await open()
  }

  return {
    open,
    attach,
    get,
    records,
    put,
    close,
    storageMode,
    now,
    get size() { return memory.size },
  }
}
