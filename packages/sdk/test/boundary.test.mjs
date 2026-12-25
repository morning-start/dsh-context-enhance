import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const srcRoot = fileURLToPath(new URL('../src', import.meta.url))

function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (entry.endsWith('.js')) out.push(full)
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

test('boundary: kit imports only node built-ins and kit modules; no host runtime tokens', () => {
  const kitRoot = join(srcRoot, 'kit')
  const files = walk(kitRoot)
  assert.ok(files.length >= 10)
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    for (const specifier of specifiersOf(text)) {
      if (specifier.startsWith('node:')) continue
      assert.ok(specifier.startsWith('.'), `${relative(srcRoot, file)} imports bare module "${specifier}"`)
      const target = resolve(dirname(file), specifier)
      assert.ok(within(target, kitRoot), `${relative(srcRoot, file)} imports outside kit: "${specifier}"`)
    }
    for (const token of ['storageDomain', 'mcpManager', '@deepseek-ai/', 'defineDomain', 'userQuestions']) {
      assert.equal(text.includes(token), false, `${relative(srcRoot, file)} mentions host token "${token}"`)
    }
  }
})

test('boundary: integration imports kit only; dsh adapters do not import the runtime', () => {
  const integrationRoot = join(srcRoot, 'integration')
  const kitRoot = join(srcRoot, 'kit')
  for (const file of walk(integrationRoot)) {
    const text = readFileSync(file, 'utf8')
    for (const specifier of specifiersOf(text)) {
      if (specifier.startsWith('node:')) continue
      assert.ok(specifier.startsWith('.'), `${relative(srcRoot, file)} imports bare module "${specifier}"`)
      const target = resolve(dirname(file), specifier)
      assert.ok(
        within(target, integrationRoot) || within(target, kitRoot),
        `${relative(srcRoot, file)} imports outside integration/kit: "${specifier}"`,
      )
    }
  }
  const dshRoot = join(srcRoot, 'dsh')
  for (const file of walk(dshRoot)) {
    const text = readFileSync(file, 'utf8')
    for (const specifier of specifiersOf(text)) {
      if (specifier.startsWith('node:')) continue
      assert.ok(specifier.startsWith('.'), `${relative(srcRoot, file)} imports bare module "${specifier}"`)
      const target = resolve(dirname(file), specifier)
      assert.ok(
        within(target, dshRoot) || within(target, kitRoot),
        `${relative(srcRoot, file)} imports outside dsh/kit: "${specifier}"`,
      )
    }
  }
})

test('boundary: SDK source contains no built-in provider names or recipes', () => {
  const productTokens = ['codegraph', 'serena', 'sidegraph', 'graphify', 'context-mode']
  for (const file of walk(srcRoot)) {
    const lower = readFileSync(file, 'utf8').toLowerCase()
    for (const token of productTokens) {
      assert.equal(lower.includes(token), false, `${relative(srcRoot, file)} mentions built-in product token "${token}"`)
    }
  }
})
