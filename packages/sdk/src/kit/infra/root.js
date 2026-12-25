/**
 * Project root helpers (kit).
 *
 * `rootKey` normalizes a root for single-flight keys and task maps. It is
 * shared by the setup flow, the ledger and the host runtime so they all agree
 * on which tasks belong to the same project.
 */
import { resolve } from 'node:path'

/** Normalize a project root for a single-flight key (case-insensitive on Windows). */
export function rootKey(root) {
  const absolute = resolve(root)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}
