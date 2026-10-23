window.__ModuleLoader__.load({
  id: '@pshermes/hermes-adapter',
  factory: require => {
    const React = require('react')
    const { jsx, jsxs } = require('react/jsx-runtime')
    const { Menu, BrandWordmark } = require('@deepseek-ai/dsh-client-ui-primitives')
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

    /** Mode + new-conversation menu; model selection stays in dsh's composer. */
    function HermesHarness({ useWorkspaces, useSessions, onStart, rail = false }) {
      const workspaces = useWorkspaces(state => state.items)
      const active = useSessions(state => Object.values(state.byId).find(session => session.retainedBy.mainView > 0))
      const owner = !active || active.id.startsWith('session-pshermes-model-') ? 'pshermes'
        : active?.projectionValues?.agentPreset === OWNER_PRESET ? 'hermes' : 'deepseek harness'
      const workspaceId = currentWorkspace(workspaces, active?.id)
      const [open, setOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const submitting = React.useRef(false)
      const toggle = event => {
        // The shell wraps the brand seat in its own New session button.
        event.stopPropagation()
        setOpen(value => !value)
      }

      const start = async harness => {
        if (submitting.current) return
        submitting.current = true
        setBusy(true)
        setError('')
        try {
          await onStart(harness, workspaceId)
          setOpen(false)
        } catch (failure) {
          setError(failure.message)
        } finally {
          submitting.current = false
          setBusy(false)
        }
      }

      const letter = owner === 'pshermes' ? 'P' : owner === 'hermes' ? 'H' : 'D'
      let trigger
      if (rail) {
        trigger = jsxs('button', {
          type: 'button', onClick: toggle, 'aria-haspopup': 'menu',
          'aria-expanded': open, 'aria-label': `現在のモード: ${owner}。新しい会話を開始`, title: 'モデル駆動またはハーネス指定で新しい会話を開始',
          style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '36px', height: '36px',
            margin: '0 auto 8px', padding: 0, cursor: 'pointer', color: 'var(--dsw-alias-label-primary)',
            background: 'transparent', border: 'none', borderRadius: 'var(--dsw-radius-md)', font: 'inherit', fontSize: '11px' },
          children: [jsx('span', { children: letter }), jsx('span', { 'aria-hidden': 'true', style: { fontSize: '9px' }, children: '▾' })],
        })
      } else {
        trigger = jsxs('button', {
          type: 'button', onClick: toggle, 'aria-haspopup': 'menu',
          'aria-expanded': open, 'aria-label': `現在のモード: ${owner}。新しい会話を開始`,
          title: 'pshermes はモデルからハーネスを決定。dsh / Hermes は明示指定',
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 4px', cursor: 'pointer',
            color: 'inherit', background: 'transparent', border: 'none', font: 'inherit', letterSpacing: 'inherit' },
          children: [
            owner === 'hermes' || owner === 'pshermes'
              ? jsx('img', { src: owner === 'pshermes' ? '/api/pshermes/wordmark.svg' : '/api/pshermes/hermes/wordmark.svg', alt: '', 'data-pshermes-brand': '',
                width: owner === 'pshermes' ? 92 : 86, height: owner === 'pshermes' ? 26 : 20, style: { display: 'block', flexShrink: 0 } })
              : jsx(BrandWordmark, { size: 24, includeMark: false }),
            jsx('span', { 'aria-hidden': 'true', style: { fontSize: '10px' }, children: '▾' }),
          ],
        })
      }

      // The shell clips the brand row and sidebar; its Menu portals outside both.
      return jsx(Menu, {
        open, anchor: trigger, portal: true, side: rail ? 'right' : 'bottom', autoFocus: true,
        onClose: () => { if (!submitting.current) setOpen(false) },
        onSelect: value => { void start(value) },
        items: [
          { id: 'heading', type: 'label', text: '新しい会話を開始' },
          { id: 'pshermes', label: 'pshermes', disabled: busy },
          { id: 'hermes', label: busy ? '作成中…' : 'Hermes', disabled: busy },
          { id: 'dsh', label: 'DeepSeek Harness', disabled: busy },
        ],
        children: error && jsx('div', { role: 'alert', style: { padding: '6px 10px', overflowWrap: 'anywhere', color: 'var(--dsw-alias-state-error-primary)' }, children: error }),
      })
    }

    function HermesPresetLabel({ sessionId, useSessions }) {
      const owned = useSessions(state => state.byId[sessionId]?.projectionValues?.agentPreset === OWNER_PRESET)
      if (!owned) return null
      return jsxs('span', { 'data-pshermes-preset': '', title: 'Hermes が所有する会話（dsh の Agent Preset ではありません）',
        style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' }, children: [
          // shortcut: pinned dsh 0.2.1-rc.2 preset-label class, recheck on dsh upgrades.
          jsx('style', { children: '[data-slot="conversation.session.header.actions"]:has(>[data-pshermes-preset])>.SVAs4q_label{display:none}' }),
          'Hermes',
        ] })
    }

    function HermesSettings({ sessionId, useSessions }) {
      const summary = useSessions(state => state.byId[sessionId])
      const owned = summary?.projectionValues?.agentPreset === OWNER_PRESET
      const [snapshot, setSnapshot] = React.useState({ sessionId, value: null })
      React.useEffect(() => {
        if (!owned) return undefined
        const lifetime = new AbortController()
        let timer
        const refresh = async () => {
          try {
            const response = await fetch(`/api/pshermes/hermes/settings?sessionId=${encodeURIComponent(sessionId)}`, {
              signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]), cache: 'no-store',
            })
            const value = response.ok ? await response.json() : { status: 'unavailable' }
            if (!lifetime.signal.aborted) setSnapshot({ sessionId, value })
          } catch {
            if (!lifetime.signal.aborted) setSnapshot({ sessionId, value: { status: 'unavailable' } })
          } finally {
            if (!lifetime.signal.aborted) timer = setTimeout(refresh, 5000)
          }
        }
        void refresh()
        return () => { lifetime.abort(); clearTimeout(timer) }
      }, [owned, sessionId])
      const routed = sessionId.startsWith('session-pshermes-model-')
      if (!owned) return null
      const value = snapshot.sessionId === sessionId ? snapshot.value : null
      const ready = value?.status === 'ready'
      const model = ready ? value.model || '未確認' : value?.status === 'not-started'
        ? value.selectedModel ? `${value.selectedModel}（初回送信時に適用）` : '初回送信後に取得'
        : value ? '取得不可' : '確認中…'
      const approval = ready && value.yolo === true ? 'YOLO（承認省略）'
        : ready && value.yolo === false && value.approvalMode ? value.approvalMode : '未確認'
      const scope = `[data-conversation-session="${CSS.escape(sessionId)}"]`
      return jsxs('span', { 'data-pshermes-settings': owned ? sessionId : undefined,
        'data-pshermes-model-routing': routed ? sessionId : undefined,
        title: `Hermes の報告値。${ready ? `確認: ${new Date(value.observedAt).toLocaleTimeString()}。` : ''}承認表示は読み取り専用で、ツール権限や中央承認の保証ではありません。`,
        style: { display: 'inline-flex', flexDirection: 'column', maxWidth: 'min(400px, 55vw)', color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', lineHeight: '16px' },
        children: [
          // shortcut: scoped to pinned dsh slot wrappers, replace with native per-runtime seats when available.
          jsx('style', { children: [...(routed ? [] : ['conversation.input.model']), 'conversation.input.permission', 'conversation.input.plan', 'conversation.hero.agentPreset']
            .map(slot => `${scope} [data-slot="${slot}"]`).join(',') + '{display:none!important}' }),
          !routed && jsx('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: `モデル: ${model}` }),
          jsx('span', { children: `承認: ${approval} · Hermes / 読み取り専用` }),
          !!value?.recoveryRequired && jsxs('span', { role: 'status', 'data-pshermes-recovery': sessionId, children: [
            jsx('span', { children: '結果未確定 — 自動再送しません。保存した途中の本文（確定回答ではありません）' }),
            value.checkpoint && jsx('span', { 'data-pshermes-checkpoint': '',
              style: { display: 'block', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '160px', overflow: 'auto' },
              children: value.checkpoint.text }),
          ] }),
        ] })
    }

    exports.inject = ['slots', 'uiWorkspace', 'sessions', 'workspaces', 'modelDirectories']
    exports.apply = ctx => {
      const createModelSession = async (selection, workspaceId) => {
        const response = await fetch('/api/pshermes/sessions', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: selection.model, ...(workspaceId === undefined ? {} : { workspaceId }),
            ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
          }), signal: AbortSignal.timeout(30_000),
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? 'モデルの会話を作成できませんでした')
        if (typeof result.sessionId !== 'string') throw new Error('会話の作成結果を確認できませんでした')
        // A Host-pushed catalog entry is already sufficient for native session retention.
        if (!ctx.sessions.list.getSnapshot().byId[result.sessionId]) await ctx.sessions.refresh()
        ctx.uiWorkspace.openSession(result.sessionId)
      }
      // shortcut: pinned dsh ModelDirectory data/action seam, recheck on dsh upgrades.
      // Keep its actual ModelSelect, search, keyboard handling and /model contribution.
      const models = ctx.modelDirectories
      const originalDirectoryFor = models.directoryFor
      const adapted = new WeakSet()
      const directoryFor = function (sessionId) {
        const directory = originalDirectoryFor.call(this, sessionId)
        if (!sessionId.startsWith('session-pshermes-model-') || adapted.has(directory)) return directory
        adapted.add(directory)
        const nativeCatalog = directory.catalog
        const nativeProjected = directory.projected
        const nativeSessions = directory.sessions
        let routes = []
        let loaded = false
        let hermesSelection
        directory.projected = { getSnapshot: () => hermesSelection
          ? { next: hermesSelection, lastUsed: hermesSelection } : nativeProjected.getSnapshot() }
        directory.catalog = {
          reasoningFor: selection => {
            const route = routes.find(route => route.model === selection.model && route.provider === selection.provider)
            return route?.harness === 'hermes' ? route.reasoning : nativeCatalog.reasoningFor(selection)
          },
          store: { getSnapshot: () => {
            const state = nativeCatalog.store.getSnapshot()
            if (!state.value) return state
            const groups = state.value.groups.map(group => ({ ...group, models: group.models.map(model => {
              const route = routes.find(route => route.harness === 'hermes' && route.provider === group.id && route.model === model.id)
              return route ? { ...model, reasoning: route.reasoning } : model
            }) }))
            for (const route of routes) {
              let group = groups.find(group => group.id === route.provider)
              if (!group) { group = { id: route.provider, name: route.provider, models: [] }; groups.push(group) }
              if (!group.models.some(model => model.id === route.model)) group.models.push({ id: route.model, name: route.model, reasoning: route.reasoning })
            }
            return { ...state, status: loaded ? state.status : 'loading', value: { ...state.value, groups } }
          } },
          async load() {
            try {
              await nativeCatalog.load()
              const response = await fetch('/api/pshermes/models', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
              if (!response.ok) throw new Error('モデル対応表を取得できませんでした')
              const result = await response.json()
              if (!Array.isArray(result.models)) throw new Error('モデル対応表を確認できませんでした')
              routes = result.models
              const owned = ctx.sessions.list.getSnapshot().byId[sessionId]?.projectionValues?.agentPreset === OWNER_PRESET
              if (owned) {
                const settingsResponse = await fetch(`/api/pshermes/hermes/settings?sessionId=${encodeURIComponent(sessionId)}`, {
                  cache: 'no-store', signal: AbortSignal.timeout(10_000),
                })
                if (!settingsResponse.ok) throw new Error('Hermes のモデルを確認できませんでした')
                const settings = await settingsResponse.json()
                const route = routes.find(route => route.harness === 'hermes' && route.model === (settings.model ?? settings.selectedModel))
                if (!route) throw new Error('Hermes のモデルに対応する設定を確認できませんでした')
                const effort = settings.reasoningEffort ?? settings.selectedReasoningEffort
                hermesSelection = { model: route.model, provider: route.provider,
                  ...(effort ? { reasoningEffort: effort } : {}),
                }
              }
              loaded = true
            } catch (error) {
              if (!directory.disposed) directory.store.update(state => { state.status = 'error'; state.error = error.message })
              throw error
            }
          },
        }
        directory.sessions = { async selectModel(selection) {
          try {
            const route = routes.find(route => route.model === selection.model && route.provider === selection.provider)
            if (!route) throw new Error('このモデルのハーネス対応表が未設定です')
            const current = directory.projected.getSnapshot().next ?? directory.projected.getSnapshot().lastUsed
            if (current?.model === selection.model && current.provider === selection.provider) {
              if (route.harness === 'dsh') return nativeSessions.selectModel(selection)
              if (selection.reasoningEffort !== undefined && !route.reasoning?.efforts.some(level => level.id === selection.reasoningEffort)) throw new Error('このモデルでは指定したeffortを使えません')
              const response = await fetch('/api/pshermes/hermes/reasoning', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId, reasoningEffort: selection.reasoningEffort }), signal: AbortSignal.timeout(30_000),
              })
              const result = await response.json()
              if (!response.ok || !route.reasoning?.efforts.some(level => level.id === result.reasoningEffort)
                || (selection.reasoningEffort !== undefined && result.reasoningEffort !== selection.reasoningEffort)) {
                throw new Error(result.error ?? 'Hermes のeffortを確認できませんでした')
              }
              hermesSelection = { ...current, reasoningEffort: result.reasoningEffort }
              directory.syncInputs?.()
              return { ok: true, value: { selected: hermesSelection } }
            }
            const workspaces = ctx.workspaces.list.getSnapshot().items
            await createModelSession(selection, currentWorkspace(workspaces, sessionId))
            return { ok: true, value: {} }
          } catch (error) {
            return { ok: false, error: { code: 'pshermes/model-selection', message: error.message } }
          }
        } }
        ctx.sessions.scope(sessionId).effect(() => () => {
          directory.catalog = nativeCatalog
          directory.projected = nativeProjected
          directory.sessions = nativeSessions
          adapted.delete(directory)
        }, 'pshermes.native-model-directory')
        directory.store.update(state => { state.current = null; state.status = 'loading'; state.routable = null })
        void directory.load().catch(() => {})
        return directory
      }
      models.directoryFor = directoryFor
      // Native restoreBlank retries an unknown preset with Standard; never do that to an owned Hermes draft.
      const originalRestoreBlank = ctx.uiWorkspace.restoreBlank
      const restoreBlank = async function (workspaceId, sessionId) {
        const owned = ctx.sessions.list.getSnapshot().byId[sessionId]?.projectionValues?.agentPreset === OWNER_PRESET
        if (owned || sessionId.startsWith('session-pshermes-model-')) {
          const response = await fetch(`/api/pshermes/hermes/settings?sessionId=${encodeURIComponent(sessionId)}`, {
            cache: 'no-store', signal: AbortSignal.timeout(10_000),
          })
          if (response.ok) return sessionId
          if (owned || response.status !== 404) throw new Error('Hermes 会話の所有元を確認できませんでした。dsh には切り替えません')
        }
        return originalRestoreBlank.call(this, workspaceId, sessionId)
      }
      ctx.uiWorkspace.restoreBlank = restoreBlank
      const originalStartSession = ctx.uiWorkspace.startSession
      const startPshermes = async workspaceId => {
        const catalog = await models.catalog.load()
        await createModelSession(catalog.default, workspaceId)
      }
      const defaultStartSession = function (workspaceId, options) {
        if (options?.agentPreset !== undefined || options?.prompt !== undefined || options?.clearPreviousDraft === true) {
          return originalStartSession.call(this, workspaceId, options)
        }
        const active = Object.values(ctx.sessions.list.getSnapshot().byId).find(session => session.retainedBy?.mainView > 0)
        const target = workspaceId ?? currentWorkspace(ctx.workspaces.list.getSnapshot().items, active?.id)
        return startPshermes(target).catch(error => {
          this.notify({ kind: 'createFailed', message: error.message })
        })
      }
      ctx.uiWorkspace.startSession = defaultStartSession
      ctx.effect(() => () => {
        if (models.directoryFor === directoryFor) models.directoryFor = originalDirectoryFor
        if (ctx.uiWorkspace.restoreBlank === restoreBlank) ctx.uiWorkspace.restoreBlank = originalRestoreBlank
        if (ctx.uiWorkspace.startSession === defaultStartSession) ctx.uiWorkspace.startSession = originalStartSession
      }, 'pshermes.native-model-selector')
      const onStart = async (harness, workspaceId) => {
        if (harness === 'dsh') {
          originalStartSession.call(ctx.uiWorkspace, workspaceId)
          return
        }
        if (harness === 'pshermes') {
          await startPshermes(workspaceId)
          return
        }
        if (harness !== 'hermes') throw new Error('会話モードを選択してください')
        const response = await fetch('/api/pshermes/hermes/sessions', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(workspaceId === undefined ? {} : { workspaceId }),
          signal: AbortSignal.timeout(30_000),
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? 'Hermes 会話を作成できませんでした')
        if (typeof result.sessionId !== 'string') throw new Error('会話の作成結果を確認できませんでした')
        if (!ctx.sessions.list.getSnapshot().byId[result.sessionId]) await ctx.sessions.refresh()
        ctx.uiWorkspace.openSession(result.sessionId)
      }
      ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({ name: 'sidebar.brand.mark', id: 'pshermes-hermes-brand' }, HermesMark))
      ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({
        name: 'sidebar.brand.name', id: 'pshermes-hermes-harness', inject: () => ({ onStart }),
      }, HermesHarness))
      ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
        name: 'conversation.session.header.actions', id: 'pshermes-owner', order: -11,
      }, HermesPresetLabel))
      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left', id: 'pshermes-settings', order: -10,
      }, HermesSettings))
      // The brand row exists only while the sidebar is expanded; the rail shows this instead.
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action', id: 'pshermes-hermes-harness-rail', inject: () => ({ onStart }),
      }, props => (props.wide ? null : jsx(HermesHarness, { ...props, rail: true }))))
    }
    return exports
  },
})
