/**
 * DSH adapter: `storageDomain` facility -> kit KV port.
 *
 * The kit ledger knows only `{ get, put, keys, open?, close? }`. DSH's durable
 * storage is a domain facility with tables; this wrapper opens the table once,
 * preloads its keys into memory (so reads stay synchronous), and writes through
 * on `put`. A failure to open rejects `open()`, which the kit ledger catches and
 * degrades to memory.
 *
 * The domain spec (defineDomain/domainTable) stays in the host bundle because it
 * imports DSH packages; this adapter has no DSH import either.
 */
export function createStorageDomainKv({ storage, spec, tableName = 'setups' } = {}) {
  const data = new Map()
  let domain

  function tableOf(opened) {
    return opened.table(tableName)
  }

  return {
    async open() {
      if (storage === undefined || storage === null || typeof storage.open !== 'function' || spec === undefined || spec === null) {
        throw new Error('storageDomain is unavailable')
      }
      const opened = await storage.open(spec)
      const table = tableOf(opened)
      data.clear()
      if (typeof table.keys === 'function') {
        for (const key of table.keys()) {
          if (typeof table.get !== 'function') continue
          const value = table.get(key)
          if (value !== undefined) data.set(String(key), value)
        }
      }
      domain = opened
    },
    keys() {
      return [...data.keys()]
    },
    get(key) {
      const value = data.get(String(key))
      if (value === undefined) return undefined
      try { return structuredClone(value) } catch { return JSON.parse(JSON.stringify(value)) }
    },
    async put(key, value) {
      let copy
      try { copy = structuredClone(value) } catch { copy = JSON.parse(JSON.stringify(value)) }
      data.set(String(key), copy)
      if (domain === undefined) return
      await tableOf(domain).put(String(key), value)
    },
    async close() {
      const opened = domain
      domain = undefined
      if (opened !== undefined && typeof opened.close === 'function') await opened.close()
    },
  }
}
