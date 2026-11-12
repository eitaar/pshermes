window.__ModuleLoader__.load({
  id: '@pshermes/hermes-adapter',
  factory: require => {
    const React = require('react')
    const { jsx, jsxs } = require('react/jsx-runtime')
    const { Menu, BrandWordmark } = require('@deepseek-ai/dsh-client-ui-primitives')
    const exports = {}
    const OWNER_PRESET = 'pshermes-hermes-owned'
    const runtimeFor = summary => summary?.projectionValues?.agentPreset === 'pshermes-pi-owned' ? 'pi'
      : summary?.projectionValues?.agentPreset === OWNER_PRESET ? 'hermes' : undefined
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
        : runtimeFor(active) ?? 'deepseek harness'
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

      const letter = owner === 'pshermes' ? 'P' : owner === 'hermes' ? 'H' : owner === 'pi' ? 'Pi' : 'D'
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
          title: 'pshermes はモデルからハーネスを決定。dsh / Hermes / Pi は明示指定',
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 4px', cursor: 'pointer',
            color: 'inherit', background: 'transparent', border: 'none', font: 'inherit', letterSpacing: 'inherit' },
          children: [
            owner === 'hermes' || owner === 'pshermes'
              ? jsx('img', { src: owner === 'pshermes' ? '/api/pshermes/wordmark.svg' : '/api/pshermes/hermes/wordmark.svg', alt: '', 'data-pshermes-brand': '',
                width: owner === 'pshermes' ? 92 : 86, height: owner === 'pshermes' ? 26 : 20, style: { display: 'block', flexShrink: 0 } })
              : owner === 'pi' ? jsx('span', { children: 'Pi' }) : jsx(BrandWordmark, { size: 24, includeMark: false }),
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
          { id: 'pi', label: 'Pi', disabled: busy },
        ],
        children: error && jsx('div', { role: 'alert', style: { padding: '6px 10px', overflowWrap: 'anywhere', color: 'var(--dsw-alias-state-error-primary)' }, children: error }),
      })
    }

    function HermesPresetLabel({ sessionId, useSessions }) {
      const harness = useSessions(state => runtimeFor(state.byId[sessionId]))
      if (!harness) return null
      return jsxs('span', { 'data-pshermes-preset': '', title: `${harness === 'pi' ? 'Pi' : 'Hermes'} が所有する会話（dsh の Agent Preset ではありません）`,
        style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' }, children: [
          // shortcut: pinned dsh 0.2.1-rc.2 preset-label class, recheck on dsh upgrades.
          jsx('style', { children: '[data-slot="conversation.session.header.actions"]:has(>[data-pshermes-preset])>.SVAs4q_label{display:none}' }),
          harness === 'pi' ? 'Pi' : 'Hermes',
        ] })
    }

    function HermesSettings({ sessionId, useSessions, useInput, stopCommand }) {
      const summary = useSessions(state => state.byId[sessionId])
      const submittingCommand = useInput(input => input.phase === 'submitting' && !!input.claim)
      const harness = runtimeFor(summary)
      const owned = !!harness
      const [snapshot, setSnapshot] = React.useState({ sessionId, value: null })
      const [discarding, setDiscarding] = React.useState(false)
      const [stopping, setStopping] = React.useState(false)
      const [error, setError] = React.useState(null)
      React.useEffect(() => {
        if (!owned) return undefined
        const lifetime = new AbortController()
        let timer
        const refresh = async () => {
          try {
            const response = await fetch(`/api/pshermes/${harness}/settings?sessionId=${encodeURIComponent(sessionId)}`, {
              signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]), cache: 'no-store',
            })
            const value = response.ok ? await response.json() : { status: 'unavailable' }
            if (!lifetime.signal.aborted) setSnapshot({ sessionId, value })
          } catch {
            if (!lifetime.signal.aborted) setSnapshot({ sessionId, value: { status: 'unavailable' } })
          } finally {
            if (!lifetime.signal.aborted) timer = setTimeout(refresh, harness === 'pi' ? 1000 : 5000)
          }
        }
        void refresh()
        return () => { lifetime.abort(); clearTimeout(timer) }
      }, [owned, sessionId, harness])
      const routed = sessionId.startsWith('session-pshermes-model-') || harness === 'pi'
      // Only an owner-declared abandonment; the Host still verifies the native session before clearing pending.
      const discardTurn = async () => {
        setDiscarding(true); setError(null)
        try {
          const response = await fetch(`/api/pshermes/${harness}/discard`, { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId }),
            signal: AbortSignal.timeout(60_000) })
          if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? '破棄できませんでした')
          if (!snapshot.value) return
          setSnapshot({ sessionId, value: { ...snapshot.value, recoveryRequired: false,
            discarded: { at: Date.now(), reason: 'abandoned by user', checkpoint: snapshot.value.checkpoint } } })
        } catch (cause) { setError(cause.message) } finally { setDiscarding(false) }
      }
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
        title: `${harness === 'pi' ? 'Pi' : 'Hermes'} の報告値。${ready ? `確認: ${new Date(value.observedAt).toLocaleTimeString()}。` : ''}承認表示は読み取り専用で、ツール権限や中央承認の保証ではありません。`,
        style: { display: 'inline-flex', flexDirection: 'column', maxWidth: 'min(400px, 55vw)', color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', lineHeight: '16px' },
        children: [
          // shortcut: scoped to pinned dsh slot wrappers, replace with native per-runtime seats when available.
          jsx('style', { children: [...(routed ? [] : ['conversation.input.model']), 'conversation.input.permission', 'conversation.input.plan', 'conversation.hero.agentPreset']
            .map(slot => `${scope} [data-slot="${slot}"]`).join(',') + '{display:none!important}' }),
          !routed && jsx('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: `モデル: ${model}` }),
          jsx('span', { role: 'status', children: harness === 'pi'
            ? value?.authenticationError === 'auth/request-uncertain' ? '中央認証 · 以前のリクエスト結果が未確定です。再送せず管理者に確認してください'
              : value?.status === 'starting' || !value ? 'Pi 起動中… 初回は20〜40秒ほどかかります'
                : value.status === 'ready' ? 'Pi RPC · 権限はPi側の設定に従います'
                  : value.recoveryRequired ? 'Pi · 結果未確定' : 'Pi 接続不可 — 設定・バージョンを確認してください'
            : `承認: ${approval} · Hermes / 読み取り専用` }),
          !!value?.recoveryRequired && jsxs('span', { role: 'status', 'data-pshermes-recovery': sessionId, children: [
            jsx('span', { children: '結果未確定 — 自動再送しません。保存した途中の本文（確定回答ではありません）' }),
            value.checkpoint && jsx('span', { 'data-pshermes-checkpoint': '',
              style: { display: 'block', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '160px', overflow: 'auto' },
              children: value.checkpoint.text }),
            jsx('button', { type: 'button', 'data-pshermes-discard': sessionId, disabled: discarding,
              onClick: () => discardTurn(), children: discarding ? '破棄中…' : 'この未確定ターンを破棄（再送しません）' }),
            error && jsx('span', { role: 'alert', children: error }),
          ] }),
          // A discarded turn keeps its observed text, labelled as abandoned; delivery stays unproven.
          !!value?.discarded && jsxs('span', { role: 'status', 'data-pshermes-discarded': sessionId, children: [
            jsx('span', { children: '破棄済み — 未確認のターンです。自動再送はしていません' }),
            value.discarded.checkpoint && jsx('span', { 'data-pshermes-checkpoint': '',
              style: { display: 'block', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '160px', overflow: 'auto' },
              children: value.discarded.checkpoint.text }),
          ] }),
          // dsh's primary Stop is hidden by a locked, nonempty command draft.
          submittingCommand && summary.running && jsx('button', {
            type: 'button', 'aria-label': 'Stop command', 'data-pshermes-command-stop': sessionId, disabled: stopping,
            onClick: async () => {
              setStopping(true); setError(null)
              try { await stopCommand(sessionId) }
              catch (cause) { setError(cause.message) }
              finally { setStopping(false) }
            }, children: stopping ? '停止要求中…' : 'コマンドを停止',
          }),
          !value?.recoveryRequired && error && jsx('span', { role: 'alert', children: error }),
        ] })
    }

    exports.inject = ['slots', 'uiWorkspace', 'sessions', 'workspaces', 'modelDirectories']
    exports.apply = ctx => {
      const createModelSession = async (selection, workspaceId, manualPi = false, harness = selection.harness) => {
        const response = await fetch(manualPi ? '/api/pshermes/pi/sessions' : '/api/pshermes/sessions', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          // The manual Pi endpoint is already harness-specific and refuses a harness field.
          body: JSON.stringify({ model: selection.model, ...(manualPi || harness === undefined ? {} : { harness }),
            ...(workspaceId === undefined ? {} : { workspaceId }),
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
        // Routed models must be selectable from any session: choosing one creates the
        // owned Harness session, which is the only entry point into that route. Only a
        // directory exposing the ModelDirectory surface can carry that override.
        if (!directory || typeof directory.store?.update !== 'function' || !directory.catalog || adapted.has(directory)) return directory
        adapted.add(directory)
        const manualPi = sessionId.startsWith('session-pshermes-pi-')
        const nativeCatalog = directory.catalog
        const nativeProjected = directory.projected
        const nativeSessions = directory.sessions
        let routes = []
        let loaded = false
        let hermesSelection
        // dsh reports the selected provider and model only, so a disambiguated group id
        // (`provider#harness`) is the one place a chosen harness survives the picker.
        // A dsh route keeps the plain provider id: a native dsh session reports that identity, so
        // qualifying it would make an effort change look like a different model.
        const groupId = route => route.harness !== 'dsh' && routes.some(other => other !== route
          && other.provider === route.provider && other.harness !== route.harness)
          ? `${route.provider}#${route.harness}` : route.provider
        const routeFor = selection => {
          const [provider, harness] = String(selection.provider ?? '').split('#')
          const matches = routes.filter(route => route.model === selection.model && route.provider === provider)
          // An unqualified provider is what native dsh selections look like.
          return harness === undefined ? matches.find(route => route.harness === 'dsh') ?? matches[0]
            : matches.find(route => route.harness === harness)
        }
        directory.projected = { getSnapshot: () => hermesSelection
          ? { next: hermesSelection, lastUsed: hermesSelection } : nativeProjected.getSnapshot() }
        directory.catalog = {
          reasoningFor: selection => {
            const route = routeFor(selection)
            return route && route.harness !== 'dsh' ? route.reasoning : nativeCatalog.reasoningFor(selection)
          },
          store: { getSnapshot: () => {
            const state = nativeCatalog.store.getSnapshot()
            if (!state.value) return state
            // A routed model belongs to its Harness provider: keep the native entry out of
            // its dsh group so one model is offered once, under the route that serves it.
            const groups = (manualPi ? [] : state.value.groups).map(group => ({ ...group,
              models: group.models.filter(model => !routes.some(route => route.harness !== 'dsh' && route.model === model.id)),
            })).filter(group => group.models.length > 0)
            // One model can be routed to several harnesses of the same provider, so the group id
            // carries the harness whenever that pair is ambiguous.
            for (const route of routes) {
              const id = groupId(route)
              let group = groups.find(group => group.id === id)
              if (!group) { group = { id, name: id === route.provider ? route.provider : `${route.provider} · ${route.harness}`, models: [] }; groups.push(group) }
              if (!group.models.some(model => model.id === route.model)) group.models.push({ id: route.model, name: route.model, reasoning: route.reasoning })
            }
            return { ...state, status: loaded ? state.status : 'loading', value: { ...state.value, groups } }
          } },
          async load() {
            try {
              await nativeCatalog.load()
              const response = await fetch(manualPi ? '/api/pshermes/pi/models' : '/api/pshermes/models', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
              if (!response.ok) throw new Error('モデル対応表を取得できませんでした')
              const result = await response.json()
              if (!Array.isArray(result.models)) throw new Error('モデル対応表を確認できませんでした')
              routes = result.models
              const harness = runtimeFor(ctx.sessions.list.getSnapshot().byId[sessionId])
              if (harness) {
                const settingsResponse = await fetch(`/api/pshermes/${harness}/settings?sessionId=${encodeURIComponent(sessionId)}`, {
                  cache: 'no-store', signal: AbortSignal.timeout(10_000),
                })
                if (!settingsResponse.ok) throw new Error('Hermes のモデルを確認できませんでした')
                const settings = await settingsResponse.json()
                const route = routes.find(route => route.harness === harness && route.model === (settings.model ?? settings.selectedModel))
                if (!route) throw new Error('Hermes のモデルに対応する設定を確認できませんでした')
                const effort = settings.reasoningEffort ?? settings.selectedReasoningEffort
                // The projected selection must carry the same identity the picker shows, or an
                // effort change on the current model looks like a different selection.
                hermesSelection = { model: route.model, provider: groupId(route),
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
            const route = routeFor(selection)
            // A native model outside the routing table stays native: the picker still
            // offers it, so refusing it here would break the ordinary dsh selector.
            if (!route) return nativeSessions.selectModel(selection)
            const current = directory.projected.getSnapshot().next ?? directory.projected.getSnapshot().lastUsed
            if (current?.model === selection.model && current.provider === selection.provider) {
              if (route.harness === 'dsh') return nativeSessions.selectModel(selection)
              if (selection.reasoningEffort !== undefined && !route.reasoning?.efforts.some(level => level.id === selection.reasoningEffort)) throw new Error('このモデルでは指定したeffortを使えません')
              const response = await fetch(`/api/pshermes/${route.harness}/reasoning`, {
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
            await createModelSession(selection, currentWorkspace(workspaces, sessionId), manualPi, route.harness)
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
        const harness = runtimeFor(ctx.sessions.list.getSnapshot().byId[sessionId]) ?? (sessionId.startsWith('session-pshermes-pi-') || sessionId.startsWith('session-pshermes-model-pi-') ? 'pi' : 'hermes')
        const owned = !!runtimeFor(ctx.sessions.list.getSnapshot().byId[sessionId]) || harness === 'pi'
        if (owned || sessionId.startsWith('session-pshermes-model-')) {
          const response = await fetch(`/api/pshermes/${harness}/settings?sessionId=${encodeURIComponent(sessionId)}`, {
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
        if (!['hermes', 'pi'].includes(harness)) throw new Error('会話モードを選択してください')
        const response = await fetch(`/api/pshermes/${harness}/sessions`, {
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
        inject: () => ({ stopCommand: sessionId => ctx.sessions.scope(sessionId).get('conversation').cancel() }),
      }, HermesSettings))
      // The brand row exists only while the sidebar is expanded; the rail shows this instead.
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action', id: 'pshermes-hermes-harness-rail', inject: () => ({ onStart }),
      }, props => (props.wide ? null : jsx(HermesHarness, { ...props, rail: true }))))
    }
    return exports
  },
})
