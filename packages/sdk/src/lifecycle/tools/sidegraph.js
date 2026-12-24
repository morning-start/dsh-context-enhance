/**
 * Sidegraph lifecycle: uv + git + Graphify prerequisites, then the project
 * graph, its `.gitignore` line and the decision store.
 *
 * Both artifacts are required: the MCP server is gated until
 * `.sidegraph/` and `graphify-out/graph.json` exist.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineToolLifecycle } from '../contract.js'
import {
  GRAPHIFY_UPDATE_TIMEOUT_MS,
  GRAPHIFY_VERSION,
  REFRESH_MS,
  SIDEGRAPH_INIT_TIMEOUT_MS,
  TOOL_INSTALL_TIMEOUT_MS,
  addUvToolBin,
  ensureGitignoreEntry,
  ensureUv,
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
      const version = ctx.provider?.upstreamVersion ?? '0.41.0'
      const storeDir = join(ctx.root, '.sidegraph')
      const graphFile = join(ctx.root, 'graphify-out', 'graph.json')
      const initShown = `uvx --from sidegraph==${version} --python 3.13 sidegraph-init --no-hooks --no-settings`

      // 1. Graphify engine (system-level tool: always ask before installing).
      if (ctx.which('graphify') === undefined) {
        const installCommand = `uv tool install "graphifyy==${GRAPHIFY_VERSION}"`
        const decision = await ctx.ask({
          header: 'Sidegraph 需要 Graphify 引擎',
          question: 'Sidegraph 需要 Graphify 引擎来构建代码图谱，但本机 PATH 中没有找到 graphify。是否让 Agent 安装？',
          detail: 'Graphify 用来生成 graphify-out/graph.json。安装会在 uv 的用户工具目录增加 graphify 命令（不写入项目，也不需要管理员权限）。',
          command: installCommand,
          rememberKey: 'graphify',
        })
        if (decision.action === 'skip') {
          return { state: 'skipped', message: '已跳过 Sidegraph 初始化：未安装 Graphify 引擎。', command: installCommand }
        }
        if (decision.action !== 'agent') {
          if (decision.custom !== undefined) ctx.log(`user note: ${decision.custom}`)
          return {
            state: 'needs-install',
            message: '请先安装 Graphify 引擎，然后点击「重新检查」。',
            command: installCommand,
          }
        }
        const uv = await ensureUv(ctx, 'Sidegraph')
        if (uv.outcome !== undefined) return uv.outcome
        ctx.step('正在安装 Graphify 引擎…')
        const install = await ctx.exec('uv', ['tool', 'install', `graphifyy==${GRAPHIFY_VERSION}`], {
          cwd: ctx.root, timeoutMs: TOOL_INSTALL_TIMEOUT_MS,
        })
        throwIfAborted(ctx, install)
        if (!install.ok) return { state: 'failed', message: failureText('Graphify 引擎安装', install), command: installCommand }
        await addUvToolBin(ctx)
        if (ctx.which('graphify') === undefined) {
          return {
            state: 'failed',
            message: 'Graphify 安装命令已结束，但仍未在 PATH 中找到 graphify。请重新打开 DSH 或手动确认安装位置。',
            command: installCommand,
          }
        }
      }

      // 2. Build / refresh the code graph.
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

      // 3. Keep the generated graph out of git.
      ensureGitignoreEntry(ctx.root, 'graphify-out/')

      // 4. Store. --no-hooks: never write host/git hooks. --no-settings: never
      //    touch .claude/settings.json and never hit its interactive prompt.
      if (!ctx.exists(storeDir)) {
        const uv = await ensureUv(ctx, 'Sidegraph')
        if (uv.outcome !== undefined) return uv.outcome
        ctx.step('正在初始化 Sidegraph 决策库（sidegraph-init）…')
        const init = await ctx.exec('uvx', [
          '--from', `sidegraph==${version}`, '--python', '3.13',
          'sidegraph-init', '--no-hooks', '--no-settings',
        ], { cwd: ctx.root, timeoutMs: SIDEGRAPH_INIT_TIMEOUT_MS, env: { GRAPHIFY_NO_AUTO_REFRESH: '1' } })
        throwIfAborted(ctx, init)
        if (!init.ok) return { state: 'failed', message: failureText('Sidegraph 决策库初始化（sidegraph-init）', init), command: initShown }
      }

      // 5. Verify both artifacts exist before the MCP instance starts.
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
