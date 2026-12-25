/**
 * Install consent questions (kit).
 *
 * Copy is product-defaulted but fully overridable: pass `choices` (each
 * `{ key, label, description }`) to build a question in another language or
 * with another set of options. The four default keys map to stable actions:
 * `agent`, `manual`, `agent-always` (remember + agent), `skip`.
 *
 * The questioner port receives `{ agent, signal, question }` where `question`
 * is the built item `{ id, header, question, detail?, options }` and resolves
 * `{ selected: string[], custom?: string }` (or a ready `{ action, ... }`).
 * This module imports only node built-ins.
 */
import { randomUUID } from 'node:crypto'

export const INSTALL_ACTION = Object.freeze({
  agent: 'agent',
  manual: 'manual',
  always: 'agent-always',
  skip: 'skip',
})

/** Option labels are the answer values; keep them stable and unambiguous. */
export const INSTALL_CHOICES = Object.freeze([
  {
    key: 'agent',
    label: '让 Agent 安装',
    description: '由 Agent 在本机执行上面的安装命令，完成后自动继续初始化。',
  },
  {
    key: 'manual',
    label: '我自己安装',
    description: '不执行命令。你在终端自行安装后，回到「上下文增强」设置点「重新检查」。',
  },
  {
    key: 'agent-always',
    label: '总是让 Agent 自动安装',
    description: '由 Agent 在本机安装，并记住选择；以后同类工具缺失时直接自动安装。',
  },
  {
    key: 'skip',
    label: '跳过',
    description: '暂不安装，也不启动依赖它的 MCP 服务；随时可以在设置页重试。',
  },
])

/**
 * Build one question item. The install command is part of the detail so the
 * person can read (or copy) exactly what would run.
 *
 * @param {object} spec
 * @param {string} [spec.header]
 * @param {string} spec.question
 * @param {string} [spec.detail]
 * @param {string} [spec.command]
 * @param {string} [spec.commandLabel]
 * @param {Array<{key:string,label:string,description?:string}>} [spec.choices]
 */
export function buildInstallQuestion(spec = {}) {
  const { header, question, detail, command, commandLabel = '安装命令', choices } = spec
  const parts = []
  if (typeof detail === 'string' && detail.trim() !== '') parts.push(detail.trim())
  if (typeof command === 'string' && command !== '') {
    parts.push(`${commandLabel}：\n\`\`\`\n${command}\n\`\`\``)
  }
  const options = Array.isArray(choices) && choices.length > 0 ? choices : INSTALL_CHOICES
  return {
    id: `context-enhance-install-${randomUUID()}`,
    header: typeof header === 'string' && header !== '' ? header : '安装授权',
    question,
    ...(parts.length > 0 ? { detail: parts.join('\n\n') } : {}),
    options: options.map(choice => ({ label: choice.label, description: choice.description })),
  }
}

function normalizeAnswer(answer, choices) {
  if (answer === null || typeof answer !== 'object') return { action: 'manual', unavailable: true }
  // A questioner may short-circuit with a ready action (for example when the
  // host has no interactive question service).
  if (typeof answer.action === 'string') return answer
  const selected = Array.isArray(answer.selected) ? answer.selected.map(String) : []
  const custom = typeof answer.custom === 'string' && answer.custom.trim() !== '' ? answer.custom.trim() : undefined
  const choice = choices.find(candidate => selected.includes(candidate.label))
  if (choice !== undefined) {
    const isAlways = choice.key === 'agent-always' || choice.key === 'always'
    return {
      action: isAlways ? 'agent' : choice.key,
      ...(isAlways ? { remember: true } : {}),
      ...(custom !== undefined ? { custom } : {}),
    }
  }
  if (custom !== undefined) {
    // Free text cannot be executed safely (only the fixed install command may
    // run). Keep the text for the log and let the person install it.
    return { action: 'manual', custom }
  }
  // Empty selection without custom text is the protocol's "skipped" answer.
  return { action: 'skip' }
}

/**
 * Ask the person how a missing tool should be installed.
 *
 * Never throws for an unavailable questioner or a non-live agent: the caller
 * falls back to `manual` (state `needs-install`), which still shows the install
 * command and lets the person re-check after installing by hand.
 *
 * @param {object} options
 * @param {(request: object) => Promise<object>} [options.questioner]
 * @param {object} [options.agent]
 * @param {AbortSignal} [options.signal]
 * @param {object} [options.spec] question copy; the same fields as buildInstallQuestion
 * @returns {Promise<{ action: 'agent'|'manual'|'skip', remember?: boolean, custom?: string, unavailable?: boolean, error?: string }>}
 */
export async function askInstallChoice(options = {}) {
  const { questioner, agent, signal, choices, ...spec } = options
  if (typeof questioner !== 'function' || agent === undefined || agent === null) {
    return { action: 'manual', unavailable: true }
  }
  const item = buildInstallQuestion({ ...spec, choices })
  let answer
  try {
    answer = await questioner({ agent, signal, question: item })
  } catch (error) {
    return {
      action: 'manual',
      unavailable: true,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  return normalizeAnswer(answer, Array.isArray(choices) && choices.length > 0 ? choices : INSTALL_CHOICES)
}
