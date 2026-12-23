/**
 * Installation questions shown through DSH's own `userQuestions` service.
 *
 * A missing system tool is the one moment auto-initialization asks the person:
 * the command is shown and they choose whether the Agent runs it or whether
 * they install it themselves. The question uses the same native question card
 * as `ask_user_question`, scoped to the live root agent using the provider.
 */
import { randomUUID } from 'node:crypto'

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
 * Build one native user-question item. The install command is part of the
 * detail so the person can read (or copy) exactly what would run.
 */
export function buildInstallQuestion({ header, question, detail, command, commandLabel = '安装命令' }) {
  const parts = []
  if (typeof detail === 'string' && detail.trim() !== '') parts.push(detail.trim())
  if (typeof command === 'string' && command !== '') {
    parts.push(`${commandLabel}：\n\`\`\`\n${command}\n\`\`\``)
  }
  return {
    id: `context-enhance-install-${randomUUID()}`,
    header: typeof header === 'string' && header !== '' ? header : '安装授权',
    question,
    ...(parts.length > 0 ? { detail: parts.join('\n\n') } : {}),
    options: INSTALL_CHOICES.map(choice => ({ label: choice.label, description: choice.description })),
  }
}

/**
 * Ask the person how a missing tool should be installed.
 *
 * Never throws for an unavailable question service or a non-live agent: the
 * caller falls back to `manual` (state `needs-install`), which still shows the
 * install command and lets the person re-check after installing by hand.
 *
 * @returns {Promise<{ action: 'agent'|'manual'|'skip', remember?: boolean, custom?: string, unavailable?: boolean, error?: string }>}
 */
export async function askInstallChoice({ userQuestions, agent, signal, ...question }) {
  if (userQuestions === undefined || userQuestions === null || typeof userQuestions.ask !== 'function' || agent === undefined || agent === null) {
    return { action: 'manual', unavailable: true }
  }
  const item = buildInstallQuestion(question)
  let answer
  try {
    answer = await userQuestions.ask({ agent, signal, questions: [item] })
  } catch (error) {
    return {
      action: 'manual',
      unavailable: true,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  const items = Array.isArray(answer?.answers) ? answer.answers : []
  const reply = items.find(entry => entry?.id === item.id) ?? items[0]
  const selected = Array.isArray(reply?.selected) ? reply.selected.map(String) : []
  const custom = typeof reply?.custom === 'string' && reply.custom.trim() !== '' ? reply.custom.trim() : undefined
  const choice = INSTALL_CHOICES.find(candidate => selected.includes(candidate.label))
  if (choice !== undefined) {
    return {
      action: choice.key === 'agent-always' ? 'agent' : choice.key,
      ...(choice.key === 'agent-always' ? { remember: true } : {}),
      ...(custom !== undefined ? { custom } : {}),
    }
  }
  if (custom !== undefined) {
    // Free text cannot be executed safely (only the fixed install command
    // may run). Keep the text for the log and let the person install it.
    return { action: 'manual', custom }
  }
  // Empty selection without custom text is the protocol's "skipped" answer.
  return { action: 'skip' }
}
