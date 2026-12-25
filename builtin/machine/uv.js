/**
 * Host tool: uv / uvx (the Python runner used by Serena and Sidegraph).
 *
 * Only implemented here: probe, the consent card copy, the official installer
 * command and the bin directories it leaves behind. Single-flight, consent
 * memory and the serial install lane belong to HostToolManager.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { defineHostTool } from '@morning-start/dsh-context-enhance-sdk/contracts'
import { lastLine, failureText, PROBE_TIMEOUT_MS, TOOL_INSTALL_TIMEOUT_MS } from '../tools/shared.js'

const UV_INSTALL_PS = 'irm https://astral.sh/uv/install.ps1 | iex'
const UV_INSTALL_SH = 'curl -LsSf https://astral.sh/uv/install.sh | sh'

/** Where the official uv installer puts uv / uvx. */
export function uvCandidateBinDirs() {
  const dirs = [join(homedir(), '.local', 'bin')]
  if (process.platform === 'win32') dirs.push(join(homedir(), '.cargo', 'bin'))
  if (typeof process.env.UV_INSTALL_DIR === 'string' && process.env.UV_INSTALL_DIR !== '') {
    dirs.unshift(process.env.UV_INSTALL_DIR)
  }
  return dirs
}

/** Add the directory where `uv tool install` placed its shims to the overlay. */
export async function addUvToolBin(ctx) {
  for (const dir of uvCandidateBinDirs()) ctx.addPath(dir)
  const result = await ctx.exec('uv', ['tool', 'dir', '--bin'], { timeoutMs: PROBE_TIMEOUT_MS })
  if (result.ok) {
    const dir = lastLine(result.stdout, 1024)
    if (dir !== '') ctx.addPath(dir)
  }
}

export const uvTool = defineHostTool({
  id: 'uv',
  title: 'uv 工具运行器',
  rememberKey: 'uv',
  probe(ctx) {
    return ctx.which('uv') !== undefined && ctx.which('uvx') !== undefined
  },
  command(ctx) {
    return ctx.platform === 'win32'
      ? `powershell -ExecutionPolicy ByPass -c "${UV_INSTALL_PS}"`
      : UV_INSTALL_SH
  },
  question() {
    return {
      header: 'uv 工具运行器安装授权',
      question: '初始化需要一个 uv 工具运行器，但当前 PATH 中没有找到 uv / uvx。是否让 Agent 安装 uv？',
      detail: 'uv 由 Astral 提供，安装后会在用户目录增加 uv 与 uvx 命令（不写入项目，也不需要管理员权限）。',
    }
  },
  async install(ctx) {
    const result = ctx.platform === 'win32'
      ? await ctx.exec('powershell', ['-NoProfile', '-ExecutionPolicy', 'ByPass', '-Command', UV_INSTALL_PS], { timeoutMs: TOOL_INSTALL_TIMEOUT_MS })
      : await ctx.exec('sh', ['-c', UV_INSTALL_SH], { timeoutMs: TOOL_INSTALL_TIMEOUT_MS })
    if (!result.ok) return { ok: false, message: failureText('uv 安装', result) }
    return { ok: true }
  },
  async afterInstall(ctx) {
    for (const dir of uvCandidateBinDirs()) ctx.addPath(dir)
  },
})
