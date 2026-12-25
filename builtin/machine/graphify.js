/**
 * Host tool: the Graphify engine (`graphifyy`), a uv tool used by Sidegraph.
 * It declares `requires: ['uv']`, so the manager resolves uv (asking /
 * installing once) before it probes or asks about Graphify itself.
 */
import { defineHostTool } from '@morning-start/dsh-context-enhance-sdk/contracts'
import { failureText, GRAPHIFY_VERSION, TOOL_INSTALL_TIMEOUT_MS } from '../tools/shared.js'
import { addUvToolBin } from './uv.js'

export const graphifyTool = defineHostTool({
  id: 'graphify',
  title: 'Graphify 引擎',
  rememberKey: 'graphify',
  requires: ['uv'],
  probe(ctx) {
    return ctx.which('graphify') !== undefined
  },
  command() {
    return `uv tool install "graphifyy==${GRAPHIFY_VERSION}"`
  },
  question() {
    return {
      header: 'Sidegraph 需要 Graphify 引擎',
      question: 'Sidegraph 需要 Graphify 引擎来构建代码图谱，但本机 PATH 中没有找到 graphify。是否让 Agent 安装？',
      detail: 'Graphify 用来生成 graphify-out/graph.json。安装会在 uv 的用户工具目录增加 graphify 命令（不写入项目，也不需要管理员权限）。',
    }
  },
  async install(ctx) {
    const install = await ctx.exec('uv', ['tool', 'install', `graphifyy==${GRAPHIFY_VERSION}`], {
      timeoutMs: TOOL_INSTALL_TIMEOUT_MS,
    })
    if (!install.ok) return { ok: false, message: failureText('Graphify 引擎安装', install) }
    return { ok: true }
  },
  async afterInstall(ctx) {
    await addUvToolBin(ctx)
  },
})
