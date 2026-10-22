window.__ModuleLoader__.load({
  id: '@pshermes/hermes-adapter',
  factory: require => {
    const React = require('react')
    const { jsx, jsxs } = require('react/jsx-runtime')
    const exports = {}

    function NewHermes({ wide, useWorkspaces, useSessions, onCreate }) {
      const workspaces = useWorkspaces(state => state.items)
      const active = useSessions(state => Object.values(state.byId).find(session => session.retainedBy.mainView > 0)?.id)
      const workspaceId = workspaces.find(workspace => workspace.sessionIds.includes(active))?.workspaceId
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const pending = React.useRef(false)
      const create = async () => {
        if (pending.current) return
        pending.current = true
        setBusy(true)
        setError('')
        try { await onCreate(workspaceId) }
        catch (error) { setError(error.message) }
        finally { pending.current = false; setBusy(false) }
      }
      return jsxs('div', { style: { width: '100%', padding: '4px' }, children: [
        jsx('button', {
          type: 'button', onClick: create, disabled: busy,
          'aria-label': '新しい Hermes 会話', 'aria-busy': busy, title: '新しい Hermes 会話',
          style: { width: '100%', minHeight: '36px', padding: '6px', cursor: busy ? 'wait' : 'pointer',
            color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-button-elevated-fill)',
            border: '1px solid var(--dsw-alias-border-l3)', borderRadius: 'var(--dsw-radius-md)', font: 'inherit' },
          children: wide ? (busy ? '作成中…' : '＋ 新しい Hermes 会話') : '＋ H',
        }),
        error && jsx('div', { role: 'alert', style: { fontSize: '12px', overflowWrap: 'anywhere' }, children: error }),
      ] })
    }

    exports.inject = ['slots', 'uiWorkspace', 'sessions']
    exports.apply = ctx => {
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action', id: 'pshermes-hermes-new',
        inject: () => ({
          async onCreate(workspaceId) {
            const response = await fetch('/api/pshermes/hermes/sessions', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(workspaceId === undefined ? {} : { workspaceId }),
              signal: AbortSignal.timeout(30_000),
            })
            const result = await response.json()
            if (!response.ok) throw new Error(result.error ?? 'Hermes 会話を作成できませんでした')
            if (typeof result.sessionId !== 'string') throw new Error('会話の作成結果を確認できませんでした')
            await ctx.sessions.refresh()
            ctx.uiWorkspace.openSession(result.sessionId)
          },
        }),
      }, NewHermes))
    }
    return exports
  },
})
