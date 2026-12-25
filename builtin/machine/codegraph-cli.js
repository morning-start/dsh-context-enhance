/**
 * Host tool: the CodeGraph command line (`codegraph`), installed globally with
 * npm. Version pinned here and matching the CodeGraph provider (a unit test
 * asserts the manifest's upstreamVersion equals this constant).
 */
import { join } from 'node:path'
import { defineHostTool } from '@morning-start/dsh-context-enhance-sdk/contracts'
import { failureText, lastLine, PROBE_TIMEOUT_MS, TOOL_INSTALL_TIMEOUT_MS } from '../tools/shared.js'

export const CODEGRAPH_VERSION = '1.6.7'

async function addNpmGlobalBin(ctx) {
  const result = await ctx.exec('npm', ['prefix', '-g'], { timeoutMs: PROBE_TIMEOUT_MS })
  if (!result.ok) return
  const prefix = lastLine(result.stdout, 1024)
  if (prefix === '') return
  ctx.addPath(ctx.platform === 'win32' ? prefix : join(prefix, 'bin'))
}

export const codegraphCliTool = defineHostTool({
  id: 'codegraph-cli',
  title: 'CodeGraph 命令行工具',
  rememberKey: 'codegraph-cli',
  probe(ctx) {
    return ctx.which('codegraph') !== undefined
  },
  command() {
    return `npm install -g @colbymchenry/codegraph@${CODEGRAPH_VERSION}`
  },
  question() {
    return {
      header: 'CodeGraph 命令行工具安装授权',
      question: 'CodeGraph 需要命令行工具 codegraph，但当前 PATH 中没有找到。是否让 Agent 安装？',
      detail: 'CodeGraph 使用本机命令 codegraph 提供 MCP 服务并建立索引。安装后会增加一个全局 npm 命令（不写入项目）。',
    }
  },
  async install(ctx) {
    const install = await ctx.exec('npm', ['install', '-g', `@colbymchenry/codegraph@${CODEGRAPH_VERSION}`], {
      timeoutMs: TOOL_INSTALL_TIMEOUT_MS,
    })
    if (!install.ok) return { ok: false, message: failureText('CodeGraph 命令行工具安装', install) }
    return { ok: true }
  },
  async afterInstall(ctx) {
    if (ctx.which('codegraph') === undefined) await addNpmGlobalBin(ctx)
  },
})
