/**
 * Durable per-project setup ledger (kit).
 *
 * The source of truth for "initialized" is still the project artifacts
 * (`lifecycle.project.probe`). The ledger only remembers that a recipe for a
 * given provider + root + revision + pinned versions produced those artifacts,
 * so a new process can skip re-running a recipe whose output is still there and
 * still belongs to the current recipe version.
 *
 * Storage is a KV port (`{ get, put, keys, open?, close? }`): use
 * `createMemoryKv()` for tests/ephemeral setups or `createFileKv(file)` for
 * durability; a host adapter (for example a host storage service) implements the
 * same port. Any failure to open or write degrades to an in-memory map and
 * reports the mode through `storageMode()`; it never throws into the caller's
 * lifecycle.
 */
import { createHash } from 'node:crypto'
import { rootKey } from '../infra/root.js'

const REVISION_FIELD = 'definitionRevision'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function keyOf(providerId, root) {
  return createHash('sha256').update(`${providerId}\0${rootKey(root)}`).digest('hex').slice(0, 32)
}

function isKvStore(store) {
  return store !== null && typeof store === 'object'
    && typeof store.get === 'function'
    && typeof store.put === 'function'
    && typeof store.keys === 'function'
}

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

/**
 * @param {object} [options]
 * @param {object} [options.store] KV port (get/put/keys, optional open/close)
 * @param {(...args: unknown[]) => void} [options.warn]
 * @param {() => number} [options.now]
 */
export function createSetupLedger({ store, warn = () => {}, now = () => Date.now(), onEvent } = {}) {
  function emit(event) {
    if (typeof onEvent !== 'function') return
    try { onEvent(event) } catch { /* listeners never break the flow */ }
  }
  const memory = new Map()
  let activeStore = isKvStore(store) ? store : undefined
  /** 'idle' | 'opening' | 'store' | 'memory' */
  let mode = 'idle'
  let opening

  async function open() {
    if (mode !== 'idle' && mode !== 'opening') return mode
    if (mode === 'opening' && opening !== undefined) return await opening
    mode = 'opening'
    opening = (async () => {
      if (!isKvStore(activeStore)) {
        mode = 'memory'
        return mode
      }
      try {
        if (typeof activeStore.open === 'function') await activeStore.open()
        const keys = await activeStore.keys()
        for (const key of keys ?? []) {
          const record = normalize(await activeStore.get(key))
          if (record !== undefined && record.providerId !== '' && record.root !== '') memory.set(String(key), record)
        }
        mode = 'store'
      } catch (error) {
        warn(`[context-enhance] setup ledger unavailable, using memory: ${messageOf(error)}`)
        activeStore = undefined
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
    emit({ type: 'ledger/written', providerId: next.providerId, root: next.root, state: next.state, revision: next.definitionRevision })
    if (mode !== 'store' || activeStore === undefined) return
    try {
      await activeStore.put(key, next)
    } catch (error) {
      warn(`[context-enhance] could not persist setup ledger record: ${messageOf(error)}`)
      mode = 'memory'
    }
  }

  async function close() {
    const closed = activeStore
    if (closed !== undefined && typeof closed.close === 'function') {
      try { await closed.close() } catch (error) { warn(`[context-enhance] could not close setup ledger: ${messageOf(error)}`) }
    }
    if (mode === 'store') mode = 'idle'
  }

  function storageMode() {
    return mode === 'store' ? 'store' : 'memory'
  }

  /**
   * Attach (or re-attach) a store later; a host may mount its storage service
   * after this ledger was created. Never races the initial open.
   */
  async function attach(nextStore) {
    if (!isKvStore(nextStore)) return storageMode()
    if (mode === 'opening' && opening !== undefined) {
      try { await opening } catch { /* handled by open() */ }
    }
    if (mode === 'store' && activeStore === nextStore) return 'store'
    activeStore = nextStore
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
