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
      'page.intro': 'Enable the context projects you want. Each switch loads that project\'s MCP tools and skills together; switching it off unregisters them.',
      'page.note': 'Switches take effect for new model turns. An MCP server can take a moment to connect. Providers with a repository directory are bound to that directory and serve one repository per registration.',
      'page.loading': 'Reading providers…',
      'badge.skills': '{count} skills',
      'meta.source': 'Source',
      'meta.tested': 'tested with',
      'action.enable': 'Enable {name}',
      'action.disable': 'Disable {name}',
      'action.save': 'Save directory',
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
      'source.external': 'Reusing an MCP server already configured in this profile',
      'skills.loaded': '{count} skills registered',
      'root.label': 'Repository directory',
      'root.hint': 'Absolute path. Leave empty to use the host launch directory ({cwd}). {name} serves one repository per registration.',
      'root.save': 'Save directory',
      'root.saved': 'Directory saved.',
      'root.invalid': 'Enter an absolute path to an existing directory.',
      'root.busy': 'Applying the directory…',
      'root.disabled': 'The directory cannot be changed while the provider is on.',
      'error.load': 'Could not read provider state: {message}',
      'error.save': 'Could not save: {message}',
      'error.unauthorized': 'The session is not authorized. Reopen this page from the app.',
      'problems.title': 'Provider definitions that failed to load',
      'empty.title': 'No providers in the catalog',
      'empty.body': 'Add a folder under providers/ in the plugin to add another project.',
      'settings.unavailable': 'This host has no writable settings service; switches cannot be saved here.',
      'footer.version': 'Context enhance {version}',
      'a11y.page': 'Context enhance providers',
    }

    const ZH = {
      'nav.title': '上下文增强',
      'page.title': '上下文增强',
      'page.intro': '按需开启上下文增强项目：勾选后同时载入该项目的 MCP 工具与技能，关闭即卸载。',
      'page.note': '开关对新发起的模型请求生效。MCP 连接需要一点时间。带仓库目录的 Provider 绑定到你设置的目录，一次注册只服务一个仓库。',
      'page.loading': '正在读取 Provider…',
      'badge.skills': '{count} 个技能',
      'meta.source': '上游仓库',
      'meta.tested': '适配版本',
      'action.enable': '开启 {name}',
      'action.disable': '关闭 {name}',
      'action.save': '保存目录',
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
      'source.external': '正在复用此配置中已有的同名 MCP 服务',
      'skills.loaded': '已载入 {count} 个技能',
      'root.label': '仓库目录',
      'root.hint': '绝对路径；留空则使用 DSH 启动目录（{cwd}）。{name} 一次只服务这一个仓库。',
      'root.save': '保存目录',
      'root.saved': '目录已保存。',
      'root.invalid': '请填写一个已存在目录的绝对路径。',
      'root.busy': '正在应用目录…',
      'root.disabled': 'Provider 开启期间不能修改目录。',
      'error.load': '读取状态失败：{message}',
      'error.save': '保存失败：{message}',
      'error.unauthorized': '会话未授权，请从应用内重新打开此页面。',
      'problems.title': '以下 Provider 定义未能加载',
      'empty.title': '目录里还没有 Provider',
      'empty.body': '在插件的 providers/ 下添加一个文件夹即可接入更多项目。',
      'settings.unavailable': '当前宿主没有可写的设置服务，开关无法保存。',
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
.ce-card-title { margin: 0; font-size: 15px; font-weight: 600; line-height: 22px; }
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
.ce-card-desc { margin: 0; color: var(--dsw-alias-label-primary); }
.ce-card-meta { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ce-link { color: var(--dsw-alias-brand-text, var(--dsw-alias-brand-primary)); text-decoration: none; }
.ce-link:hover { text-decoration: underline; }
.ce-link:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 2px; border-radius: 2px; }
.ce-card-req { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ce-status { display: flex; align-items: center; gap: 6px; margin-top: 2px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.ce-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-label-quaternary, #8a8a8a); }
.ce-status-ok .ce-dot { background: var(--dsw-alias-state-success-primary, #22946e); }
.ce-status-busy .ce-dot, .ce-status-warn .ce-dot { background: var(--dsw-alias-state-warning-primary, #c98a1b); }
.ce-status-bad .ce-dot { background: var(--dsw-alias-state-error-primary, #c94a4a); }
.ce-status-bad .ce-status-text { color: var(--dsw-alias-label-error, var(--dsw-alias-state-error-primary)); }
.ce-status-text { min-width: 0; overflow-wrap: anywhere; }
.ce-card-detail { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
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
.ce-root { display: flex; flex-direction: column; gap: 5px; margin-top: 4px; }
.ce-root-label { color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; line-height: 18px; }
.ce-root-row { display: flex; gap: 8px; align-items: center; }
.ce-input {
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 10px;
  border: .5px solid var(--dsw-alias-input-border, var(--dsw-alias-border-l2, var(--dsw-alias-border)));
  border-radius: 8px;
  background: var(--dsw-alias-input-bg, transparent);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
}
.ce-input::placeholder { color: var(--dsw-alias-label-quaternary); }
.ce-input:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.ce-input:disabled { opacity: .6; }
.ce-hint { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.ce-saved { margin: 0; color: var(--dsw-alias-state-success-primary, #22946e); font-size: 12px; line-height: 18px; }
.ce-error-inline { margin: 0; color: var(--dsw-alias-label-error, var(--dsw-alias-state-error-primary)); font-size: 12px; line-height: 18px; }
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
@media (max-width: 520px) {
  .ce-card { padding: 14px; gap: 12px; }
  .ce-root-row { flex-wrap: wrap; }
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

      function describeError(error) {
        const code = error && error.code
        if (code === 'UNAUTHORIZED') return t('error.unauthorized')
        if (code === 'ROOT_NOT_FOUND' || code === 'ROOT_NOT_ABSOLUTE') return t('root.invalid')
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
        const [drafts, setDrafts] = React.useState({})
        const [notice, setNotice] = React.useState(null)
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
          setDrafts(previous => {
            let changed = false
            const merged = { ...previous }
            for (const provider of next.providers) {
              if (!(provider.id in merged)) { merged[provider.id] = provider.root; changed = true }
            }
            return changed ? merged : previous
          })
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

        const pending = state !== null && state.providers.some(provider => provider.enabled && (provider.phase === 'starting' || provider.phase === 'reconnecting'))
        React.useEffect(() => {
          if (!pending) return undefined
          const timer = setInterval(() => { void refresh() }, 1500)
          return () => clearInterval(timer)
        }, [pending])

        async function toggle(provider) {
          if (busyId !== null) return
          setBusyId(provider.id)
          setActionError(null)
          setNotice(null)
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

        async function saveRoot(provider) {
          if (busyId !== null) return
          const value = drafts[provider.id] ?? provider.root ?? ''
          setBusyId(provider.id)
          setActionError(null)
          setNotice(null)
          try {
            const next = await request('/root', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: provider.id, root: value }),
            })
            commit(next)
            const updated = next.providers.find(candidate => candidate.id === provider.id)
            setDrafts(previous => ({ ...previous, [provider.id]: updated ? updated.root : value.trim() }))
            setNotice({ id: provider.id, text: t('root.saved') })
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
          setNotice(null)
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

        function statusOf(provider) {
          switch (provider.phase) {
            case 'off':
              return { tone: 'off', text: t('status.off'), detail: t('status.offDetail') }
            case 'starting':
              return { tone: 'busy', text: t('status.starting'), detail: null }
            case 'ready':
              return {
                tone: 'ok',
                text: provider.toolCount === null || provider.toolCount === undefined
                  ? t('status.readyNoCount')
                  : t('status.ready', { count: provider.toolCount }),
                detail: provider.mcpSource === 'external' ? t('source.external') : null,
              }
            case 'reconnecting':
              return { tone: 'warn', text: t('status.reconnecting'), detail: provider.message || null }
            case 'failed':
              return { tone: 'bad', text: t('status.failed', { message: provider.message || 'unknown' }), detail: null }
            case 'error':
              return { tone: 'bad', text: t('status.error', { message: provider.message || 'unknown' }), detail: null }
            default:
              return { tone: 'off', text: String(provider.phase || ''), detail: null }
          }
        }

        function renderRoot(provider) {
          const busy = busyId === provider.id
          const locked = busyId !== null
          const draft = drafts[provider.id] ?? ''
          return h('div', { className: 'ce-root', key: 'root' }, [
            h('label', { key: 'label', className: 'ce-root-label', htmlFor: 'ce-root-' + provider.id }, t('root.label')),
            h('div', { key: 'row', className: 'ce-root-row' }, [
              h('input', {
                key: 'input',
                id: 'ce-root-' + provider.id,
                className: 'ce-input',
                type: 'text',
                spellCheck: false,
                autoComplete: 'off',
                value: draft,
                placeholder: provider.effectiveCwd || (state ? state.defaultCwd : ''),
                disabled: locked || busy,
                'aria-invalid': provider.rootError ? true : undefined,
                onChange: event => {
                  const value = event.target.value
                  setDrafts(previous => ({ ...previous, [provider.id]: value }))
                  setNotice(null)
                },
                onKeyDown: event => {
                  if (event.key === 'Enter') { event.preventDefault(); void saveRoot(provider) }
                },
              }),
              h('button', {
                key: 'save',
                type: 'button',
                className: 'ce-button',
                disabled: locked || busy || draft.trim() === (provider.root || ''),
                onClick: () => { void saveRoot(provider) },
              }, busy ? t('action.saving') : t('root.save')),
            ]),
            provider.rootError ? h('p', { key: 'err', className: 'ce-error-inline' }, t('root.invalid')) : null,
            h('p', { key: 'hint', className: 'ce-hint' }, t('root.hint', { cwd: state ? state.defaultCwd : '', name: pick(provider.name, lang) })),
            notice && notice.id === provider.id ? h('p', { key: 'saved', className: 'ce-saved', role: 'status' }, notice.text) : null,
          ])
        }

        function renderProvider(provider) {
          const info = statusOf(provider)
          const name = pick(provider.name, lang)
          const description = pick(provider.description, lang)
          const requirements = pick(provider.requirements, lang)
          const busy = busyId === provider.id
          const locked = busyId !== null
          const canRetry = provider.phase === 'failed' || provider.phase === 'error'
          const meta = []
          if (provider.homepage) {
            meta.push(h('a', {
              key: 'link',
              className: 'ce-link',
              href: provider.homepage,
              target: '_blank',
              rel: 'noopener noreferrer',
            }, t('meta.source')))
          }
          if (provider.upstreamVersion) {
            meta.push(h('span', { key: 'version' }, (meta.length > 0 ? ' · ' : '') + t('meta.tested') + ' v' + provider.upstreamVersion))
          }

          const body = [
            h('div', { key: 'head', className: 'ce-card-head' }, [
              h('h3', { key: 'title', id: 'ce-title-' + provider.id, className: 'ce-card-title' }, name),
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
          if (provider.enabled) {
            body.push(h('p', { key: 'skillsState', className: 'ce-card-detail' }, t('skills.loaded', { count: provider.skills.length })))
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
              }, busy ? t('action.saving') : t('action.retry')),
            ]))
          }
          if (provider.needsRoot) body.push(renderRoot(provider))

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
