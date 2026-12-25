/**
 * DSH-facing wrapper over the kit setup ledger.
 *
 * The kit ledger (`src/kit/flows/ledger.js`) only knows a KV port. This wrapper
 * keeps the historical DSH API (`createSetupLedger({ storage, spec, ... })`,
 * `attach(storage)`, `storageMode()` returning `'domain' | 'memory'`) by
 * adapting DSH's `storageDomain` facility to the KV port.
 */
import { createSetupLedger as createKitSetupLedger } from '../kit/flows/ledger.js'
import { createStorageDomainKv } from '../dsh/storage-domain.js'

/** @param {object} [options] */
export function createSetupLedger({ storage, spec, warn = () => {}, now = () => Date.now(), onEvent } = {}) {
  const adapters = new Map()
  function adapterFor(facility) {
    if (facility === undefined || facility === null || spec === undefined || spec === null) return undefined
    if (adapters.has(facility)) return adapters.get(facility)
    const adapter = createStorageDomainKv({ storage: facility, spec })
    adapters.set(facility, adapter)
    return adapter
  }

  const ledger = createKitSetupLedger({ store: adapterFor(storage), warn, now, onEvent })

  return {
    open: () => ledger.open(),
    /**
     * Attach (or re-attach) the DSH storageDomain facility later. The plugin may
     * be activated before the storage service mounts, so the host calls this from
     * `ctx.inject(['storageDomain'], ...)` once the service exists.
     */
    async attach(nextStorage) {
      if (nextStorage === undefined || nextStorage === null || typeof nextStorage.open !== 'function') return storageMode()
      const mode = await ledger.attach(adapterFor(nextStorage))
      return mode === 'store' ? 'domain' : 'memory'
    },
    get: (providerId, root) => ledger.get(providerId, root),
    records: () => ledger.records(),
    put: (providerId, root, record) => ledger.put(providerId, root, record),
    close: () => ledger.close(),
    storageMode: () => (ledger.storageMode() === 'store' ? 'domain' : 'memory'),
    now,
    get size() { return ledger.size },
  }

  function storageMode() {
    return ledger.storageMode() === 'store' ? 'domain' : 'memory'
  }
}
