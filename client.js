/**
 * Context Enhance — client half.
 *
 * A Settings section ("Context enhance") listing every provider the Host
 * catalog loaded. One switch per provider toggles its MCP server and skills
 * together. The page talks to its own authenticated Host routes
 * (/api/context-enhance/*); the Host owns persistence and registration.
 */
window.__ModuleLoader__.load({
  id: '@morning-start/dsh-context-enhance',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'context-enhance'
    const ENTRY_ID = 'context-enhance'

    const EN = {
      'nav.title': 'Context enhance',
      'page.title': 'Context enhance',
      'page.intro': 'Enable the context providers you want. Turning a switch on is also consent for that provider to set itself up: on first use it indexes the project, generates its config and refreshes when needed. If a system tool is missing you are shown the install command and choose whether the Agent installs it or you do. Each switch manages that provider\'s MCP tools and skills together.',
      'page.note': 'Switches take effect for new model turns. Each provider starts according to its loading policy on the session\'s first model turn; a provider that needs an index or graph waits for its background setup to finish. Setup runs in the background and is shown under the status line. Idle instances are reclaimed automatically.',
      'page.loading': 'Reading providers…',
      'badge.skills': '{count} skills',
      'meta.tested': 'tested with',
      'link.homepage': 'Open the upstream repository or website for {name}',
      'action.enable': 'Enable {name}',
      'action.disable': 'Disable {name}',
      'action.retry': 'Retry connection',
      'action.saving': 'Saving…',
      'status.off': 'Off',
      'status.offDetail': 'MCP server and skills are not loaded.',
      'status.starting': 'Connecting MCP…',
      'status.ready': 'MCP connected · {count} tools',
      'status.readyNoCount': 'MCP connected',
      'status.reconnecting': 'MCP reconnecting…',
      'status.failed': 'MCP connection failed: {message}',
      'status.error': 'Could not enable: {message}',
      'status.waiting': 'Enabled · waiting for first use',
      'source.external': 'Reusing an MCP server already configured in this profile',
      'skills.loaded': '{count} skills registered',
      'error.load': 'Could not read provider state: {message}',
      'error.save': 'Could not save: {message}',
      'error.unauthorized': 'The session is not authorized. Reopen this page from the app.',
      'problems.title': 'Provider definitions that failed to load',
      'empty.title': 'No providers in the catalog',
      'empty.body': 'Add a folder under providers/ in the plugin to add another project.',
      'settings.unavailable': 'This host has no writable settings service; switches cannot be saved here.',
      'stats.saved': 'Saved about {saved}',
      'stats.intercepted': '{count} intercepted',
      'stats.indexed': '{count} indexed',
      'stats.resumed': '{count} resumed after compaction',
      'init.checking': 'Checking setup…',
      'init.asking': 'Waiting for your answer in the session…',
      'init.running': 'Setting up: {step}',
      'init.ready': 'Setup complete',
      'init.failed': 'Setup failed: {message}',
      'init.needsInstall': 'Needs an install first',
      'init.skipped': 'Setup skipped',
      'init.retry': 'Retry setup',
      'init.check': 'I installed it — re-check',
      'init.command': 'Run this in a terminal',
      'init.log': 'View setup log',
      'setup.checking': 'Checking setup…',
      'setup.asking': 'Waiting for your answer in the session…',
      'setup.running': 'Setting up: {step}',
      'setup.ready': 'Setup complete',
      'setup.refreshing': 'Refreshing: {step}',
      'setup.readyWarning': 'Setup complete · {warning}',
      'setup.failed': 'Setup failed: {message}',
      'setup.needsInstall': 'Needs an install first',
      'setup.skipped': 'Setup skipped',
      'setup.cancelled': 'Setup cancelled',
      'setup.pending': 'Not initialized yet',
      'setup.disabled': 'Off',
      'setup.noProjectStage': 'No project setup needed (session-level)',
      'project.title': 'Project setup',
      'project.storageMemory': 'Setup history is kept for this host session only (storage unavailable).',
      'project.empty': 'No project yet. Run /enhance init in a session, or send a message in a project to register it here.',
      'project.counts': '{ready} of {total} ready',
      'project.initAll': 'Initialize all enabled',
      'project.refreshAll': 'Refresh all',
      'project.cancelAll': 'Cancel running setup',
      'project.init': 'Initialize',
      'project.retry': 'Retry',
      'project.refresh': 'Refresh',
      'project.cancel': 'Cancel',
      'a11y.project': 'Project setup',
      'limits.title': 'Advanced limits',
      'limits.desc': 'Thresholds for the tool pipeline and idle reclamation on this host. Saved values apply from the next tool call or idle period.',
      'limits.readDeny': 'Whole-file read limit (bytes)',
      'limits.replaceTrigger': 'Index large results over (bytes)',
      'limits.idleTtl': 'Idle reclaim time (minutes)',
      'limits.save': 'Save limits',
      'limits.saved': 'Limits saved',
      'limits.invalid': 'Enter a whole number inside the allowed range.',
      'footer.version': 'Context enhance {version}',
      'a11y.page': 'Context enhance providers',
    }

    const ZH = {
      'nav.title': '上下文增强',
      'page.title': '上下文增强',
      'page.intro': '按需开启上下文增强 Provider。打开开关即表示同意该 Provider 自动完成自身初始化：首次使用时建立索引、生成项目配置并按需刷新。若缺少系统级工具，会展示安装命令，由你选择让 Agent 安装还是自己安装。每个开关同时管理该 Provider 的 MCP 工具与技能。',
      'page.note': '开关对新发起的模型回合生效。每个 Provider 按自己的加载策略在会话首次发起模型回合时启动；需要索引或图谱的 Provider 会等后台初始化完成后才启动 MCP。初始化在后台进行，进度显示在状态行下方。空闲实例会自动回收。',
      'page.loading': '正在读取 Provider…',
      'badge.skills': '{count} 个技能',
      'meta.tested': '适配版本',
      'link.homepage': '打开 {name} 的原始仓库或官网',
      'action.enable': '开启 {name}',
      'action.disable': '关闭 {name}',
      'action.retry': '重试连接',
      'action.saving': '处理中…',
      'status.off': '未开启',
      'status.offDetail': 'MCP 服务与技能均未载入。',
      'status.starting': '正在连接 MCP…',
      'status.ready': 'MCP 已连接 · {count} 个工具',
      'status.readyNoCount': 'MCP 已连接',
      'status.reconnecting': 'MCP 正在重连…',
      'status.failed': 'MCP 连接失败：{message}',
      'status.error': '开启失败：{message}',
      'status.waiting': '已开启 · 等待首次使用',
      'source.external': '正在复用此配置中已有的同名 MCP 服务',
      'skills.loaded': '已载入 {count} 个技能',
      'error.load': '读取状态失败：{message}',
      'error.save': '保存失败：{message}',
      'error.unauthorized': '会话未授权，请从应用内重新打开此页面。',
      'problems.title': '以下 Provider 定义未能加载',
      'empty.title': '目录里还没有 Provider',
      'empty.body': '在插件的 providers/ 下添加一个文件夹即可接入更多项目。',
      'settings.unavailable': '当前宿主没有可写的设置服务，开关无法保存。',
      'stats.saved': '已节省约 {saved}',
      'stats.intercepted': '拦截 {count} 次',
      'stats.indexed': '索引 {count} 次',
      'stats.resumed': '压缩后恢复 {count} 次',
      'init.checking': '正在检查初始化状态…',
      'init.asking': '等待你在会话中确认安装…',
      'init.running': '正在初始化：{step}',
      'init.ready': '初始化完成',
      'init.failed': '初始化失败：{message}',
      'init.needsInstall': '需要先安装',
      'init.skipped': '已跳过初始化',
      'init.retry': '重试初始化',
      'init.check': '我已安装，重新检查',
      'init.command': '请在终端执行',
      'init.log': '查看初始化日志',
      'setup.checking': '正在检查初始化状态…',
      'setup.asking': '等待你在会话中确认安装…',
      'setup.running': '正在初始化：{step}',
      'setup.ready': '初始化完成',
      'setup.refreshing': '正在刷新：{step}',
      'setup.readyWarning': '初始化完成 · {warning}',
      'setup.failed': '初始化失败：{message}',
      'setup.needsInstall': '需要先安装',
      'setup.skipped': '已跳过初始化',
      'setup.cancelled': '初始化已取消',
      'setup.pending': '尚未初始化',
      'setup.disabled': '未开启',
      'setup.noProjectStage': '无需项目初始化（会话级）',
      'project.title': '项目初始化',
      'project.storageMemory': '初始化记录只保存在本次宿主进程内（存储服务不可用）。',
      'project.empty': '还没有项目记录。在会话里运行 /enhance init，或在某个项目里发一条消息后就会出现在这里。',
      'project.counts': '{total} 个功能中 {ready} 个已就绪',
      'project.initAll': '初始化全部已开启功能',
      'project.refreshAll': '全部刷新',
      'project.cancelAll': '取消进行中的初始化',
      'project.init': '初始化',
      'project.retry': '重试',
      'project.refresh': '刷新',
      'project.cancel': '取消',
      'a11y.project': '项目初始化',
      'limits.title': '高级设置',
      'limits.desc': '本机工具管线的拦截阈值与空闲回收时间。保存后从下一次工具调用或下一个空闲周期开始生效。',
      'limits.readDeny': '整文件读取拦截阈值（字节）',
      'limits.replaceTrigger': '大结果索引阈值（字节）',
      'limits.idleTtl': '空闲回收时间（分钟）',
      'limits.save': '保存设置',
      'limits.saved': '设置已保存',
      'limits.invalid': '请输入允许范围内的整数。',
      'footer.version': '上下文增强 {version}',
      'a11y.page': '上下文增强 Provider 列表',
    }

    const STYLES = `
.ce-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-bottom: 8px;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit);
  font-size: 14px;
  line-height: 22px;
}
.ce-header { display: flex; flex-direction: column; gap: 6px; }
.ce-title { margin: 0; font-size: 16px; font-weight: 500; line-height: 24px; }
.ce-intro { margin: 0; color: var(--dsw-alias-label-secondary); }
.ce-list { display: flex; flex-direction: column; gap: 12px; }
.ce-card {
  box-sizing: border-box;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 18px;
  border: .5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border));
  border-radius: var(--dsw-radius-xl, 12px);
  background: var(--dsw-alias-bg-layer-1, transparent);
}
.ce-card-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 6px; }
.ce-card-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ce-card-title-group { display: inline-flex; align-items: center; gap: 3px; }
.ce-card-title { margin: 0; font-size: 15px; font-weight: 600; line-height: 22px; }
.ce-homepage-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  color: var(--dsw-alias-label-tertiary);
  text-decoration: none;
  transition: color .15s ease, background-color .15s ease;
}
.ce-homepage-link:hover {
  color: var(--dsw-alias-brand-text, var(--dsw-alias-brand-primary));
  background: var(--dsw-alias-interactive-bg-hover);
}
.ce-homepage-link:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.ce-homepage-link svg { display: block; width: 14px; height: 14px; }
.ce-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border: .5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border));
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}
.ce-badge-scope {
  border-color: currentColor;
  color: var(--dsw-alias-brand-text, var(--dsw-alias-brand-primary));
  font-weight: 500;
}
.ce-badge-category {
  border-color: currentColor;
  color: var(--dsw-alias-label-secondary);
  font-weight: 500;
}
.ce-badge-category[data-category='saving'] { color: var(--dsw-alias-state-success-primary, #22946e); }
.ce-badge-category[data-category='guard'] { color: var(--dsw-alias-state-warning-primary, #c98a1b); }
.ce-badge-risk {
  border-color: currentColor;
  color: var(--dsw-alias-label-error, var(--dsw-alias-state-error-primary, #c94a4a));
}
.ce-card-desc { margin: 0; color: var(--dsw-alias-label-primary); }
.ce-card-meta { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ce-card-req { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ce-status { display: flex; align-items: center; gap: 6px; margin-top: 2px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.ce-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-label-quaternary, #8a8a8a); }
.ce-status-ok .ce-dot { background: var(--dsw-alias-state-success-primary, #22946e); }
.ce-status-busy .ce-dot, .ce-status-warn .ce-dot { background: var(--dsw-alias-state-warning-primary, #c98a1b); }
.ce-status-bad .ce-dot { background: var(--dsw-alias-state-error-primary, #c94a4a); }
.ce-status-bad .ce-status-text { color: var(--dsw-alias-label-error, var(--dsw-alias-state-error-primary)); }
.ce-status-text { min-width: 0; overflow-wrap: anywhere; }
.ce-card-detail { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.ce-bootstrap { display: flex; align-items: flex-start; gap: 6px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.ce-bootstrap .ce-dot { margin-top: 5px; }
.ce-bootstrap-ok .ce-dot { background: var(--dsw-alias-state-success-primary, #22946e); }
.ce-bootstrap-busy .ce-dot, .ce-bootstrap-warn .ce-dot { background: var(--dsw-alias-state-warning-primary, #c98a1b); }
.ce-bootstrap-bad .ce-dot { background: var(--dsw-alias-state-error-primary, #c94a4a); }
.ce-bootstrap-bad .ce-bootstrap-text { color: var(--dsw-alias-label-error, var(--dsw-alias-state-error-primary)); }
.ce-bootstrap-text { min-width: 0; overflow-wrap: anywhere; }
.ce-bootstrap-command { display: flex; flex-direction: column; gap: 3px; }
.ce-bootstrap-command-label { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ce-command {
  display: block;
  box-sizing: border-box;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, .08));
  color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
.ce-bootstrap-log { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.ce-bootstrap-log summary { cursor: pointer; }
.ce-command-log {
  margin: 6px 0 0;
  padding: 8px;
  max-height: 180px;
  overflow: auto;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, .08));
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 16px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
.ce-card-stats { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
.ce-limits { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border: .5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border)); border-radius: var(--dsw-radius-xl, 12px); }
.ce-limits-title { margin: 0; font-size: 13px; font-weight: 600; line-height: 20px; }
.ce-limits-desc { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ce-limits-grid { display: flex; flex-wrap: wrap; gap: 12px; }
.ce-limit-field { display: flex; flex-direction: column; gap: 4px; flex: 1 1 180px; min-width: 160px; }
.ce-limit-label { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.ce-limit-input {
  box-sizing: border-box;
  height: 30px;
  padding: 0 8px;
  border: .5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border));
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, transparent);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.ce-limit-input:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.ce-limits-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.ce-limits-saved { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.ce-warnings { margin: 0; padding-left: 18px; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ce-actions { display: flex; gap: 8px; margin-top: 2px; }
.ce-button {
  box-sizing: border-box;
  height: 30px;
  padding: 0 12px;
  border: .5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border));
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, transparent);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
}
.ce-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.ce-button:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.ce-button:disabled { opacity: .5; cursor: default; }
.ce-switch {
  position: relative;
  flex: none;
  box-sizing: border-box;
  width: 40px;
  height: 24px;
  margin-top: 2px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: var(--dsw-alias-border-l2, rgba(128, 128, 128, .45));
  cursor: pointer;
  transition: background-color .15s ease;
}
.ce-switch[aria-checked='true'] { background: var(--dsw-alias-brand-primary, #4d6bfe); }
.ce-switch:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.ce-switch:disabled { opacity: .65; cursor: default; }
.ce-switch-thumb {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--dsw-static-neutral-00, #ffffff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .25);
  transition: transform .15s ease;
}
.ce-switch[aria-checked='true'] .ce-switch-thumb { transform: translateX(16px); }
.ce-banner {
  box-sizing: border-box;
  display: flex;
  gap: 8px;
  padding: 10px 12px;
  border: .5px solid var(--dsw-alias-state-error-primary, #c94a4a);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, transparent);
  color: var(--dsw-alias-label-error, var(--dsw-alias-state-error-primary));
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.ce-loading { margin: 0; color: var(--dsw-alias-label-secondary); }
.ce-empty { display: flex; flex-direction: column; gap: 6px; padding: 16px 18px; border: .5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border)); border-radius: var(--dsw-radius-xl, 12px); }
.ce-empty-title { margin: 0; font-weight: 600; }
.ce-empty-body { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.ce-problems { display: flex; flex-direction: column; gap: 6px; }
.ce-problems-title { margin: 0; color: var(--dsw-alias-label-error, var(--dsw-alias-state-error-primary)); font-size: 12px; font-weight: 600; line-height: 18px; }
.ce-problems-list { margin: 0; padding-left: 18px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.ce-footnote { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ce-footer { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.ce-section-title { margin: 0; font-size: 14px; font-weight: 600; color: var(--dsw-alias-label-primary, inherit); }
.ce-projects { display: flex; flex-direction: column; gap: 10px; }
.ce-project { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border: .5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border)); border-radius: var(--dsw-radius-xl, 12px); }
.ce-project-head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; flex-wrap: wrap; }
.ce-project-root { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.ce-project-summary { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.ce-project-actions, .ce-project-buttons { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.ce-project-row { display: flex; flex-direction: column; gap: 6px; padding-top: 10px; border-top: .5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2, transparent)); }
.ce-project-row-head { display: flex; justify-content: space-between; gap: 10px; align-items: center; flex-wrap: wrap; }
.ce-project-name { font-weight: 600; font-size: 13px; }
.ce-project-state { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.ce-project-state-text { overflow-wrap: anywhere; }
.ce-project-empty { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ce-button-sm { padding: 2px 8px; font-size: 12px; line-height: 18px; }
@media (max-width: 520px) {
  .ce-card { padding: 14px; gap: 12px; }
}
`

    function createNavIcon(React) {
      return function ContextEnhanceNavIcon(props) {
        const size = props && Number.isFinite(props.size) && props.size > 0 ? props.size : 16
        return h('svg', {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        }, [
          h('path', { key: 'a', d: 'M2.5 4.5h11' }),
          h('path', { key: 'b', d: 'M4.25 8h7.5' }),
          h('path', { key: 'c', d: 'M6 11.5h4' }),
          h('path', { key: 'd', d: 'M8 13.75v1.5M7.25 14.5h1.5', strokeWidth: 1.2, opacity: 0.85 }),
        ])
      }
    }

    function createHomepageIcon() {
      return h('svg', {
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, [
        h('path', { key: 'arrow', d: 'M9.25 2.75h4v4' }),
        h('path', { key: 'diagonal', d: 'M13.25 2.75 7.75 8.25' }),
        h('path', { key: 'box', d: 'M11.75 9.5v2.25a1.25 1.25 0 0 1-1.25 1.25H4a1.25 1.25 0 0 1-1.25-1.25V5.25A1.25 1.25 0 0 1 4 4h2.25' }),
      ])
    }

    function routeBase() {
      try {
        const base = document.querySelector('base[href]')
        if (!base) return ''
        const pathname = new URL(base.getAttribute('href') || './', document.baseURI).pathname.replace(/\/+$/, '')
        return pathname === '/' ? '' : pathname
      } catch {
        return ''
      }
    }

    function createSettingsPage({ locale, t }) {
      function pick(value, lang) {
        if (value === null || typeof value !== 'object') return ''
        return String(value[lang] ?? value.en ?? value.zh ?? '')
      }

      /** Replace `{name}` placeholders; unknown names are left untouched. */
      function format(template, values) {
        return String(template).replace(/\{(\w+)\}/g, (match, key) => (
          Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
        ))
      }

      /** Compact binary-size text for the savings line. */
      function formatBytes(value) {
        const n = Number(value)
        if (!Number.isFinite(n) || n <= 0) return '0 B'
        if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB'
        if (n >= 1024) return (n / 1024).toFixed(1) + ' KB'
        return Math.round(n) + ' B'
      }

      function describeError(error) {
        const code = error && error.code
        if (code === 'UNAUTHORIZED') return t('error.unauthorized')
        return t('error.save', { message: error && error.message ? error.message : String(error) })
      }

      return function ContextEnhanceSettings() {
        const localeSnapshot = React.useSyncExternalStore(
          callback => locale.subscribe(callback),
          () => locale.getSnapshot(),
          () => locale.getSnapshot(),
        )
        const lang = String(localeSnapshot.active || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en'

        const [state, setState] = React.useState(null)
        const [loadError, setLoadError] = React.useState(null)
        const [actionError, setActionError] = React.useState(null)
        const [busyId, setBusyId] = React.useState(null)
        const [projectBusy, setProjectBusy] = React.useState(null)
        const [limitsDraft, setLimitsDraft] = React.useState(null)
        const [limitsBusy, setLimitsBusy] = React.useState(false)
        const [limitsSaved, setLimitsSaved] = React.useState(false)
        const requestSeq = React.useRef(0)
        const apiBase = React.useRef(routeBase() + '/api/context-enhance')

        async function request(path, init) {
          let response
          try {
            response = await fetch(apiBase.current + path, {
              credentials: 'same-origin',
              cache: 'no-store',
              ...init,
            })
          } catch (error) {
            const failure = new Error(error && error.message ? error.message : String(error))
            failure.code = 'NETWORK'
            throw failure
          }
          let payload = null
          try { payload = await response.json() } catch { payload = null }
          if (!response.ok || !payload || payload.ok !== true) {
            const failure = new Error(payload && payload.error && payload.error.message ? payload.error.message : 'HTTP ' + response.status)
            failure.code = payload && payload.error && payload.error.code ? payload.error.code : (response.status === 401 ? 'UNAUTHORIZED' : 'HTTP_ERROR')
            failure.status = response.status
            throw failure
          }
          return payload.value
        }

        function accept(next) {
          setState(next)
        }

        function commit(next) {
          requestSeq.current += 1
          accept(next)
        }

        async function refresh() {
          const token = ++requestSeq.current
          try {
            const next = await request('/state')
            if (token === requestSeq.current) { accept(next); setLoadError(null) }
          } catch (error) {
            if (token === requestSeq.current) setLoadError(describeError(error))
          }
        }

        React.useEffect(() => { void refresh() }, [])

        const pending = state !== null && (state.providers.some(provider => provider.enabled && (
          provider.phase === 'starting' || provider.phase === 'reconnecting' || provider.phase === 'waiting'
          || (provider.bootstrap && ['checking', 'asking', 'running'].includes(provider.bootstrap.state))
        )) || (Array.isArray(state.setups) && state.setups.some(entry => entry.refreshing === true || ['checking', 'asking', 'running'].includes(entry.state))))
        React.useEffect(() => {
          if (!pending) return undefined
          const timer = setInterval(() => { void refresh() }, 1500)
          return () => clearInterval(timer)
        }, [pending])

        async function toggle(provider) {
          if (busyId !== null) return
          setBusyId(provider.id)
          setActionError(null)
          try {
            const next = await request('/toggle', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: provider.id, enabled: !provider.enabled }),
            })
            commit(next)
          } catch (error) {
            setActionError(describeError(error))
          } finally {
            setBusyId(null)
          }
        }

        async function retry(provider) {
          if (busyId !== null) return
          setBusyId(provider.id)
          setActionError(null)
          try {
            const next = await request('/retry', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: provider.id }),
            })
            commit(next)
          } catch (error) {
            setActionError(describeError(error))
          } finally {
            setBusyId(null)
          }
        }

        async function projectAction(method, root, providerIds, refresh) {
          if (projectBusy !== null) return
          setProjectBusy(method + '|' + root + '|' + (providerIds && providerIds.length > 0 ? providerIds.join(',') : '*'))
          setActionError(null)
          const payload = { root }
          if (Array.isArray(providerIds) && providerIds.length > 0) payload.providerIds = providerIds
          if (refresh === true) payload.refresh = true
          try {
            const next = await request(method === 'init' ? '/init' : '/cancel', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            })
            commit(next)
          } catch (error) {
            setActionError(describeError(error))
          } finally {
            setProjectBusy(null)
          }
        }

        async function saveLimits() {
          if (limitsBusy || state === null || !state.limits) return
          const draft = limitsDraft ?? state.limits
          const payload = {}
          for (const key of ['readDenyBytes', 'replaceTriggerBytes', 'idleTtlMinutes']) {
            const value = Number(draft[key])
            if (!Number.isInteger(value)) {
              setActionError(t('limits.invalid'))
              return
            }
            payload[key] = value
          }
          setLimitsBusy(true)
          setActionError(null)
          try {
            const next = await request('/limits', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            })
            commit(next)
            setLimitsDraft(null)
            setLimitsSaved(true)
          } catch (error) {
            setActionError(describeError(error))
          } finally {
            setLimitsBusy(false)
          }
        }

        function editLimit(key, value) {
          if (state === null || !state.limits) return
          setLimitsSaved(false)
          setLimitsDraft({ ...(limitsDraft ?? state.limits), [key]: value })
        }

        function statusOf(provider) {
          const presentation = provider.presentation && typeof provider.presentation === 'object'
            ? provider.presentation
            : {}
          const detail = pick(presentation.detail, lang) || null
          const activeDetail = presentation.showDetailWhenActive === true ? detail : null
          const values = {
            count: provider.toolCount ?? 0,
            projects: Array.isArray(provider.instances) ? provider.instances.length : 0,
            sessions: Array.isArray(provider.instances) ? provider.instances.length : 0,
          }
          const readyTemplate = provider.toolCount === null || provider.toolCount === undefined
            ? pick(presentation.readyNoCount, lang)
            : pick(presentation.ready, lang)
          switch (provider.phase) {
            case 'off':
              return { tone: 'off', text: t('status.off'), detail: t('status.offDetail') }
            case 'waiting':
              return {
                tone: 'busy',
                text: pick(presentation.waiting, lang) || t('status.waiting'),
                detail,
              }
            case 'starting':
              return { tone: 'busy', text: t('status.starting'), detail: activeDetail }
            case 'ready':
              return {
                tone: 'ok',
                text: readyTemplate !== ''
                  ? format(readyTemplate, values)
                  : (provider.toolCount === null || provider.toolCount === undefined
                    ? t('status.readyNoCount')
                    : t('status.ready', { count: provider.toolCount })),
                detail: provider.mcpSource === 'external' ? t('source.external') : activeDetail,
              }
            case 'reconnecting':
              return { tone: 'warn', text: t('status.reconnecting'), detail: provider.message || activeDetail || null }
            case 'failed':
              return { tone: 'bad', text: t('status.failed', { message: provider.message || 'unknown' }), detail: activeDetail }
            case 'error':
              return { tone: 'bad', text: t('status.error', { message: provider.message || 'unknown' }), detail: activeDetail }
            default:
              return { tone: 'off', text: String(provider.phase || ''), detail: null }
          }
        }

        function bootstrapInfo(boot) {
          const step = typeof boot.step === 'string' && boot.step !== '' && boot.step !== 'checking' ? boot.step : '…'
          switch (boot.state) {
            case 'checking':
              return { tone: 'busy', text: t('init.checking') }
            case 'asking':
              return { tone: 'busy', text: t('init.asking') }
            case 'running':
              return { tone: 'busy', text: t('init.running', { step }) }
            case 'ready':
              return { tone: 'ok', text: typeof boot.message === 'string' && boot.message !== '' ? boot.message : t('init.ready') }
            case 'failed':
              return { tone: 'bad', text: t('init.failed', { message: boot.message || 'unknown' }) }
            case 'needs-install':
              return { tone: 'warn', text: t('init.needsInstall') }
            case 'skipped':
              return { tone: 'warn', text: t('init.skipped') }
            default:
              return null
          }
        }

        function setupStateInfo(entry) {
          const step = typeof entry.step === 'string' && entry.step !== '' && entry.step !== 'checking' && entry.step !== 'running' && entry.step !== 'pending' ? entry.step : '…'
          const state = entry.refreshing === true ? 'refreshing' : entry.state
          switch (state) {
            case 'checking':
              return { tone: 'busy', text: t('setup.checking') }
            case 'asking':
              return { tone: 'busy', text: t('setup.asking') }
            case 'running':
              return { tone: 'busy', text: t('setup.running', { step }) }
            case 'refreshing':
              return { tone: 'busy', text: t('setup.refreshing', { step }) }
            case 'ready':
              return { tone: entry.warning ? 'warn' : 'ok', text: entry.warning ? t('setup.readyWarning', { warning: entry.warning }) : t('setup.ready') }
            case 'failed':
              return { tone: 'bad', text: t('setup.failed', { message: entry.message || 'unknown' }) }
            case 'needs-install':
              return { tone: 'warn', text: t('setup.needsInstall') }
            case 'skipped':
              return { tone: 'warn', text: t('setup.skipped') }
            case 'cancelled':
              return { tone: 'warn', text: t('setup.cancelled') }
            case 'pending':
              return { tone: 'busy', text: t('setup.pending') }
            case 'disabled':
              return { tone: 'off', text: t('setup.disabled') }
            default:
              return { tone: 'busy', text: String(entry.state || '') }
          }
        }

        function isActiveSetup(entry) {
          return entry.refreshing === true || ['checking', 'asking', 'running'].includes(entry.state)
        }

        function renderProjectRow(root, entry) {
          const info = setupStateInfo(entry)
          const active = isActiveSetup(entry)
          const action = active ? 'cancel' : entry.state === 'ready' ? 'refresh' : entry.state === 'pending' ? 'init' : 'retry'
          const details = []
          if (entry.state === 'needs-install' && typeof entry.message === 'string' && entry.message !== '') {
            details.push(h('p', { key: 'message', className: 'ce-card-detail' }, entry.message))
          }
          if ((entry.state === 'failed' || entry.state === 'needs-install' || entry.state === 'skipped') && typeof entry.command === 'string' && entry.command !== '') {
            details.push(h('div', { key: 'command', className: 'ce-bootstrap-command' }, [
              h('span', { key: 'label', className: 'ce-bootstrap-command-label' }, t('init.command')),
              h('code', { key: 'code', className: 'ce-command' }, entry.command),
            ]))
          }
          if (typeof entry.log === 'string' && entry.log !== '' && ['failed', 'needs-install', 'skipped'].includes(entry.state)) {
            details.push(h('details', { key: 'log', className: 'ce-bootstrap-log' }, [
              h('summary', { key: 'summary' }, t('init.log')),
              h('pre', { key: 'pre', className: 'ce-command-log' }, entry.log),
            ]))
          }
          const onClick = action === 'cancel'
            ? () => { void projectAction('cancel', root, [entry.providerId]) }
            : () => { void projectAction('init', root, [entry.providerId], action === 'refresh') }
          return h('div', { key: entry.providerId, className: 'ce-project-row', 'data-provider': entry.providerId, 'data-state': entry.state }, [
            h('div', { key: 'head', className: 'ce-project-row-head' }, [
              h('span', { key: 'name', className: 'ce-project-name' }, entry.name || entry.providerId),
              h('div', { key: 'state', className: 'ce-project-state ce-bootstrap-' + info.tone, role: 'status' }, [
                h('span', { key: 'dot', className: 'ce-dot', 'aria-hidden': true }),
                h('span', { key: 'text', className: 'ce-project-state-text' }, info.text),
              ]),
              h('div', { key: 'buttons', className: 'ce-project-buttons' }, [
                h('button', {
                  key: 'action',
                  type: 'button',
                  className: 'ce-button ce-button-sm',
                  disabled: projectBusy !== null,
                  onClick,
                }, t('project.' + action)),
              ]),
            ]),
            ...details,
          ])
        }

        function renderProjects(setups) {
          if (!Array.isArray(setups)) return null
          const groups = new Map()
          for (const entry of setups) {
            if (entry === null || typeof entry !== 'object') continue
            const root = String(entry.root ?? '')
            const list = groups.get(root) ?? []
            list.push(entry)
            groups.set(root, list)
          }
          const roots = [...groups.keys()].sort()
          const body = []
          if (roots.length === 0) body.push(h('p', { key: 'empty', className: 'ce-project-empty' }, t('project.empty')))
          for (const root of roots) {
            const list = groups.get(root)
            const ready = list.filter(entry => entry.state === 'ready').length
            const active = list.some(isActiveSetup)
            const needsWork = list.some(entry => entry.state !== 'ready')
            body.push(h('section', { key: root, className: 'ce-project', 'data-root': root }, [
              h('div', { key: 'head', className: 'ce-project-head' }, [
                h('div', { key: 'label', className: 'ce-project-label' }, [
                  h('p', { key: 'root', className: 'ce-project-root', title: root }, root),
                  h('p', { key: 'summary', className: 'ce-project-summary' }, t('project.counts', { ready, total: list.length })),
                ]),
                h('div', { key: 'actions', className: 'ce-project-actions' }, [
                  (needsWork || active)
                    ? h('button', {
                      key: 'initAll', type: 'button', className: 'ce-button ce-button-sm',
                      disabled: projectBusy !== null,
                      onClick: () => { void projectAction('init', root) },
                    }, t('project.initAll'))
                    : null,
                  ready > 0
                    ? h('button', {
                      key: 'refreshAll', type: 'button', className: 'ce-button ce-button-sm',
                      disabled: projectBusy !== null,
                      onClick: () => { void projectAction('init', root, undefined, true) },
                    }, t('project.refreshAll'))
                    : null,
                  active
                    ? h('button', {
                      key: 'cancelAll', type: 'button', className: 'ce-button ce-button-sm',
                      disabled: projectBusy !== null,
                      onClick: () => { void projectAction('cancel', root) },
                    }, t('project.cancelAll'))
                    : null,
                ]),
              ]),
              ...list.map(entry => renderProjectRow(root, entry)),
            ]))
          }
          return h('section', { key: 'projects', className: 'ce-projects', 'aria-labelledby': 'ce-projects-title' }, [
            h('h3', { key: 'title', id: 'ce-projects-title', className: 'ce-section-title' }, t('project.title')),
            ...(state.storage === 'memory' ? [h('p', { key: 'storage', className: 'ce-card-detail' }, t('project.storageMemory'))] : []),
            ...body,
          ])
        }

        function renderProvider(provider) {
          const info = statusOf(provider)
          const name = pick(provider.name, lang)
          const description = pick(provider.description, lang)
          const requirements = pick(provider.requirements, lang)
          const presentation = provider.presentation && typeof provider.presentation === 'object'
            ? provider.presentation
            : {}
          const scopeBadge = pick(presentation.badge, lang) || provider.scope
          const category = provider.category && typeof provider.category === 'object'
            ? provider.category
            : null
          const categoryBadge = category
            ? h('span', {
              key: 'category',
              className: 'ce-badge ce-badge-category',
              'data-category': category.id,
            }, pick(category.label, lang) || category.id)
            : null
          const risks = Array.isArray(provider.risks) ? provider.risks.filter(risk => risk && typeof risk === 'object') : []
          const busy = busyId === provider.id
          const locked = busyId !== null
          const hasSetupState = provider.setup !== undefined
          const boot = !hasSetupState && provider.enabled && provider.bootstrap && typeof provider.bootstrap === 'object' ? provider.bootstrap : null
          const providerSetup = hasSetupState && provider.enabled && provider.setup && typeof provider.setup === 'object' ? provider.setup : null
          const bootRetry = boot !== null && ['failed', 'needs-install', 'skipped'].includes(boot.state)
          const canRetry = provider.phase === 'failed' || provider.phase === 'error' || bootRetry
          const retryLabel = bootRetry
            ? (boot.state === 'needs-install' ? t('init.check') : t('init.retry'))
            : t('action.retry')
          const meta = []
          if (provider.upstreamVersion) {
            meta.push(h('span', { key: 'version' }, t('meta.tested') + ' v' + provider.upstreamVersion))
          }
          const homepageLabel = t('link.homepage', { name })
          const homepage = provider.homepage
            ? h('a', {
              key: 'homepage',
              className: 'ce-homepage-link',
              href: provider.homepage,
              target: '_blank',
              rel: 'noopener noreferrer',
              'aria-label': homepageLabel,
              title: homepageLabel,
            }, createHomepageIcon())
            : null

          const body = [
            h('div', { key: 'head', className: 'ce-card-head' }, [
              h('div', { key: 'titleGroup', className: 'ce-card-title-group' }, [
                h('h3', { key: 'title', id: 'ce-title-' + provider.id, className: 'ce-card-title' }, name),
                homepage,
              ]),
              categoryBadge,
              h('span', {
                key: 'scope',
                className: 'ce-badge ce-badge-scope',
                'data-scope': provider.scope,
              }, scopeBadge),
              ...risks.map((risk, index) => h('span', {
                key: 'risk-' + (risk.id ?? index),
                className: 'ce-badge ce-badge-risk',
                'data-risk': risk.id,
              }, pick(risk.label, lang) || risk.id)),
              h('span', { key: 'mcp', className: 'ce-badge' }, 'MCP'),
              h('span', { key: 'skills', className: 'ce-badge' }, t('badge.skills', { count: provider.skills.length })),
            ]),
            h('p', { key: 'desc', className: 'ce-card-desc' }, description),
          ]
          if (meta.length > 0) body.push(h('p', { key: 'meta', className: 'ce-card-meta' }, meta))
          if (requirements !== '') body.push(h('p', { key: 'req', className: 'ce-card-req' }, requirements))
          body.push(h('div', { key: 'status', className: 'ce-status ce-status-' + info.tone, role: 'status' }, [
            h('span', { key: 'dot', className: 'ce-dot', 'aria-hidden': true }),
            h('span', { key: 'text', className: 'ce-status-text' }, provider.enabled ? info.text : t('status.off')),
          ]))
          if (info.detail !== null && info.detail !== undefined) {
            body.push(h('p', { key: 'detail', className: 'ce-card-detail' }, info.detail))
          }
          if (boot !== null) {
            const bootInfo = bootstrapInfo(boot)
            if (bootInfo !== null) {
              body.push(h('div', {
                key: 'bootstrap',
                className: 'ce-bootstrap ce-bootstrap-' + bootInfo.tone,
                'data-state': boot.state,
                role: 'status',
              }, [
                h('span', { key: 'dot', className: 'ce-dot', 'aria-hidden': true }),
                h('span', { key: 'text', className: 'ce-bootstrap-text' }, bootInfo.text),
              ]))
            }
            if (boot.state === 'needs-install' && typeof boot.message === 'string' && boot.message !== '') {
              body.push(h('p', { key: 'bootstrapMessage', className: 'ce-card-detail' }, boot.message))
            }
            if (typeof boot.command === 'string' && boot.command !== '' && ['needs-install', 'failed', 'skipped'].includes(boot.state)) {
              body.push(h('div', { key: 'bootstrapCommand', className: 'ce-bootstrap-command' }, [
                h('span', { key: 'label', className: 'ce-bootstrap-command-label' }, t('init.command')),
                h('code', { key: 'code', className: 'ce-command' }, boot.command),
              ]))
            }
            if (typeof boot.log === 'string' && boot.log !== '' && ['failed', 'needs-install', 'skipped'].includes(boot.state)) {
              body.push(h('details', { key: 'bootstrapLog', className: 'ce-bootstrap-log' }, [
                h('summary', { key: 'summary' }, t('init.log')),
                h('pre', { key: 'pre', className: 'ce-command-log' }, boot.log),
              ]))
            }
          }
          if (hasSetupState) {
            if (provider.enabled && providerSetup !== null) {
              const setupInfo = setupStateInfo(providerSetup)
              const projects = providerSetup.projects && typeof providerSetup.projects === 'object' ? providerSetup.projects : null
              let text = setupInfo.text
              if (projects && projects.total > 1) text += ' · ' + t('project.counts', { ready: projects.ready, total: projects.total })
              body.push(h('div', {
                key: 'setup',
                className: 'ce-bootstrap ce-bootstrap-' + setupInfo.tone,
                'data-state': providerSetup.state,
                role: 'status',
              }, [
                h('span', { key: 'dot', className: 'ce-dot', 'aria-hidden': true }),
                h('span', { key: 'text', className: 'ce-bootstrap-text' }, text),
              ]))
            } else if (provider.enabled && provider.setup === null) {
              body.push(h('div', { key: 'setup', className: 'ce-bootstrap', role: 'status' }, [
                h('span', { key: 'dot', className: 'ce-dot', 'aria-hidden': true }),
                h('span', { key: 'text', className: 'ce-bootstrap-text' }, t('setup.noProjectStage')),
              ]))
            }
          }
          if (provider.enabled && presentation.showSkillsLoaded === true) {
            body.push(h('p', { key: 'skillsState', className: 'ce-card-detail' }, t('skills.loaded', { count: provider.skills.length })))
          }
          const stats = provider.stats && typeof provider.stats === 'object' ? provider.stats : null
          if (provider.enabled && stats && (stats.intercepted > 0 || stats.indexed > 0 || stats.resumed > 0 || stats.prompts > 0)) {
            const parts = [t('stats.saved', { saved: formatBytes(stats.savedBytes) })]
            if (stats.intercepted > 0) parts.push(t('stats.intercepted', { count: stats.intercepted }))
            if (stats.indexed > 0) parts.push(t('stats.indexed', { count: stats.indexed }))
            if (stats.resumed > 0) parts.push(t('stats.resumed', { count: stats.resumed }))
            body.push(h('p', { key: 'stats', className: 'ce-card-stats' }, parts.join(' · ')))
          }
          if (provider.warnings && provider.warnings.length > 0) {
            body.push(h('ul', { key: 'warnings', className: 'ce-warnings' }, provider.warnings.map((warning, index) => h('li', { key: index }, warning))))
          }
          if (canRetry) {
            body.push(h('div', { key: 'actions', className: 'ce-actions' }, [
              h('button', {
                key: 'retry',
                type: 'button',
                className: 'ce-button',
                disabled: locked,
                onClick: () => { void retry(provider) },
              }, busy ? t('action.saving') : retryLabel),
            ]))
          }
          return h('section', {
            key: provider.id,
            className: 'ce-card',
            'data-provider': provider.id,
            'data-phase': provider.phase,
            'aria-labelledby': 'ce-title-' + provider.id,
          }, [
            h('div', { key: 'body', className: 'ce-card-body' }, body),
            h('button', {
              key: 'switch',
              type: 'button',
              role: 'switch',
              className: 'ce-switch',
              'aria-checked': provider.enabled,
              'aria-label': provider.enabled ? t('action.disable', { name }) : t('action.enable', { name }),
              'aria-busy': busy || undefined,
              disabled: locked,
              onClick: () => { void toggle(provider) },
            }, h('span', { key: 'thumb', className: 'ce-switch-thumb', 'aria-hidden': true })),
          ])
        }

        const children = []
        children.push(h('header', { key: 'header', className: 'ce-header' }, [
          h('h2', { key: 'title', className: 'ce-title' }, t('page.title')),
          h('p', { key: 'intro', className: 'ce-intro' }, t('page.intro')),
        ]))

        const banner = actionError || loadError
        if (banner) {
          children.push(h('div', { key: 'banner', className: 'ce-banner', role: 'alert' }, banner))
        }

        if (state === null) {
          if (!loadError) children.push(h('p', { key: 'loading', className: 'ce-loading' }, t('page.loading')))
        } else {
          if (state.problems && state.problems.length > 0) {
            children.push(h('div', { key: 'problems', className: 'ce-problems' }, [
              h('p', { key: 't', className: 'ce-problems-title' }, t('problems.title')),
              h('ul', { key: 'list', className: 'ce-problems-list' },
                state.problems.map((problem, index) => h('li', { key: index }, problem.id + ': ' + problem.message))),
            ]))
          }
          if (Array.isArray(state.setups)) children.push(renderProjects(state.setups))
          if (state.providers.length === 0) {
            children.push(h('div', { key: 'empty', className: 'ce-empty' }, [
              h('p', { key: 't', className: 'ce-empty-title' }, t('empty.title')),
              h('p', { key: 'b', className: 'ce-empty-body' }, t('empty.body')),
            ]))
          } else {
            children.push(h('div', { key: 'list', className: 'ce-list', role: 'group', 'aria-label': t('a11y.page') },
              state.providers.map(provider => renderProvider(provider))))
          }
          if (state.settingsWritable === false) {
            children.push(h('p', { key: 'unwritable', className: 'ce-banner ce-banner-error' }, t('settings.unavailable')))
          }
          if (state.limits && typeof state.limits === 'object') {
            const draft = limitsDraft ?? state.limits
            const fields = [
              ['readDenyBytes', t('limits.readDeny'), 1024, 1048576],
              ['replaceTriggerBytes', t('limits.replaceTrigger'), 256, 1048576],
              ['idleTtlMinutes', t('limits.idleTtl'), 1, 1440],
            ]
            children.push(h('section', { key: 'limits', className: 'ce-limits', 'aria-labelledby': 'ce-limits-title' }, [
              h('h3', { key: 'title', id: 'ce-limits-title', className: 'ce-limits-title' }, t('limits.title')),
              h('p', { key: 'desc', className: 'ce-limits-desc' }, t('limits.desc')),
              h('div', { key: 'grid', className: 'ce-limits-grid' }, fields.map(([key, label, min, max]) => h('label', {
                key,
                className: 'ce-limit-field',
                htmlFor: 'ce-limit-' + key,
              }, [
                h('span', { key: 'label', className: 'ce-limit-label' }, label),
                h('input', {
                  key: 'input',
                  id: 'ce-limit-' + key,
                  className: 'ce-limit-input',
                  type: 'number',
                  min,
                  max,
                  step: 1,
                  value: draft[key] === undefined ? '' : String(draft[key]),
                  disabled: limitsBusy,
                  onChange: event => { editLimit(key, event.target.value) },
                }),
              ]))),
              h('div', { key: 'actions', className: 'ce-limits-actions' }, [
                h('button', {
                  key: 'save',
                  type: 'button',
                  className: 'ce-button',
                  disabled: limitsBusy || state.settingsWritable === false,
                  onClick: () => { void saveLimits() },
                }, limitsBusy ? t('action.saving') : t('limits.save')),
                limitsSaved ? h('span', { key: 'saved', className: 'ce-limits-saved', role: 'status' }, t('limits.saved')) : null,
              ]),
            ]))
          }
          children.push(h('p', { key: 'note', className: 'ce-footnote' }, t('page.note')))
          children.push(h('div', { key: 'footer', className: 'ce-footer' }, [
            h('p', { key: 'version', className: 'ce-footnote' }, t('footer.version', { version: state.version })),
          ]))
        }

        return h('div', { className: 'ce-page' }, children)
      }
    }

    function mountStyle(css) {
      const style = document.createElement('style')
      style.dataset.contextEnhance = 'page'
      style.textContent = css
      document.head.appendChild(style)
      return () => { style.remove() }
    }

    return {
      name: 'dsh-context-enhance',
      inject: ['slots', 'locale'],
      apply(ctx) {
        const locale = ctx.locale
        const slots = ctx.slots
        ctx.effect(() => locale.register(NS, { zh: ZH, en: EN }), 'context-enhance: dictionaries')
        ctx.effect(() => mountStyle(STYLES), 'context-enhance: styles')
        const t = locale.bind(NS)
        const Page = createSettingsPage({ locale, t })
        const NavIcon = createNavIcon(React)

        slots.inject('settings.section', () => slots.register({
          name: 'settings.section',
          id: ENTRY_ID,
          order: 45,
          label: () => t('nav.title'),
          locale: NS,
          inject: () => ({ locale, t }),
        }, Page))

        ctx.effect(() => slots.inject('settings.section.icon', () => slots.register({
          name: 'settings.section.icon',
          id: ENTRY_ID,
          order: 45,
        }, NavIcon)), 'context-enhance: settings icon')
      },
    }
  },
})
