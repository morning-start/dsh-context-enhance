import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const sdkRoot = fileURLToPath(new URL('..', import.meta.url))
const srcRoot = join(sdkRoot, 'src')

function walk(dir, predicate) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full, predicate))
    else if (predicate(full)) out.push(full)
  }
  return out
}

function specifiersOf(text) {
  const found = []
  const re = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g
  let match
  while ((match = re.exec(text)) !== null) found.push(match[1])
  return found
}

function within(target, root) {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep))
}

test('wiring: every production file is reachable from package exports, examples, scripts or tests', () => {
  const pkg = JSON.parse(readFileSync(join(sdkRoot, 'package.json'), 'utf8'))
  const roots = []
  for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
    if (typeof target !== 'string' || !target.endsWith('.js')) continue
    const full = resolve(sdkRoot, target)
    assert.ok(existsSync(full), `exports["${subpath}"] points at a missing file: ${target}`)
    roots.push(full)
  }
  const examples = walk(join(sdkRoot, 'examples'), file => /\.(?:js|mjs)$/.test(file))
  const scripts = walk(join(sdkRoot, 'scripts'), file => /\.(?:js|mjs)$/.test(file))
  const tests = walk(join(sdkRoot, 'test'), file => /\.(?:js|mjs)$/.test(file))
  roots.push(...examples, ...scripts, ...tests)

  const seen = new Set()
  const queue = [...roots]
  while (queue.length > 0) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    let text
    try { text = readFileSync(file, 'utf8') } catch { continue }
    for (const specifier of specifiersOf(text)) {
      if (!specifier.startsWith('.')) continue
      const target = resolve(dirname(file), specifier)
      const candidates = [target, `${target}.js`, `${target}.mjs`, join(target, 'index.js')]
      const resolved = candidates.find(candidate => existsSync(candidate) && statSync(candidate).isFile())
      if (resolved !== undefined) queue.push(resolved)
    }
  }

  const production = [join(sdkRoot, 'index.js'), ...walk(srcRoot, file => file.endsWith('.js'))]
  const orphans = production.filter(file => !seen.has(file)).map(file => relative(sdkRoot, file))
  assert.deepEqual(orphans, [], `unreachable production files: ${orphans.join(', ')}`)
})

test('wiring: SDK layout has no built-in recipes or pipelines and no third contract version', () => {
  for (const forbidden of ['builtin', 'algorithms', 'pipelines']) {
    assert.equal(existsSync(join(srcRoot, forbidden)), false, `src/${forbidden} must live in the product bundle`)
  }
  const files = [join(sdkRoot, 'index.js'), ...walk(srcRoot, file => file.endsWith('.js'))]
  const forbiddenVersion = /\b(?:CONTRACT_VERSION|PACK_API_VERSION|INTEGRATION_API_VERSION|HUB_API_VERSION|STATE_VERSION)\b|\b(?:apiVersion|stateVersion)\b/
  const offenders = []
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    if (forbiddenVersion.test(text)) offenders.push(relative(sdkRoot, file))
  }
  assert.deepEqual(offenders, [], `contract version compatibility follows the SDK package semver; remove version constants from: ${offenders.join(', ')}`)
})
