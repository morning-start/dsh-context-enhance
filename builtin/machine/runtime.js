/**
 * Host tools that are only checked, never installed by this plugin:
 * git (Sidegraph), Node.js >= 24.15.0 and npx (Context Mode).
 *
 * Because `managed: false`, a failed probe ends the requirement with
 * `needs-install` and a readable detail — there is no consent question and no
 * command to run. The plugin must never silently install Node or git.
 */
import { defineHostTool } from '@morning-start/dsh-context-enhance-sdk/contracts'
import { PROBE_TIMEOUT_MS } from '../tools/shared.js'

function parseVersion(text) {
  const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? ''))
  return match === null ? undefined : match.slice(1, 4).map(Number)
}

function atLeast(version, minimum) {
  for (let index = 0; index < Math.max(version.length, minimum.length); index += 1) {
    const left = version[index] ?? 0
    const right = minimum[index] ?? 0
    if (left !== right) return left > right
  }
  return true
}

export const NODE_MIN_VERSION = [24, 15, 0]

export const gitTool = defineHostTool({
  id: 'git',
  title: 'git',
  managed: false,
  probe(ctx) {
    return ctx.which('git') !== undefined ? { ok: true } : { ok: false, detail: '未找到 git' }
  },
})

export const nodeTool = defineHostTool({
  id: 'node',
  title: 'Node.js',
  managed: false,
  async probe(ctx) {
    if (ctx.which('node') === undefined) return { ok: false, detail: '未找到 node' }
    let result
    try {
      result = await ctx.exec('node', ['--version'], { timeoutMs: PROBE_TIMEOUT_MS })
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
    if (!result.ok) return { ok: false, detail: '无法读取 node 版本' }
    const version = parseVersion(result.stdout) ?? parseVersion(result.stderr)
    if (version === undefined) return { ok: false, detail: '无法解析 node 版本' }
    if (!atLeast(version, NODE_MIN_VERSION)) {
      return { ok: false, detail: `Node.js ${version.join('.')} 低于 Context Mode 所需的 ${NODE_MIN_VERSION.join('.')}` }
    }
    return { ok: true }
  },
})

export const npxTool = defineHostTool({
  id: 'npx',
  title: 'npx',
  managed: false,
  probe(ctx) {
    return ctx.which('npx') !== undefined ? { ok: true } : { ok: false, detail: '未找到 npx' }
  },
})
