/**
 * CodeGraph lifecycle: machine CLI + per-project index.
 *
 * It participates in machine prerequisites and project provisioning.
 * Runtime is a global MCP instance (see provider.json), whose first start is
 * gated on the current project's index being ready.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineToolLifecycle } from '../contract.js'
import {
  CODEGRAPH_INIT_TIMEOUT_MS,
  CODEGRAPH_SYNC_TIMEOUT_MS,
  REFRESH_MS,
  ensureCodegraphCli,
  failureText,
  throwIfAborted,
} from './shared.js'

export const codegraphLifecycle = defineToolLifecycle({
  id: 'codegraph',
  title: 'CodeGraph',
  machine: { requires: ['codegraph-cli'] },
  project: {
    gated: true,
    refreshMs: REFRESH_MS,
    revision: 1,
    pins: { codegraph: '1.6.7' },
    probe({ root }) {
      return { ok: existsSync(join(root, '.codegraph')) }
    },
    async setup(ctx) {
      const cli = await ensureCodegraphCli(ctx)
      if (cli.outcome !== undefined) return cli.outcome
      const indexDir = join(ctx.root, '.codegraph')
      const initialized = ctx.exists(indexDir)
      if (initialized) {
        ctx.step('正在同步 CodeGraph 索引…')
        const result = await ctx.exec('codegraph', ['sync', ctx.root], { cwd: ctx.root, timeoutMs: CODEGRAPH_SYNC_TIMEOUT_MS })
        throwIfAborted(ctx, result)
        if (!result.ok) return { state: 'failed', message: failureText('CodeGraph 索引同步', result), command: 'codegraph sync <project>' }
      } else {
        ctx.step('正在建立 CodeGraph 索引…')
        // -y: non-interactive; defaults only, no git hooks are installed.
        const result = await ctx.exec('codegraph', ['init', '-y', ctx.root], { cwd: ctx.root, timeoutMs: CODEGRAPH_INIT_TIMEOUT_MS })
        throwIfAborted(ctx, result)
        if (!result.ok) return { state: 'failed', message: failureText('CodeGraph 初始化', result), command: 'codegraph init -y <project>' }
      }
      if (!ctx.exists(indexDir)) {
        return { state: 'failed', message: 'CodeGraph 命令已结束，但没有生成 .codegraph/ 目录。', command: initialized ? 'codegraph sync <project>' : 'codegraph init -y <project>' }
      }
      return { state: 'ready' }
    },
  },
})
