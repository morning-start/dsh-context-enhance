#!/usr/bin/env node
/**
 * Closed-set generator / drift checker.
 *
 *   node scripts/closed-set.mjs --write   regenerate contracts/closed-set.json
 *   node scripts/closed-set.mjs --check   fail if the file is stale (default)
 *
 * The generator can run without an existing output file; never edit the JSON
 * by hand.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildClosedSet } from '../src/names.js'

const target = fileURLToPath(new URL('../contracts/closed-set.json', import.meta.url))
const mode = process.argv[2] ?? '--check'
const rendered = `${JSON.stringify(buildClosedSet(), null, 2)}\n`

if (mode === '--write') {
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, rendered, 'utf8')
  console.log(`wrote ${target}`)
} else if (mode === '--check') {
  let current
  try {
    current = readFileSync(target, 'utf8')
  } catch {
    console.error(`missing ${target}; run: node scripts/closed-set.mjs --write`)
    process.exit(1)
  }
  if (current !== rendered) {
    console.error(`closed set is stale: ${target}; run: node scripts/closed-set.mjs --write`)
    process.exit(1)
  }
  console.log('closed set is up to date')
} else {
  console.error('usage: node scripts/closed-set.mjs [--write|--check]')
  process.exit(2)
}
