window.__ModuleLoader__.load({
  id: '@pshermes/hermes-adapter',
  factory: require => {
    const React = require('react')
    const { jsx, jsxs } = require('react/jsx-runtime')
    const exports = {}
    const OWNER_PRESET = 'pshermes-hermes-owned'
    const BRAND_SRC = '/api/pshermes/hermes/brand.svg'

    // The supplied mark is black; invert it only where the shell uses a dark theme.
    if (typeof document !== 'undefined' && document.querySelector('style[data-pshermes-brand]') === null) {
      const style = document.createElement('style')
      style.dataset.pshermesBrand = ''
      style.textContent = '[data-ds-dark-theme] img[data-pshermes-brand]{filter:invert(1)}'
      document.head.append(style)
    }

    function currentWorkspace(workspaces, active) {
      return workspaces.find(workspace => workspace.sessionIds.includes(active))?.workspaceId
    }

    /** Brand mark: the file's own square viewBox supplies the geometry. */
    function HermesMark({ size }) {
      return jsx('img', {
        src: BRAND_SRC, alt: '', 'data-pshermes-brand': '', width: size, height: size,
        style: { display: 'block', width: `${size}px`, height: `${size}px` },
      })
    }

    /**
     * Brand name: the owner of the open conversation, and the start menu.
     * Selecting an entry starts a new conversation; it never rebinds this one.
     */
    /** Trigger + menu; `rail` renders the collapsed-sidebar form. */
    function HermesHarness({ useWorkspaces, useSessions, onStart, rail = false }) {
      const workspaces = useWorkspaces(state => state.items)
      const active = useSessions(state => Object.values(state.byId).find(session => session.retainedBy.mainView > 0))
      const owner = active?.projectionValues?.agentPreset === OWNER_PRESET ? 'hermes' : 'deepseek harness'
      const workspaceId = currentWorkspace(workspaces, active?.id)
      const [open, setOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const root = React.useRef(null)

      React.useEffect(() => {
        if (!open) return undefined
        const close = event => { if (!root.current?.contains(event.target)) setOpen(false) }
        const key = event => { if (event.key === 'Escape') setOpen(false) }
        document.addEventListener('pointerdown', close)
        document.addEventListener('keydown', key)
        return () => {
          document.removeEventListener('pointerdown', close)
          document.removeEventListener('keydown', key)
        }
      }, [open])

      const start = async harness => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          await onStart(harness, workspaceId)
          setOpen(false)
        } catch (failure) {
          setError(failure.message)
        } finally {
          setBusy(false)
        }
      }

      const item = (harness, label) => jsx('button', {
        type: 'button', role: 'menuitem', disabled: busy,
        onClick: () => { void start(harness) },
        style: { display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', cursor: busy ? 'wait' : 'pointer',
          color: 'var(--dsw-alias-label-primary)', background: 'transparent', border: 'none',
          borderRadius: 'var(--dsw-radius-sm)', font: 'inherit' },
        children: label,
      })

      const letter = owner === 'hermes' ? 'H' : 'D'
      let trigger
      if (rail) {
        trigger = jsxs('button', {
          type: 'button', onClick: () => setOpen(value => !value), 'aria-haspopup': 'menu',
          'aria-expanded': open, 'aria-label': `現在のハーネス: ${owner}。新しい会話を開始`, title: 'ハーネスを切り替えて新しい会話を開始',
          style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '36px', height: '36px',
            margin: '0 auto 8px', padding: 0, cursor: 'pointer', color: 'var(--dsw-alias-label-primary)',
            background: 'transparent', border: 'none', borderRadius: 'var(--dsw-radius-md)', font: 'inherit', fontSize: '11px' },
          children: [jsx('span', { children: letter }), jsx('span', { 'aria-hidden': 'true', style: { fontSize: '9px' }, children: '▾' })],
        })
      } else {
        trigger = jsxs('button', {
          type: 'button', onClick: () => setOpen(value => !value), 'aria-haspopup': 'menu',
          'aria-expanded': open, 'aria-label': `現在のハーネス: ${owner}。新しい会話を開始`,
          title: '新しい会話をどのハーネスで開始するか',
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 4px', cursor: 'pointer',
            color: 'inherit', background: 'transparent', border: 'none', font: 'inherit', letterSpacing: 'inherit' },
          children: [jsx('span', { children: owner }), jsx('span', { 'aria-hidden': 'true', style: { fontSize: '10px' }, children: '▾' })],
        })
      }

      return jsxs('div', { ref: root, style: { position: 'relative', display: rail ? 'block' : 'inline-flex', flexDirection: 'column', width: rail ? '100%' : undefined }, children: [
        trigger,
        open && jsxs('div', {
          role: 'menu', style: { position: 'absolute', top: rail ? '0' : '100%', left: rail ? '100%' : '0', zIndex: 40, minWidth: '230px', marginTop: rail ? '0' : '6px', marginLeft: rail ? '8px' : '0',
            padding: '4px', background: 'var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-base))',
            border: '1px solid var(--dsw-alias-border-l3)', borderRadius: 'var(--dsw-radius-md)',
            boxShadow: '0 8px 24px rgba(0,0,0,.28)', fontSize: '13px', color: 'var(--dsw-alias-label-primary)' },
          children: [
            jsx('div', { style: { padding: '6px 10px 4px', opacity: .65, fontSize: '11px' }, children: '新しい会話を開始' }),
            item('hermes', busy ? '作成中…' : 'Hermes'),
            item('dsh', 'DeepSeek Harness'),
            error && jsx('div', { role: 'alert', style: { padding: '6px 10px', overflowWrap: 'anywhere', color: 'var(--dsw-alias-state-error-primary)' }, children: error }),
          ],
        }),
      ] })
    }

    exports.inject = ['slots', 'uiWorkspace', 'sessions']
    exports.apply = ctx => {
      const onStart = async (harness, workspaceId) => {
        if (harness === 'dsh') {
          ctx.uiWorkspace.startSession(workspaceId)
          return
        }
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
      }
      ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({ name: 'sidebar.brand.mark', id: 'pshermes-hermes-brand' }, HermesMark))
      ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({
        name: 'sidebar.brand.name', id: 'pshermes-hermes-harness', inject: () => ({ onStart }),
      }, HermesHarness))
      // The brand row exists only while the sidebar is expanded; the rail shows this instead.
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action', id: 'pshermes-hermes-harness-rail', inject: () => ({ onStart }),
      }, props => (props.wide ? null : jsx(HermesHarness, { ...props, rail: true }))))
    }
    return exports
  },
})
