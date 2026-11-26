window.__ModuleLoader__.load({
  id: '@pshermes/hermes-adapter',
  factory: require => {
    const React = require('react')
    const { jsx, jsxs } = require('react/jsx-runtime')
    const { Menu, BrandWordmark } = require('@deepseek-ai/dsh-client-ui-primitives')
    const exports = {}
    const OWNER_PRESET = 'pshermes-hermes-owned'
    const runtimeFor = summary => {
      const preset = summary?.projectionValues?.agentPreset
      if (preset === 'pshermes-pi-owned') return 'pi'
      if (preset === OWNER_PRESET) return 'hermes'
    }
    const BRAND_SRC = '/api/pshermes/hermes/brand.svg'
    // Ownership must not depend on projection values the client summary may not carry yet: without
    // them dsh's native selection path would run on a view that has no native Agent.
    const ownedHarness = (sessionId, summary) => {
      const owner = runtimeFor(summary)
      if (owner) return owner
      if (sessionId.startsWith('session-pshermes-pi-')) return 'pi'
      if (sessionId.startsWith('session-pshermes-hermes-')) return 'hermes'
    }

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
      const owner = active ? ownedHarness(active.id, active) ?? 'dsh' : 'dsh'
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

      const letter = { hermes: 'H', pi: 'Pi', dsh: 'D' }[owner]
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
        let mark
        if (owner === 'hermes') mark = jsx('img', { src: '/api/pshermes/hermes/wordmark.svg', alt: '', 'data-pshermes-brand': '',
          width: 86, height: 20, style: { display: 'block', flexShrink: 0 } })
        else if (owner === 'pi') mark = jsx('span', { children: 'Pi' })
        else mark = jsx(BrandWordmark, { size: 24, includeMark: false })
        trigger = jsxs('button', {
          type: 'button', onClick: toggle, 'aria-haspopup': 'menu',
          'aria-expanded': open, 'aria-label': `現在のモード: ${owner}。新しい会話を開始`,
          title: 'ハーネスを明示指定して新しい会話を開始',
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 4px', cursor: 'pointer',
            color: 'inherit', background: 'transparent', border: 'none', font: 'inherit', letterSpacing: 'inherit' },
          children: [
            mark,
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
      const harness = ownedHarness(sessionId, summary)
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
      let model = value ? '取得不可' : '確認中…'
      if (ready) model = value.model || '未確認'
      else if (value?.status === 'not-started') model = value.selectedModel ? `${value.selectedModel}（初回送信時に適用）` : '初回送信後に取得'
      let approval = '未確認'
      if (ready && value.yolo === true) approval = 'YOLO（承認省略）'
      else if (ready && value.yolo === false && value.approvalMode) approval = value.approvalMode
      let status = `承認: ${approval} · Hermes / 読み取り専用`
      if (harness === 'pi') {
        if (value?.authenticationError === 'auth/request-uncertain') status = '中央認証 · 以前のリクエスト結果が未確定です。再送せず管理者に確認してください'
        else if (!value || value.status === 'starting') status = 'Pi 起動中… 初回は20〜40秒ほどかかります'
        else if (ready) status = 'Pi RPC · 権限はPi側の設定に従います'
        else status = value.recoveryRequired ? 'Pi · 結果未確定' : 'Pi 接続不可 — 設定・バージョンを確認してください'
      }
      const scope = `[data-conversation-session="${CSS.escape(sessionId)}"]`
      return jsxs('span', { 'data-pshermes-settings': owned ? sessionId : undefined,
        'data-pshermes-model-routing': routed ? sessionId : undefined,
        title: `${harness === 'pi' ? 'Pi' : 'Hermes'} の報告値。${ready ? `確認: ${new Date(value.observedAt).toLocaleTimeString()}。` : ''}承認表示は読み取り専用で、ツール権限や中央承認の保証ではありません。`,
        style: { display: 'inline-flex', flexDirection: 'column', maxWidth: 'min(400px, 55vw)', color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', lineHeight: '16px' },
        children: [
          // shortcut: scoped to pinned dsh slot wrappers, replace with native per-runtime seats when available.
          jsx('style', { children: `${['conversation.input.permission', 'conversation.input.plan', 'conversation.hero.agentPreset']
            .map(slot => `${scope} [data-slot="${slot}"]`).join(',')}{display:none!important}` }),
          !routed && jsx('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: `モデル: ${model}` }),
          jsx('span', { role: 'status', children: status }),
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

    const dashboardStyles = `
      [data-pshermes-dashboard] {
        box-sizing: border-box; height: 100%; max-width: 60rem; margin: auto; overflow: auto;
        padding: clamp(12px, 3vw, 28px); line-height: 1.5; overflow-wrap: anywhere;
        color: var(--dsw-alias-label-primary, CanvasText); font-family: var(--dsw-font-family, system-ui);
        --panel-line: var(--dsw-alias-settings-card-stroke, GrayText);
        & h1 { margin: 0 0 12px; font-size: 1.5rem; font-weight: 650; }
        & h2 { margin: 20px 0 4px; font-size: 1.2rem; font-weight: 600; }
        & h3 { font-size: 1rem; font-weight: 600; }
        & nav { display: flex; flex-wrap: wrap; gap: 4px; border-bottom: 1px solid var(--panel-line); }
        & > div { min-width: 0; padding: 16px; border: 1px solid var(--panel-line);
          border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-settings-card-fill, Canvas); }
        & p, & ul, & dl { margin: 8px 0; }
        & ul { padding-inline-start: 1.25rem; }
        & li { padding-block: 3px; }
        & dl { display: grid; grid-template-columns: fit-content(40%) minmax(0, 1fr); gap: 8px 16px; }
        & dt { font-weight: 600; } & dd, & dd ul { margin: 0; }
        & button { font: inherit; color: inherit; background: var(--dsw-alias-bg-base, Canvas);
          margin: 3px; cursor: pointer; padding: 5px 10px; border: 1px solid var(--panel-line); border-radius: var(--dsw-radius-xs, 4px); }
        & button:hover:not(:disabled), & button[aria-pressed="true"] { border-color: currentColor; }
        & button[aria-pressed="true"] { font-weight: 650; box-shadow: inset 0 -2px currentColor; }
        & button:disabled { opacity: .55; cursor: not-allowed; }
        & [role="status"] { color: var(--dsw-alias-label-secondary, GrayText); font-size: .9em; }
        & [role="alert"] { color: var(--dsw-alias-state-error-primary, FireBrick); border-inline-start: 3px solid; padding-inline-start: 10px; }
      }`

    function AddProvider() {
      const [saving, setSaving] = React.useState(false)
      const [message, setMessage] = React.useState('')
      const submitting = React.useRef(false)
      const submit = async event => {
        event.preventDefault()
        if (submitting.current) return
        const form = event.currentTarget
        const fields = Object.fromEntries(new FormData(form))
        // Optional: an upstream listing that declares no efforts leaves the picker without them.
        const levels = String(fields.reasoningLevels ?? '').split(',').map(level => level.trim()).filter(Boolean)
        delete fields.reasoningLevels
        const body = JSON.stringify({ ...fields, ...(levels.length ? { reasoningLevels: levels } : {}) })
        form.elements.apiKey.value = ''
        submitting.current = true
        setSaving(true); setMessage('')
        try {
          const res = await fetch('/api/pshermes/provider/connections', { method: 'POST', cache: 'no-store',
            redirect: 'error', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(30000) })
          if (res.status === 409) setMessage('この接続名は既に登録されています。')
          else if (res.status === 400) setMessage('接続名・Base URL・API キーを確認してください。')
          else if (res.status === 201) {
            const { chatModels, listingFailed } = await res.json()
            form.reset()
            if (listingFailed) setMessage('登録済み。モデル一覧を取得できませんでした。')
            else if (chatModels) setMessage(`登録済み。モデル候補: ${chatModels} 件。会話のモデル一覧を開き直してください。`)
            else setMessage('登録済み。チャット対応モデルを確認できませんでした。')
          } else setMessage('登録結果を確認できませんでした。')
        } catch { setMessage('登録結果を確認できませんでした。自動再送はしません。') }
        finally { submitting.current = false; setSaving(false) }
      }
      return jsxs('details', { children: [
        jsx('summary', { children: 'プロバイダを追加' }),
        jsxs('form', { onSubmit: submit, children: [
          jsx('p', { children: 'OpenAI 互換 API の接続先を追加します。API キーはこの接続先にだけ送信されます。' }),
          ...[['id','接続名','text'], ['baseUrl','Base URL','url'], ['apiKey','API キー','password'], ['reasoningLevels','推論レベル（任意、例: low,high）','text']].map(([name,label,type]) =>
            jsx('p', { children: jsxs('label', { children: [label, ' ', jsx('input', { name, type, required:name !== 'reasoningLevels', disabled:saving,
              autoComplete:'off', ...(name === 'id' ? { pattern:'[a-z0-9][a-z0-9_\\\\-]{0,63}', title:'小文字の英数字・ハイフン・アンダースコア' } : {}) })] }) }, name)),
          jsx('button', { type:'submit', disabled:saving, children:saving ? '登録中…' : '登録' }),
          jsx('p', { role:'status', children:message }),
        ] }),
      ] })
    }

    function DashboardPanel() {
      // Null until the owner picks a tab: a Host that cannot run yet leads with Setup instead.
      const [tab, setTab] = React.useState(null)
      const [state, setState] = React.useState(null)
      const [observedAt, setObservedAt] = React.useState(null)
      const [loadError, setLoadError] = React.useState('')
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [results, setResults] = React.useState({})
      // Which route produced `results`: a setup publish only writes files, an apply restarts.
      const [resultOperation, setResultOperation] = React.useState('')
      const lifetime = React.useRef(null)
      const submitting = React.useRef(false)
      const revision = React.useRef(0)
      const accessError = status => status === 401 || status === 403 ? 'この画面にアクセスできません' : ''
      const request = (path, body) => fetch(`/api/pshermes/dashboard/${path}`, {
        cache: 'no-store', signal: AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(path === 'auth/login' ? 600_000 : 60_000)]),
        ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      })
      const refresh = async () => {
        const current = ++revision.current
        try {
          const response = await request('overview')
          if (!response.ok) throw new Error(accessError(response.status) || 'ダッシュボードを取得できませんでした')
          const value = await response.json()
          // An overview whose auth shape cannot be rendered is not adopted as authoritative state.
          if (value?.auth && typeof value.auth === 'object' && !Array.isArray(value.auth.registrations)) throw new Error('unusable overview')
          if (!lifetime.current.signal.aborted && current === revision.current) {
            setState(value); setObservedAt(new Date().toISOString()); setLoadError(''); setNotice(null)
            return value
          }
          return null
        } catch (cause) {
          if (!lifetime.current.signal.aborted && current === revision.current) {
            setState(null); setNotice(previous => previous && { ...previous, confirmed: false })
            setLoadError(cause.message === 'この画面にアクセスできません'
              ? cause.message : 'ダッシュボードを取得できませんでした。再読み込みしてください')
          }
          return null
        }
      }
      React.useEffect(() => {
        const controller = new AbortController()
        lifetime.current = controller
        let timer
        const poll = async () => {
          await refresh()
          if (!controller.signal.aborted) timer = setTimeout(poll, 5000)
        }
        void poll()
        return () => { controller.abort(); clearTimeout(timer) }
      }, [])
      const mutate = async (path, body) => {
        if (submitting.current) return
        submitting.current = true; setBusy(path); setError('')
        try {
          const response = await request(path, body)
          let result
          try { result = await response.json() } catch {
            setError(accessError(response.status) || 'サーバーの応答を確認できませんでした。変更が保存されたか不明です。この画面を再読み込みして状態を確認してください')
            return
          }
          if (result.perRuntime) { setResults(result.perRuntime); setResultOperation(path) }
          let message = ''
          if (!response.ok) {
            // The setup route's refusals are already fixed, owner-facing copies (sign-in, defect,
            // busy), and so is a seam refusal of the apply route (another profile's plan, a
            // namespace edited since it was read); the retry stays available either way.
            const verbatim = typeof result.error === 'string' && response.status === 409 && (path === 'setup/publish' || result.refused)
            message = accessError(response.status)
            if (!message) {
              if (result.committed) message = '変更の一部が保存された可能性があります。状態を確認してから再試行してください\n保存結果: 変更あり'
              else if (verbatim) message = result.error
              else if (response.status === 409) message = path.startsWith('auth/')
                ? '認証状態が変更されたか、認証処理が進行中です。完了後に状態を再読み込みしてから再試行してください（自動再試行しません）'
                : '適用できません。実行中の処理が完了してから再試行してください'
              else message = '操作を完了できませんでした。入力と状態を確認してください'
            }
            if (path === 'auth/login' && response.status === 409) {
              if (result.error === 'Choose an account in the dashboard to sign in.') message = '認証の一覧からログインするアカウントを選んでください'
              if (result.error === 'Sign in with the same account as the selected registration.') message = '選択した登録と同じアカウントでログインしてください'
            }
          }
          const latest = await refresh()
          if (response.ok) setNotice({ confirmed: !!latest })
          else { setNotice(null); setError(message) }
        } catch {
          setError('操作結果を確認できませんでした。変更が保存された可能性があります。状態を再読み込みしてください（自動再試行しません）')
        } finally { submitting.current = false; setBusy('') }
      }
      const button = (label, onClick, disabled) => jsx('button', { type: 'button', disabled: !!busy || !!loadError || !!disabled, onClick, children: label })
      const runtimeLines = loadError ? [] : ['hermes', 'pi', 'dsh'].map(harness => {
        const hold = state?.pending?.[harness]
        const applied = results[harness]
        let status = '未確認'
        if (applied === 'applied-hold-remains') status = 'Applied — Hold remains'
        else if (applied === 'failed') status = 'Failed'
        // A setup publish only writes Hermes' files; it does not restart the runtime.
        else if (applied === 'pending-host-restart' || (hold && hold !== 'none')
          || (harness === 'hermes' && applied === 'applied' && resultOperation === 'setup/publish')) status = 'Pending'
        else if (hold === 'none' && ['applied', 'applied-at-next-spawn'].includes(applied)) status = 'Active'
        return jsxs('li', { 'data-runtime': harness, children: [
          `${harness}: ${status} · hold: ${hold ?? '未確認'}`,
          hold === 'credential' && ' — キー変更の適用待ちです。ダッシュボードで適用してください',
          hold === 'model' && ' — モデル構成の適用待ちです',
          applied === 'applied-hold-remains' && ' — 適用は完了しましたが保留が残っています。次回の適用で解消されます',
          applied === 'applied-at-next-spawn' && ' — 次回の子プロセス起動時に適用されます',
          // Only the raw fallback outcome awaits a restart: a live 'applied' cleared the hold, and a
          // 'failed' live write is no evidence that a restart would adopt anything.
          harness === 'dsh' && applied === 'pending-host-restart' && ' — 次回Host再起動時に適用されます',
        ] }, harness)
      })
      const chooseAccount = state?.auth?.state === 'signed-out' && state.auth.registrations.length > 1
      const setupState = ['uninitialized', 'stale'].includes(state?.ready?.state)
      // index.js mounts the dashboard without an applyEngine unless readiness is active/stale, so
      // Apply on such a mount is a guaranteed 500 until the restart that recomputes readiness.
      const noApplyEngine = state?.ready?.state === 'uninitialized' || state?.ready?.state === 'validation'
      const publishedBeforeRestart = noApplyEngine && resultOperation === 'setup/publish' && Object.keys(results).length > 0
      const tabs = setupState ? ['Setup', 'Overview'] : ['Overview']
      const needsApply = !noApplyEngine && !loadError && (state?.ready?.state === 'stale'
        || Object.values(state?.pending ?? {}).some(hold => hold && hold !== 'none'))
      const activeTab = tabs.includes(tab) ? tab : tabs[0]
      let registryStatus = '確認中…'
      if (loadError) registryStatus = '未確認'
      else if (state) registryStatus = state.registryValid ? 'Valid' : 'Invalid — models.yml と .env を確認してください'
      let content
      if (activeTab === 'Setup') {
        let intro = '設定がまだ公開されていません。生成して適用すると、dsh・Pi・Hermes のネイティブ設定ファイルが公開されます。dsh への反映には Host の再起動が必要です。'
        if (publishedBeforeRestart) intro = '設定を公開しました。まず Host を再起動してください'
        else if (state?.ready?.state === 'stale') intro = '公開済みの設定がレジストリと一致していません（ドリフト）。生成して適用すると、現在のレジストリの内容で再公開されます。'
        content = jsxs('div', { children: [
          jsx('p', { children: intro }),
          state?.auth?.state === 'signed-out' && state.usesChatgpt && jsxs('div', { children: [
            jsx('p', { children: 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。' }),
            // Several registrations need a registrationId, which only Overview's account list can pick.
            chooseAccount ? jsx('p', { children: 'Overview の認証欄からアカウントを選んでログインしてください' })
              : button('ChatGPT にログイン', () => mutate('auth/login', { consent: true })),
          ] }),
          button('設定を生成して適用', () => mutate('setup/publish', {})),
          Object.keys(results).length > 0 && jsxs('div', { 'data-pshermes-setup-outcome': '', children: [
            jsx('ul', { children: runtimeLines }),
            // Nothing here restarts Hermes, so its files land while the hold stands; a real apply
            // that cleared the hold is the one case where this qualifier would not be true.
            resultOperation === 'setup/publish' && results.hermes === 'applied' && state?.pending?.hermes !== 'none'
              && !noApplyEngine
              && jsx('p', { children: 'Hermes の設定ファイルを公開しました。反映には適用 (Apply) が必要です' }),
          ] }),
        ] })
      }
      if (activeTab === 'Overview') {
        let missing = '未確認'
        if (Array.isArray(state?.incomplete)) {
          if (state.incomplete.length) missing = jsx('ul', { children: state.incomplete.map(item =>
            jsx('li', { children: `${item.providerId}: ${item.secretEnv}` }, item.providerId)) })
          else if (state.registryValid) missing = 'なし'
        }
        content = jsxs('div', { children: [
          jsxs('dl', { children: [
            jsx('dt', { children: 'Registry:' }), jsx('dd', { children: registryStatus }),
            jsx('dt', { children: '未登録のキー' }), jsx('dd', { children: missing }),
            jsx('dt', { children: '認証:' }), jsx('dd', { children: loadError ? '未確認' : state?.auth?.state ?? '確認中…' }),
          ] }),
          state?.auth?.state === 'signed-out' && jsx('p', { children: 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。' }),
          jsx('ul', { children: state?.auth?.registrations?.map(item => jsx('li', { children: [`${item.label} · ${item.connected ? 'Connected' : 'Disconnected'}`,
            chooseAccount && button('このアカウントでログイン', () => mutate('auth/login', { consent: true, registrationId: item.id }))] }, item.id)) }),
          jsx('p', { children: 'ChatGPT ログインは Host と同じマシンのブラウザで実行してください（リモート WebUI 非対応）' }),
          !chooseAccount && button('ChatGPT にログイン', () => mutate('auth/login', { consent: true })), button('ログアウト', () => mutate('auth/logout', {})),
          state?.canAddProvider && jsx(AddProvider, {}),
          jsx('h3', { children: 'Runtimes' }), jsx('ul', { children: runtimeLines }),
          Object.values(results).includes('failed') && jsx('p', { children: 'Failed はこの画面で観測した結果です。再読み込み後は保留状態のみ確認できます。' }),
          needsApply && button('Apply', () => mutate('apply', {})),
        ] })
      }
      // A Host with no published configuration shows why before it shows any panel: the panel
      // itself needs a registry, so this banner is the first thing an owner reads.
      const readiness = !loadError && state?.ready && state.ready.state !== 'active' && state.ready.state !== 'stale'
        ? jsx('p', { role: 'alert', 'data-pshermes-readiness': state.ready.state, children:
          state.ready.state === 'validation' ? state.ready.defect : '設定が未初期化です。ダッシュボードで初期化してください' }) : null
      return jsxs('section', { 'aria-label': 'pshermes dashboard', 'data-pshermes-dashboard': '',
        children: [jsx('style', { children: dashboardStyles }),
          jsx('h1', { children: 'pshermes' }), readiness,
          jsx('nav', { 'aria-label': 'Dashboard tabs', children: tabs.map(name =>
            jsx('button', { type: 'button', 'aria-pressed': activeTab === name, onClick: () => setTab(name), children: name }, name)) }),
          jsx('h2', { children: activeTab }), loadError && jsx('p', { role: 'alert', children: loadError }),
          jsx('p', { role: 'status', children: `${loadError ? '最新の状態は未確認です。' : ''}${observedAt ? `最終取得成功: ${observedAt}` : 'まだ状態を取得できていません'}` }),
          error && jsx('p', { role: 'alert', style: { whiteSpace: 'pre-wrap' }, children: error }),
          notice && jsx('p', { role: 'status', style: { whiteSpace: 'pre-wrap' }, children:
            `${notice.confirmed && !loadError ? '保存しました。' : '保存は完了しました。'}${state && !loadError
              ? 'Overview で適用状態を確認してください。' : '最新の状態は未確認です。再読み込みして確認してください。'}` }),
          busy && jsx('p', { role: 'status', children: busy === 'auth/login' ? 'ブラウザで認証を完了してください' : '処理中…' }), loadError !== 'この画面にアクセスできません' && content,
        ] })
    }

    exports.inject = ['slots', 'uiWorkspace', 'sessions', 'workspaces', 'modelDirectories']
    exports.apply = ctx => {
      // An owned conversation has no native dsh Agent, so dsh's own model selection cannot run on
      // it. Serve the harness catalogue from the Host and keep the picker usable for those views.
      const startHarness = async (harness, workspaceId, selection) => {
        const response = await fetch(`/api/pshermes/${harness}/sessions`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...(workspaceId === undefined ? {} : { workspaceId }),
            ...(selection?.model === undefined ? {} : { model: selection.model, provider: selection.provider,
              ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }) }) }),
          signal: AbortSignal.timeout(30_000),
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? '会話を作成できませんでした')
        if (typeof result.sessionId !== 'string') throw new Error('会話の作成結果を確認できませんでした')
        if (!ctx.sessions.list.getSnapshot().byId[result.sessionId]) await ctx.sessions.refresh()
        ctx.uiWorkspace.openSession(result.sessionId)
      }
      const models = ctx.modelDirectories
      const originalDirectoryFor = models.directoryFor
      const adapted = new WeakSet()
      let refreshingLocalModels
      const directoryFor = function (sessionId) {
        const directory = originalDirectoryFor.call(this, sessionId)
        const harness = ownedHarness(sessionId, ctx.sessions.list.getSnapshot().byId[sessionId])
        if (!directory || adapted.has(directory)) return directory
        if (!harness) {
          if (typeof directory.load !== 'function' || ctx.sessions.subagentAddress?.(sessionId) !== undefined) return directory
          const nativeLoad = directory.load
          // Hook the picker, not the shared catalog: the Host's change notification reloads that catalog.
          directory.load = async function (...args) {
            refreshingLocalModels ??= fetch('/api/pshermes/provider/models', {
              cache: 'no-store', signal: AbortSignal.timeout(16_000),
            }).catch(() => {}).finally(() => { refreshingLocalModels = undefined })
            await refreshingLocalModels
            return nativeLoad.apply(this, args)
          }
          adapted.add(directory)
          ctx.sessions.scope(sessionId).effect(() => () => {
            directory.load = nativeLoad
            adapted.delete(directory)
          }, 'pshermes.local-model-directory')
          return directory
        }
        if (typeof directory.store?.update !== 'function') return directory
        adapted.add(directory)
        const nativeCatalog = directory.catalog
        const nativeProjected = directory.projected
        const nativeSessions = directory.sessions
        let catalog = []
        let current
        const entryFor = selection => catalog.find(entry => entry.model === selection.model
          && (selection.provider === undefined || entry.provider === selection.provider))
        directory.projected = { getSnapshot: () => current ? { next: current, lastUsed: current } : nativeProjected.getSnapshot() }
        directory.catalog = {
          reasoningFor: selection => entryFor(selection)?.reasoning ?? nativeCatalog.reasoningFor(selection),
          store: { getSnapshot: () => {
            const state = nativeCatalog.store.getSnapshot()
            if (!state.value) return state
            const groups = []
            for (const entry of catalog) {
              let group = groups.find(candidate => candidate.id === entry.provider)
              if (!group) { group = { id: entry.provider, name: entry.providerName ?? entry.provider, models: [] }; groups.push(group) }
              if (!group.models.some(model => model.id === entry.model)) group.models.push({ id: entry.model, name: entry.name ?? entry.model, reasoning: entry.reasoning })
            }
            return { ...state, value: { ...state.value, groups } }
          } },
          async load() {
            try {
              // Both owned pickers ask through their session: Pi refreshes its own child, Hermes
              // verifies the provider-scoped listing. A 404 names a stale view, so it must surface.
              const query = `?sessionId=${encodeURIComponent(sessionId)}`
              const response = await fetch(`/api/pshermes/${harness}/models${query}`, { cache: 'no-store', signal: AbortSignal.timeout(harness === 'pi' ? 17_000 : 13_000) })
              if (!response.ok) throw new Error('モデル対応表を取得できませんでした')
              const result = await response.json()
              if (!Array.isArray(result.models)) throw new Error('モデル対応表を確認できませんでした')
              catalog = result.models
              const settingsResponse = await fetch(`/api/pshermes/${harness}/settings?sessionId=${encodeURIComponent(sessionId)}`,
                { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
              if (settingsResponse.ok) {
                const settings = await settingsResponse.json()
                const entry = entryFor({ model: settings.model ?? settings.selectedModel, provider: settings.provider })
                const effort = settings.reasoningEffort ?? settings.selectedReasoningEffort
                if (entry) current = { model: entry.model, provider: entry.provider, ...(effort ? { reasoningEffort: effort } : {}) }
              }
            } catch (error) {
              if (!directory.disposed) directory.store.update(state => { state.status = 'error'; state.error = error.message })
              throw error
            }
          },
        }
        directory.sessions = { async selectModel(selection) {
          try {
            const entry = entryFor(selection)
            if (!entry) return { ok: false, error: { code: 'pshermes/model-selection', message: 'このハーネスでは選べないモデルです' } }
            const same = current !== undefined && current.model === entry.model && current.provider === entry.provider
            if (same) {
              const response = await fetch(`/api/pshermes/${harness}/reasoning`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId, ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }) }),
                signal: AbortSignal.timeout(30_000),
              })
              const result = await response.json()
              if (!response.ok) throw new Error(result.error ?? 'effortを変更できませんでした')
              current = { ...current, ...(result.reasoningEffort === undefined ? {} : { reasoningEffort: result.reasoningEffort }) }
              directory.syncInputs?.()
              return { ok: true, value: { selected: current } }
            }
            // A different model changes this owned view in place; a refusal keeps its native session.
            const response = await fetch(`/api/pshermes/${harness}/model`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sessionId, model: entry.model, provider: entry.provider,
                ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }) }),
              signal: AbortSignal.timeout(30_000),
            })
            const result = await response.json()
            // 503 carries `reason` for diagnosis; the owner cannot act on a refusal it cannot read.
            if (!response.ok) throw new Error(result.error === undefined ? 'モデルを変更できませんでした'
              : [result.error, result.reason].filter(part => typeof part === 'string' && part).join(' — '))
            current = { ...(result.selected ?? { model: entry.model, provider: entry.provider }) }
            directory.syncInputs?.()
            return { ok: true, value: { selected: current } }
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
      // dsh reuses any blank Session in the workspace, and an owned Hermes/Pi conversation stays
      // blank until its first turn, so a new dsh conversation must not adopt it.
      const startFresh = async workspaceId => {
        const sessionId = await ctx.sessions.create({ workspaceId }).catch(error => {
          if (error?.rpcError?.code === 'auth/login-required') throw new Error(error.rpcError.message)
          throw error
        })
        ctx.uiWorkspace.openSession(sessionId)
        return sessionId
      }
      const defaultStartSession = function (workspaceId, options) {
        if (options?.agentPreset !== undefined || options?.prompt !== undefined || options?.clearPreviousDraft === true) {
          return originalStartSession.call(this, workspaceId, options)
        }
        const active = Object.values(ctx.sessions.list.getSnapshot().byId).find(session => session.retainedBy?.mainView > 0)
        const target = workspaceId ?? currentWorkspace(ctx.workspaces.list.getSnapshot().items, active?.id)
        return startFresh(target).catch(error => {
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
          await startFresh(workspaceId)
          return
        }
        if (!['hermes', 'pi'].includes(harness)) throw new Error('会話モードを選択してください')
        await startHarness(harness, workspaceId)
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
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'pshermes-dashboard' }, DashboardPanel))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: 'pshermes-dashboard', order: 1, label: () => 'pshermes',
      }, HermesMark))
    }
    return exports
  },
})
