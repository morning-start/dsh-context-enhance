/**
 * Sidegraph lifecycle: uv + git + Graphify prerequisites, then the project
 * graph, its `.gitignore` line and the decision store.
 *
 * Both artifacts are required: the MCP server is gated until
 * `.sidegraph/` and `graphify-out/graph.json` exist.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineToolLifecycle } from '@morning-start/dsh-context-enhance-sdk/contracts'
import {
  GRAPHIFY_UPDATE_TIMEOUT_MS,
  GRAPHIFY_VERSION,
  REFRESH_MS,
  SIDEGRAPH_INIT_TIMEOUT_MS,
  ensureGitignoreEntry,
  failureText,
  throwIfAborted,
} from './shared.js'

export const sidegraphLifecycle = defineToolLifecycle({
  id: 'sidegraph',
  title: 'Sidegraph',
  machine: { requires: ['uv', 'git', 'graphify'] },
  project: {
    gated: true,
    refreshMs: REFRESH_MS,
    revision: 1,
    pins: { sidegraph: '0.41.0', graphifyy: GRAPHIFY_VERSION },
    probe({ root }) {
      return {
        ok: existsSync(join(root, '.sidegraph')) && existsSync(join(root, 'graphify-out', 'graph.json')),
      }
    },
    async setup(ctx) {
      const git = await ctx.requireTool('git', { label: 'Sidegraph', providers: ['Sidegraph'] })
      if (git.ok !== true) return { state: git.state, message: git.message, command: git.command }
      const graphify = await ctx.requireTool('graphify', { label: 'Sidegraph', providers: ['Sidegraph'] })
      if (graphify.ok !== true) return { state: graphify.state, message: graphify.message, command: graphify.command }
      const uv = await ctx.requireTool('uv', { label: 'Sidegraph', providers: ['Sidegraph'] })
      if (uv.ok !== true) return { state: uv.state, message: uv.message, command: uv.command }

      const version = ctx.provider?.upstreamVersion ?? '0.41.0'
      const storeDir = join(ctx.root, '.sidegraph')
      const graphFile = join(ctx.root, 'graphify-out', 'graph.json')
      const initShown = `uvx --from sidegraph==${version} --python 3.13 sidegraph-init --no-hooks --no-settings`

      // 1. Build / refresh the code graph.
      ctx.step('正在构建代码图谱（graphify update）…')
      const update = await ctx.exec('graphify', ['update', '.'], {
        cwd: ctx.root, timeoutMs: GRAPHIFY_UPDATE_TIMEOUT_MS, env: { GRAPHIFY_NO_AUTO_REFRESH: '1' },
      })
      throwIfAborted(ctx, update)
      let warning
      if (!update.ok) {
        if (!ctx.exists(graphFile)) {
          return { state: 'failed', message: failureText('代码图谱构建（graphify update）', update), command: 'graphify update .' }
        }
        warning = 'Graphify 更新失败，继续使用已有的 graphify-out/graph.json。'
      }

      // 2. Keep the generated graph out of git.
      ensureGitignoreEntry(ctx.root, 'graphify-out/')

      // 3. Store. --no-hooks: never write host/git hooks. --no-settings: never
      //    touch .claude/settings.json and never hit its interactive prompt.
      if (!ctx.exists(storeDir)) {
        ctx.step('正在初始化 Sidegraph 决策库（sidegraph-init）…')
        const init = await ctx.exec('uvx', [
          '--from', `sidegraph==${version}`, '--python', '3.13',
          'sidegraph-init', '--no-hooks', '--no-settings',
        ], { cwd: ctx.root, timeoutMs: SIDEGRAPH_INIT_TIMEOUT_MS, env: { GRAPHIFY_NO_AUTO_REFRESH: '1' } })
        throwIfAborted(ctx, init)
        if (!init.ok) return { state: 'failed', message: failureText('Sidegraph 决策库初始化（sidegraph-init）', init), command: initShown }
      }

      // 4. Verify both artifacts exist before the MCP instance starts.
      if (!ctx.exists(storeDir)) {
        return { state: 'failed', message: 'sidegraph-init 已结束，但没有生成 .sidegraph/ 目录。', command: initShown }
      }
      if (!ctx.exists(graphFile)) {
        return { state: 'failed', message: '没有找到 graphify-out/graph.json，代码图谱尚未生成。', command: 'graphify update .' }
      }
      return warning === undefined ? { state: 'ready' } : { state: 'ready', message: warning }
    },
  },
})
