#!/usr/bin/env node
/**
 * Provider pack conformance CLI.
 *
 *   node scripts/conformance.mjs <module.mjs> [--json] [--run]
 *
 * The module must export `default`, `pack` or `providerPack`. Exits 0 when the
 * pack conforms, 1 when it fails, 2 on usage/import errors. Nothing here
 * imports a DSH host or the Context Enhance runtime.
 *
 * `--run` also executes the static contract: the pack's lifecycle runs through
 * the standalone setup flow with fake ports (a temporary project root) and its
 * own host tool definitions are probed. The module may export `toolDefinitions`
 * to stand in for host-provided host tools.
 */
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { checkProviderPack, runProviderPackConformance } from '../src/testing/conformance.js'

const args = process.argv.slice(2)
const json = args.includes('--json')
const run = args.includes('--run')
const input = args.find(arg => !arg.startsWith('--'))

if (input === undefined) {
  console.error('usage: node scripts/conformance.mjs <module.mjs> [--json] [--run]')
  process.exit(2)
}

let module
try {
  module = await import(pathToFileURL(resolve(input)).href)
} catch (error) {
  console.error(`cannot import ${input}: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}

const candidate = module.default ?? module.pack ?? module.providerPack
if (candidate === undefined) {
  console.error(`${input} must export default, pack or providerPack`)
  process.exit(2)
}

const report = run
  ? await runProviderPackConformance(candidate, { toolDefinitions: module.toolDefinitions })
  : checkProviderPack(candidate)
if (json) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log(report.ok
    ? `conformance: PASS (${report.pass} checks)`
    : `conformance: FAIL (${report.fail} fail, ${report.pass} pass)`)
  for (const item of report.findings) {
    console.log(`  [${item.status}] ${item.id}: ${item.message}`)
  }
}
process.exit(report.ok ? 0 : 1)
