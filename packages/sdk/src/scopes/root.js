/**
 * One place that answers "which project root does this provider use for this
 * session cwd?".
 *
 * Runtime strategies and the lifecycle service must agree on this: the
 * lifecycle task key is `(provider, root)`, so a different answer here would
 * either initialize a root nobody uses or let the runtime wait on a root that
 * was never initialized.
 *
 * Rules (kept from the strategies):
 *  - global:  nearest git root at or above cwd, else cwd itself. A global MCP
 *             instance may still build an index per project.
 *  - project: the provider's `projectRoot` mode: `markers` walks up to the
 *             nearest directory containing one of `rootMarkers` (relative
 *             paths); `git` walks up to `.git`; `cwd` uses the session cwd
 *             itself.
 *  - session: the session cwd (no project initialization).
 */
import { canonicalDir, findMarkerDir, resolveGitRoot } from './shared.js'

/** Project root for a project-scoped provider, honoring its `projectRoot` mode. */
export function resolveProjectRoot(provider, cwd) {
  const base = canonicalDir(cwd)
  if (provider?.projectRoot === 'markers') {
    const markers = Array.isArray(provider.rootMarkers) ? provider.rootMarkers : []
    const found = findMarkerDir(base, markers)
    if (found !== undefined) return canonicalDir(found)
  } else if (provider?.projectRoot === 'git') {
    const found = findMarkerDir(base, ['.git'])
    if (found !== undefined) return canonicalDir(found)
  }
  return base
}

/**
 * The root this provider uses for a session working directory. Returns
 * `undefined` when there is no cwd (the caller decides how to report that).
 */
export function providerRootFor(provider, cwd) {
  if (typeof cwd !== 'string' || cwd === '') return undefined
  if (provider?.scope === 'project') return resolveProjectRoot(provider, cwd)
  if (provider?.scope === 'global') return resolveGitRoot(cwd)
  return canonicalDir(cwd)
}
