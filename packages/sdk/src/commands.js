/**
 * `/enhance` — the human command plane for project initialization.
 *
 *   /enhance init [provider ...] [--refresh]
 *   /enhance status [provider ...]
 *   /enhance retry [provider ...]
 *   /enhance cancel [provider ...]
 *   /enhance help
 *
 * DSH's `commands` registry runs the handler directly against the receiving
 * agent (no model message is created) and renders the returned text in the
 * UI. Every subcommand delegates to the same hub lifecycle methods the
 * settings page / a future agent tool use; this file only parses input and
 * formats the terminal state.
 */
const SUBCOMMANDS = new Set(['init', 'status', 'retry', 'cancel'])
const USAGE = '用法：/enhance init|status|retry|cancel [provider ...] [--refresh]'

const STATE_LABELS = {
  ready: '已就绪',
  failed: '失败',
  'needs-install': '待安装',
  skipped: '已跳过',
  cancelled: '已取消',
  checking: '检查中',
  asking: '等待授权',
  running: '初始化中',
  pending: '未初始化',
  disabled: '未开启',
}

/**
 * Parse the raw command input.
 * @returns {{ ok: true, subcommand: string, providerIds: string[], refresh: boolean } | { ok: false, error: string }}
 */
export function parseEnhanceCommand(rawInput) {
  const tokens = String(rawInput ?? '').trim().split(/\s+/).filter(token => token !== '')
  if (tokens.length === 0) return { ok: true, subcommand: 'help', providerIds: [], refresh: false }
  let subcommand = tokens[0].toLowerCase()
  if (subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    return { ok: true, subcommand: 'help', providerIds: [], refresh: false }
  }
  if (!SUBCOMMANDS.has(subcommand)) {
    return { ok: false, error: `未知的子命令「${tokens[0]}」。${USAGE}` }
  }
  const providerIds = []
  let refresh = false
  for (const token of tokens.slice(1)) {
    if (token === '--refresh') {
      if (subcommand !== 'init') return { ok: false, error: `--refresh 只用于 init。${USAGE}` }
      refresh = true
      continue
    }
    if (token.startsWith('-')) return { ok: false, error: `未知的选项「${token}」。${USAGE}` }
    providerIds.push(token.toLowerCase())
  }
  return { ok: true, subcommand, providerIds, refresh }
}

export function helpText() {
  return [
    '上下文增强 · 项目初始化',
    '',
    '  /enhance init [provider ...] [--refresh]   初始化当前项目里所有已开启的功能（已就绪的跳过）',
    '  /enhance status [provider ...]             只读查看初始化状态',
    '  /enhance retry [provider ...]              重试失败 / 待安装 / 已跳过的项目',
    '  /enhance cancel [provider ...]             取消当前项目里进行中的初始化',
    '',
    '不带 provider 表示所有已开启且支持项目初始化的功能；--refresh 连已就绪的也重跑。',
    '初始化只使用已开启的功能；缺系统工具时会先弹出授权卡片（每种工具一次）。',
  ].join('\n')
}

function labelOf(entry) {
  if (entry.state === 'running' && typeof entry.step === 'string' && entry.step !== '' && entry.step !== 'running') {
    return `${STATE_LABELS.running}（${entry.step}）`
  }
  return STATE_LABELS[entry.state] ?? String(entry.state ?? '未知')
}

function pad(text, width) {
  // CJK characters occupy two columns in a terminal; count by code point weight
  // so the name column stays readable in both terminals and the web UI.
  let used = 0
  for (const ch of String(text)) used += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1
  return String(text) + ' '.repeat(Math.max(1, width - used))
}

function row(entry) {
  return `  ${pad(entry.name ?? entry.providerId, 14)}${labelOf(entry)}`
}

function detailLines(entry) {
  const lines = []
  if (typeof entry.message === 'string' && entry.message !== '') lines.push(`  ${' '.repeat(16)}${entry.message}`)
  if ((entry.state === 'failed' || entry.state === 'needs-install') && typeof entry.command === 'string' && entry.command !== '') {
    lines.push(`  ${' '.repeat(16)}命令：${entry.command}`)
  }
  return lines
}

function header(result) {
  const where = result.root ?? result.cwd
  return where === undefined ? '上下文增强 · 项目初始化' : `上下文增强 · 项目初始化  ${where}`
}

function noSetupLines(noSetup) {
  return (noSetup ?? []).map(entry => `  ${pad(entry.name ?? entry.providerId, 14)}无需项目初始化（${entry.enabled === false ? '未开启' : '没有项目阶段'}）`)
}

function formatEntries(result, extra) {
  const lines = [header(result)]
  if (result.results.length === 0 && !(result.noSetup ?? []).some(entry => entry.enabled !== false)) {
    lines.push('', '没有已开启且支持项目初始化的功能。')
  } else {
    lines.push('')
    for (const entry of result.results) {
      const suffix = extra?.suffix?.(entry) ?? ''
      lines.push(row(entry) + suffix)
      lines.push(...detailLines(entry))
    }
    for (const line of noSetupLines(result.noSetup)) lines.push(line)
  }
  return lines
}

function errorHint(entries) {
  const bad = entries.filter(entry => entry.state === 'failed' || entry.state === 'needs-install')
  if (bad.length === 0) return null
  const ids = bad.map(entry => entry.providerId).join(' ')
  return `可运行 /enhance retry ${ids} 重试；完整日志见 设置 → 上下文增强。`
}

function formatInit(result, { refresh = false } = {}) {
  const lines = formatEntries(result, {
    suffix: entry => (entry.reused === true ? '（本次跳过）' : entry.state === 'ready' ? (refresh ? '（已刷新）' : '') : ''),
  })
  if (result.results.length > 0) {
    const ready = result.results.filter(entry => entry.state === 'ready').length
    const total = result.results.length
    lines.push('', `共 ${total} 个功能：${ready} 个已就绪${ready === total ? '。' : `，${total - ready} 个未就绪。`}`)
    const hint = errorHint(result.results)
    if (hint !== null) lines.push(hint)
  }
  const ok = result.results.every(entry => entry.state === 'ready' || entry.state === 'skipped')
  return { kind: ok ? 'success' : 'error', text: lines.join('\n') }
}

function formatStatus(result) {
  const lines = formatEntries(result)
  if (result.results.length > 0) {
    const pending = result.results.filter(entry => entry.state !== 'ready')
    if (pending.length > 0) {
      lines.push('', '有尚未就绪的功能：运行 /enhance init 进行初始化；失败/待装项可运行 /enhance retry。')
      lines.push('（重启宿主后、尚未初始化过的项目在本次进程里会显示「未初始化」，以 /enhance init 的结果为准。）')
    } else {
      lines.push('', '全部已就绪。')
    }
  }
  return { kind: 'success', text: lines.join('\n') }
}

function formatCancel(result) {
  if (result.cancelled.length === 0) return { kind: 'success', text: '没有正在进行中的初始化任务。' }
  const names = result.cancelled.map(entry => entry.name ?? entry.providerId).join('、')
  return { kind: 'success', text: `已取消 ${result.cancelled.length} 个初始化任务：${names}。已生成的文件不会删除，可稍后重新运行 /enhance init。` }
}

/**
 * The DSH command definition. Exported separately so tests can drive the
 * handler with a fake hub without a running Host.
 */
export function createEnhanceCommand(hub) {
  return {
    name: 'enhance',
    description: '初始化当前项目的上下文增强功能（CodeGraph / Serena / Sidegraph）',
    input: { hint: '[init|status|retry|cancel] [provider ...] [--refresh]' },
    async handler(invocation) {
      const agent = invocation?.agent
      const parsed = parseEnhanceCommand(invocation?.rawInput)
      if (!parsed.ok) return { kind: 'error', text: parsed.error }
      if (parsed.subcommand === 'help') return { kind: 'success', text: helpText() }
      if (agent === undefined || agent === null) {
        return { kind: 'error', text: '这条命令需要一个会话（没有收到 agent）；请在会话中运行 /enhance。' }
      }
      const options = {
        agent,
        ...(parsed.providerIds.length > 0 ? { providerIds: parsed.providerIds } : {}),
      }
      try {
        if (parsed.subcommand === 'init') {
          const result = await hub.initProject({ ...options, refresh: parsed.refresh })
          return formatInit(result, { refresh: parsed.refresh })
        }
        if (parsed.subcommand === 'status') {
          return formatStatus(hub.projectInitStatus(options))
        }
        if (parsed.subcommand === 'retry') {
          return formatInit(await hub.retryProjectInit(options))
        }
        const result = await hub.cancelProjectInit(options)
        return formatCancel(result)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { kind: 'error', text: `上下文增强 · 项目初始化失败：${message}` }
      }
    },
  }
}

/**
 * Register `/enhance` when the Host has a command registry. Optional: hosts
 * without one (headless runs) simply do not get the command and the plugin
 * keeps working.
 */
export function registerCommands(ctx, hub) {
  if (ctx === null || ctx === undefined || typeof ctx.inject !== 'function') return false
  ctx.inject(['commands'], commandCtx => {
    const commands = commandCtx?.commands
    if (commands === undefined || commands === null || typeof commands.register !== 'function') return
    commandCtx.effect(() => commands.register(createEnhanceCommand(hub)), 'context-enhance: /enhance command')
  })
  return true
}
