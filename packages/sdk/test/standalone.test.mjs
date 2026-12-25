import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMyTool } from '../examples/standalone-plugin/index.js'
import { createFakePorts } from '../src/testing/index.js'

const sdkRoot = fileURLToPath(new URL('..', import.meta.url))

function importSpecifiers(file) {
  const text = readFileSync(file, 'utf8')
  const found = []
  const re = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g
  let match
  while ((match = re.exec(text)) !== null) found.push(match[1])
  return found
}

test('standalone example: import graph is host-free and no DSH host was loaded', () => {
  const example = join(sdkRoot, 'examples', 'standalone-plugin', 'index.js')
  const seen = new Set()
  const queue = [example, join(sdkRoot, 'examples', 'standalone-plugin', 'demo.mjs')]
  while (queue.length > 0) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    for (const specifier of importSpecifiers(file)) {
      if (specifier.startsWith('node:')) continue
      if (specifier.startsWith('.')) {
        const target = resolve(dirname(file), specifier)
        if (existsSync(target)) queue.push(target)
        continue
      }
      assert.ok(
        specifier.startsWith('@morning-start/dsh-context-enhance-sdk/kit') || specifier.startsWith('@morning-start/dsh-context-enhance-sdk/testing'),
        `${file} imports a non-kit package: "${specifier}"`,
      )
    }
  }
  assert.equal(typeof globalThis.__DSH_BOOT__, 'undefined', 'the standalone example never boots a DSH host')
  assert.equal(typeof globalThis.__CORDIS__, 'undefined', 'no Cordis runtime is loaded by the standalone example')
})

test('standalone example: runs in plain Node with fake ports and produces a ready project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ce-standalone-'))
  const ports = createFakePorts()
  const tool = createMyTool({ ports })
  try {
    assert.equal(existsSync(join(root, '.my-tool', 'index.json')), false)
    const gate = tool.ensureReady(root, { id: 'demo-agent' })
    assert.equal(await gate.settled, 'ready')
    assert.equal(existsSync(join(root, '.my-tool', 'index.json')), true)
    assert.equal(tool.setupStatus(root).state, 'ready')
    assert.match(tool.setupStatus(root).log, /my-tool index written/)
  } finally {
    await tool.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
