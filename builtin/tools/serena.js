/**
 * Serena lifecycle: uv runner + per-project config and symbol index.
 *
 * It has no gating: the MCP server may start before this project's index is
 * ready. A failed index that still produced `.serena/project.yml` is reported
 * ready with a warning, as before.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineToolLifecycle } from '@morning-start/dsh-context-enhance-sdk/contracts'
import { REFRESH_MS, SERENA_INDEX_TIMEOUT_MS, failureText, throwIfAborted } from './shared.js'

export const serenaLifecycle = defineToolLifecycle({
  id: 'serena',
  title: 'Serena',
  machine: { requires: ['uv'] },
  project: {
    gated: false,
    refreshMs: REFRESH_MS,
    revision: 1,
    pins: { 'serena-agent': '2.1.0' },
    probe({ root }) {
      return { ok: existsSync(join(root, '.serena', 'project.yml')) }
    },
    async setup(ctx) {
      const uv = await ctx.requireTool('uv', { label: 'Serena', providers: ['Serena'] })
      if (uv.ok !== true) return { state: uv.state, message: uv.message, command: uv.command }
      const version = ctx.provider?.upstreamVersion ?? '2.1.0'
      const shown = `uvx --from serena-agent==${version} --python 3.13 serena project index .`
      ctx.step('正在建立 Serena 符号索引…')
      // `serena project index` also auto-creates .serena/project.yml,
      // project.local.yml, .gitignore and memories/ when the project is new.
      const result = await ctx.exec('uvx', [
        '--from', `serena-agent==${version}`, '--python', '3.13', 'serena', 'project', 'index', '.',
      ], { cwd: ctx.root, timeoutMs: SERENA_INDEX_TIMEOUT_MS })
      throwIfAborted(ctx, result)
      const marker = join(ctx.root, '.serena', 'project.yml')
      if (!result.ok) {
        if (ctx.exists(marker)) {
          return { state: 'ready', message: 'Serena 符号索引未完成，但项目配置已生成；MCP 仍可按需启动语言服务器。' }
        }
        return { state: 'failed', message: failureText('Serena 项目索引', result), command: shown }
      }
      if (!ctx.exists(marker)) {
        return { state: 'failed', message: 'Serena 命令已结束，但没有生成 .serena/project.yml。', command: shown }
      }
      return { state: 'ready' }
    },
  },
})
