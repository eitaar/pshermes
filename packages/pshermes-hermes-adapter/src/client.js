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
      style.textContent = '[data-ds-dark-theme] img[data-pshermes-brand]{filter:invert(1)} [data-approval-key^="pshermes-approval:"] p{white-space:pre-wrap;overflow-wrap:anywhere}'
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
        padding: clamp(16px, 3vw, 32px); line-height: 1.6; overflow-wrap: anywhere;
        color: var(--dsw-alias-label-primary, CanvasText); font-family: var(--dsw-font-family, system-ui);
        --panel-line: var(--dsw-alias-settings-card-stroke, GrayText);
        --panel-fill: var(--dsw-alias-settings-card-fill, Canvas);
        --panel-muted: var(--dsw-alias-label-secondary, GrayText);
        --panel-warn: var(--dsw-alias-state-warning-primary, currentColor);
        --panel-bad: var(--dsw-alias-state-error-primary, FireBrick);
        & h1 { margin: 0; font-size: 1.25rem; font-weight: 650; }
        & h2 { margin: 0 0 8px; font-size: .85rem; font-weight: 600; color: var(--panel-muted); }
        & h3 { margin: 0 0 4px; font-size: .95rem; font-weight: 600; }
        & p, & ul, & dl { margin: 0; }
        & ul { padding-inline-start: 1.1rem; }
        & li { padding-block: 2px; }
        & > header { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
        & > section { margin-top: 24px; }
        & > section + section { margin-top: 20px; }
        & .badge { padding: 1px 8px; border: 1px solid var(--panel-line); border-radius: 999px;
          font-size: .8rem; font-weight: 600; white-space: nowrap; }
        & .badge[data-tone="ok"] { border-color: currentColor; }
        & .badge[data-tone="warn"] { border-color: var(--panel-warn); color: var(--panel-warn); }
        & .badge[data-tone="bad"] { border-color: var(--panel-bad); color: var(--panel-bad); }
        & .badge[data-tone="muted"] { color: var(--panel-muted); }
        & .card { padding: 16px; border: 1px solid var(--panel-line); background: var(--panel-fill);
          border-radius: var(--dsw-radius-sm, 8px); }
        & .card + .card { margin-top: 8px; }
        & .card p { margin-top: 2px; color: var(--panel-muted); font-size: .9rem; }
        & .card .row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
        & .rows { border: 1px solid var(--panel-line); background: var(--panel-fill); border-radius: var(--dsw-radius-sm, 8px); }
        & .line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; padding: 10px 16px; }
        & .line + .line { border-top: 1px solid var(--panel-line); }
        & .line strong { min-width: 4.5rem; font-weight: 600; }
        & .line .note { color: var(--panel-muted); font-size: .85rem; }
        & button { font: inherit; color: inherit; background: var(--dsw-alias-bg-base, Canvas); cursor: pointer;
          min-height: 32px; padding: 5px 12px; border: 1px solid var(--panel-line); border-radius: var(--dsw-radius-xs, 4px); }
        & button:hover:not(:disabled) { border-color: currentColor; }
        & button[aria-pressed="true"] { font-weight: 650; border-color: currentColor; }
        & button.primary { background: var(--dsw-alias-label-primary, CanvasText); color: var(--dsw-alias-bg-base, Canvas);
          border-color: transparent; font-weight: 600; }
        & button:disabled { opacity: .55; cursor: not-allowed; }
        & :focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
        & details { margin-top: 24px; }
        & summary { cursor: pointer; font-size: .85rem; font-weight: 600; color: var(--panel-muted); }
        & dl { display: grid; grid-template-columns: fit-content(40%) minmax(0, 1fr); gap: 8px 16px; margin-top: 12px; }
        & dt { font-weight: 600; } & dd, & dd ul { margin: 0; }
        & .field { display: grid; gap: 3px; margin-top: 12px; }
        & .field > label { font-weight: 600; font-size: .9rem; }
        & .field small { color: var(--panel-muted); font-size: .8rem; }
        & .field input { font: inherit; color: inherit; background: var(--dsw-alias-bg-base, Canvas); min-height: 32px;
          padding: 5px 8px; border: 1px solid var(--panel-line); border-radius: var(--dsw-radius-xs, 4px); }
        & .field input[aria-invalid="true"] { border-color: var(--panel-bad); }
        & .field .field-error { color: var(--panel-bad); font-size: .8rem; }
        & fieldset { margin: 12px 0 0; padding: 8px 10px; border: 1px solid var(--panel-line); border-radius: var(--dsw-radius-xs, 4px); }
        & legend { padding-inline: 4px; color: var(--panel-muted); font-size: .85rem; }
        & .levels { display: flex; flex-wrap: wrap; gap: 6px 14px; }
        & .levels label { display: inline-flex; align-items: center; gap: 4px; font-size: .9rem; }
        & [role="status"] { color: var(--panel-muted); font-size: .85rem; }
        & [role="alert"] { color: var(--panel-bad); border-inline-start: 3px solid; padding-inline-start: 10px; }
      }`

    // The catalog's own spellings: the server validates the same list on save.
    const reasoningLevels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    const badge = (label, tone) => jsx('span', { className: 'badge', 'data-tone': tone, children: label })
    // Polling refreshes every few seconds, so a relative age needs no clock of its own.
    const age = since => {
      const seconds = Math.max(0, Math.round((Date.now() - Date.parse(since)) / 1000))
      return seconds < 60 ? `${seconds}秒前` : `${Math.round(seconds / 60)}分前`
    }
    const field = (name, label, type, extra) => {
      const id = `pshermes-provider-${name}`
      return jsxs('div', { className: 'field', children: [
        jsx('label', { htmlFor: id, children: label }),
        jsx('input', { id, name, type, autoComplete: 'off', ...extra }),
      ] }, name)
    }

    function AddProvider() {
      const [open, setOpen] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [message, setMessage] = React.useState('')
      const [problems, setProblems] = React.useState({})
      const submitting = React.useRef(false)
      const submit = async event => {
        event.preventDefault()
        if (submitting.current) return
        const form = event.currentTarget
        const data = new FormData(form)
        const id = String(data.get('id') ?? ''), baseUrl = String(data.get('baseUrl') ?? ''), apiKey = String(data.get('apiKey') ?? '')
        // Local fields answer before the request; the server judges the connection as a whole.
        const invalid = (name, problem) => { setProblems({ [name]: problem }); form.elements[name]?.focus(); return true }
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) return invalid('id', '小文字の英数字・ハイフン・アンダースコアで入力してください')
        if (!URL.canParse(baseUrl) || !/^https?:$/.test(new URL(baseUrl).protocol)) return invalid('baseUrl', 'http:// または https:// で始まる URL を入力してください')
        if (!apiKey) return invalid('apiKey', 'API キーを入力してください')
        const levels = data.getAll('reasoningLevels').map(String)
        setProblems({})
        form.elements.apiKey.value = ''
        submitting.current = true
        setSaving(true); setMessage('')
        try {
          const res = await fetch('/api/pshermes/provider/connections', { method: 'POST', cache: 'no-store',
            redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, baseUrl, apiKey,
              ...(levels.length ? { reasoningLevels: levels } : {}) }), signal: AbortSignal.timeout(30000) })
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
      if (!open) return jsxs('div', { children: [
        jsx('p', { children: 'OpenAI 互換 API の接続先を追加できます。' }),
        jsx('button', { type: 'button', onClick: () => setOpen(true), children: 'プロバイダを追加' }),
      ] })
      const option = (name, label, type) => field(name, label, type, { required: true, disabled: saving, 'aria-invalid': problems[name] ? 'true' : undefined,
        ...(problems[name] ? { 'aria-describedby': `pshermes-provider-${name}-error` } : {}),
        ...(name === 'id' ? { pattern: '[a-z0-9][a-z0-9_\\-]{0,63}' } : {}) })
      return jsxs('form', { onSubmit: submit, noValidate: true, children: [
        jsx('p', { children: 'API キーはこの接続先にだけ送信され、画面には再表示しません。' }),
        option('id', '接続名', 'text'),
        problems.id && jsx('p', { className: 'field-error', id: 'pshermes-provider-id-error', children: problems.id }),
        option('baseUrl', 'Base URL', 'url'),
        problems.baseUrl && jsx('p', { className: 'field-error', id: 'pshermes-provider-baseUrl-error', children: problems.baseUrl }),
        option('apiKey', 'API キー', 'password'),
        problems.apiKey && jsx('p', { className: 'field-error', id: 'pshermes-provider-apiKey-error', children: problems.apiKey }),
        jsxs('fieldset', { children: [
          jsx('legend', { children: '推論レベル（任意）' }),
          jsx('div', { className: 'levels', children: reasoningLevels.map(level =>
            jsxs('label', { children: [
              jsx('input', { type: 'checkbox', name: 'reasoningLevels', value: level, disabled: saving }), level,
            ] }, level)) }),
          jsx('small', { children: '接続先が一覧で推論レベルを返さない場合だけ指定します。' }),
        ] }),
        jsxs('div', { className: 'row', children: [
          jsx('button', { type: 'submit', className: 'primary', disabled: saving, children: saving ? '登録中…' : '登録' }),
          jsx('button', { type: 'button', disabled: saving, onClick: () => { setOpen(false); setProblems({}); setMessage('') }, children: '閉じる' }),
        ] }),
        jsx('p', { role: 'status', children: message }),
      ] })
    }

    function DashboardPanel() {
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
            const verbatim = typeof result.error === 'string' && response.status === 409
              && (path === 'setup/publish' || path === 'setup/initialize' || result.refused)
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
          setError('操作結果を確認できませんでした。変更が保存された可能性があります。状態を再読み込みしてから確認してください（自動再試行しません）')
        } finally { submitting.current = false; setBusy('') }
      }
      const action = (label, onClick, disabled) => jsx('button', { type: 'button', className: 'primary', disabled: !!busy || !!loadError || !!disabled, onClick, children: label })
      const rows = loadError ? [] : ['hermes', 'pi', 'dsh'].map(harness => {
        const applied = results[harness]
        let status = ['未確認', 'muted']
        if (applied === 'failed') status = ['失敗', 'bad']
        // A setup publish only writes Hermes' files; it does not restart the runtime.
        else if (applied === 'pending-host-restart'
          || (harness === 'hermes' && applied === 'applied' && resultOperation === 'setup/publish')) status = ['適用待ち', 'warn']
        else if (['applied', 'applied-at-next-spawn'].includes(applied)) status = ['適用済み', 'ok']
        const note = applied === 'applied-at-next-spawn' ? '次回の子プロセス起動時に適用されます'
          : harness === 'dsh' && applied === 'pending-host-restart' ? '次回Host再起動時に適用されます'
          : ''
        return { harness, status: status[0], tone: status[1], note }
      })
      const chooseAccount = state?.auth?.state === 'signed-out' && state.auth.registrations.length > 1
      // index.js mounts the dashboard without an applyEngine unless readiness is active/stale, so
      // Apply on such a mount is a guaranteed 500 until the restart that recomputes readiness.
      const noApplyEngine = state?.ready?.state === 'uninitialized' || state?.ready?.state === 'validation'
      const publishedBeforeRestart = noApplyEngine && resultOperation === 'setup/publish' && Object.keys(results).length > 0
      const needsApply = !noApplyEngine && !loadError && state?.ready?.state === 'stale'
      let registryStatus = '確認中…'
      if (loadError) registryStatus = '未確認'
      else if (state) registryStatus = state.registryValid ? '有効' : '要修正 — models.yml と .env を確認してください'
      let missing = '未確認'
      if (Array.isArray(state?.incomplete)) {
        if (state.incomplete.length) missing = jsx('ul', { children: state.incomplete.map(item =>
          jsx('li', { children: `${item.providerId}: ${item.secretEnv}` }, item.providerId)) })
        else if (state.registryValid) missing = 'なし'
      }
      const signedOut = !loadError && state?.auth?.state === 'signed-out'
      const actionCards = []
      if (loadError) {
        actionCards.push({ title: '状態を取得できません', body: '再読み込みしてから操作してください。' })
      } else if (state?.ready?.state === 'uninitialized') {
        // The store precedes its publication: until a registry exists there is nothing to generate
        // a native configuration from, and the dashboard is the only surface that can create one.
        const stored = !!state.registryValid
        actionCards.push({ title: publishedBeforeRestart ? '設定を公開しました'
            : stored ? '設定がまだ公開されていません' : '設定がまだありません',
          body: publishedBeforeRestart ? 'まず Host を再起動してください'
            : stored ? '生成して適用すると、dsh・Pi・Hermes のネイティブ設定ファイルが公開されます。dsh への反映には Host の再起動が必要です。'
            : 'レジストリと推論キーを作成します。作成後に設定を公開し、Host を再起動すると会話を開始できます。',
          action: stored ? ['設定を生成して適用', () => mutate('setup/publish', {})] : ['設定を作成', () => mutate('setup/initialize', {})] })
      } else if (state?.ready?.state === 'stale') {
        actionCards.push({ title: '設定を再公開してください',
          body: '公開済みの設定がレジストリと一致していません（ドリフト）。生成して適用すると、現在のレジストリの内容で再公開されます。',
          action: ['適用', () => mutate('apply', {})] })
      } else if (needsApply) {
        actionCards.push({ title: '保留中の変更があります',
          body: '設定を適用します。', action: ['適用', () => mutate('apply', {})] })
      }
      if (state?.localProvider?.state === 'failed') {
        actionCards.push({ title: 'ローカルプロバイダを起動できません',
          body: state.localProvider.reason === 'port-in-use'
            ? 'このポートは他のプログラムが使用しています。そのプログラムを停止して Host を再起動してください。'
            : '接続設定を読み込めませんでした。models.yml と .env を確認して Host を再起動してください。' })
      }
      if (signedOut && (state?.usesChatgpt || (state?.ready?.state === 'uninitialized' && !state?.registryValid))) {
        actionCards.push({ title: 'ChatGPT にログインしてください',
          body: chooseAccount ? '詳細の認証欄から、ログインするアカウントを選べます。'
            : 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。Host と同じマシンのブラウザで実行します（リモート WebUI 非対応）。',
          action: chooseAccount ? null : ['ChatGPT にログイン', () => mutate('auth/login', { consent: true })] })
      }
      const readiness = !loadError && state?.ready && state.ready.state !== 'active' && state.ready.state !== 'stale'
        ? jsx('p', { role: 'alert', 'data-pshermes-readiness': state.ready.state, children:
          state.ready.state === 'validation' ? state.ready.defect : '設定が未初期化です。ダッシュボードで初期化してください' }) : null
      const health = loadError ? ['未確認', 'muted']
        : !state ? ['確認中…', 'muted']
        : state.ready?.state === 'validation' ? ['設定エラー', 'bad']
        : state.ready?.state === 'uninitialized' ? ['未初期化', 'warn']
        : needsApply || state.ready?.state === 'stale' ? ['要適用', 'warn'] : ['稼働中', 'ok']
      return jsxs('section', { 'aria-label': 'pshermes dashboard', 'data-pshermes-dashboard': '',
        children: [jsx('style', { children: dashboardStyles }),
          jsxs('header', { children: [
            jsx('h1', { children: 'pshermes' }), badge(health[0], health[1]),
            jsx('p', { role: 'status', children: `${loadError ? '最新の状態は未確認です。' : ''}${observedAt
              ? `最終更新: ${age(observedAt)}` : 'まだ状態を取得できていません'}` }),
          ] }),
          readiness,
          loadError && jsx('p', { role: 'alert', children: loadError }),
          busy && jsx('p', { role: 'status', children: busy === 'auth/login' ? 'ブラウザで認証を完了してください' : '処理中…' }),
          error && jsx('p', { role: 'alert', style: { whiteSpace: 'pre-wrap' }, children: error }),
          notice && jsx('p', { role: 'status', style: { whiteSpace: 'pre-wrap' }, children:
            `${notice.confirmed && !loadError ? '保存しました。' : '保存は完了しました。'}${state && !loadError
              ? '適用状態を確認してください。' : '最新の状態は未確認です。再読み込みして確認してください。'}` }),
          loadError === 'この画面にアクセスできません' ? null : jsxs('div', { children: [
            jsxs('section', { 'aria-label': 'やること', 'data-pshermes-todo': '', children: [
              jsx('h2', { children: 'やること' }),
              actionCards.length === 0
                ? jsx('p', { role: 'status', children: '対応は不要です。' })
                : actionCards.map(card => jsxs('div', { className: 'card', 'data-pshermes-action': '', children: [
                  jsx('h3', { children: card.title }), card.body && jsx('p', { children: card.body }),
                  card.action && jsx('div', { className: 'row', children: action(card.action[0], card.action[1]) }),
                ] }, card.title)),
            ] }),
            jsx('section', { 'aria-label': 'ランタイム', 'data-pshermes-runtimes': '', children: [
              jsx('h2', { children: 'ランタイム' }),
              rows.length === 0 ? jsx('p', { role: 'status', children: '未確認です。' })
                : jsx('div', { className: 'rows', ...(Object.keys(results).length ? { 'data-pshermes-setup-outcome': '' } : {}),
                  children: rows.map(row => jsxs('div', { className: 'line', 'data-runtime': row.harness, children: [
                    jsx('strong', { children: row.harness }), badge(row.status, row.tone),
                    row.note && jsx('span', { className: 'note', children: row.note }),
                  ] }, row.harness)) }),
            ] }),
            state?.canAddProvider && jsxs('section', { 'aria-label': 'プロバイダ', 'data-pshermes-providers': '', children: [
              jsx('h2', { children: 'プロバイダ' }), jsx('div', { className: 'card', children: jsx(AddProvider, {}) }),
            ] }),
            jsxs('details', { children: [
              jsx('summary', { children: '詳細' }),
              jsxs('dl', { children: [
                jsx('dt', { children: 'レジストリ' }), jsx('dd', { children: registryStatus }),
                jsx('dt', { children: '未登録のキー' }), jsx('dd', { children: missing }),
                jsx('dt', { children: '認証' }), jsx('dd', { children:
                  loadError ? '未確認' : state?.auth?.state === 'stored' ? '接続済み' : state?.auth?.state === 'signed-out' ? '未接続' : '確認中…' }),
              ] }),
              state?.auth?.registrations?.length > 0 && jsx('ul', { children: state.auth.registrations.map(item =>
                jsxs('li', { children: [`${item.label ?? item.id} · ${item.connected ? '接続済み' : '未接続'}`,
                  chooseAccount && action('このアカウントでログイン', () => mutate('auth/login', { consent: true, registrationId: item.id }))] }, item.id)) }),
              jsxs('div', { className: 'row', children: [
                signedOut && !chooseAccount && action('ChatGPT にログイン', () => mutate('auth/login', { consent: true })),
                jsx('button', { type: 'button', disabled: !!busy || !!loadError, onClick: () => mutate('auth/logout', {}), children: 'ログアウト' }),
              ] }),
              Object.values(results).includes('failed') && jsx('p', { children: '失敗はこの画面で観測した結果です。再読み込み後は保留状態のみ確認できます。' }),
              signedOut && jsx('p', { children: 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。' }),
              jsx('p', { children: 'ChatGPT ログインは Host と同じマシンのブラウザで実行してください（リモート WebUI 非対応）。' }),
            ] }),
          ] }),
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
        const nativeSelect = directory.selectModel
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
        const selectModel = async selection => {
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
            const send = confirmExpensive => fetch(`/api/pshermes/${harness}/model`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sessionId, model: entry.model, provider: entry.provider,
                ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
                ...(confirmExpensive ? { confirmExpensive: true } : {}) }),
              signal: AbortSignal.timeout(30_000),
            })
            let response = await send(false)
            let result = await response.json()
            // Hermes asks before it will run an expensive model. The answer is the owner's, so the
            // refusal becomes a question and only an approval is resubmitted as a confirmation.
            if (response.status === 409 && result.confirmRequired === true) {
              const approved = typeof window.confirm === 'function'
                && window.confirm(`${result.error ?? ''}

${entry.model} に切り替えますか？`)
              if (!approved) throw new Error(result.error ?? 'モデルを変更できませんでした')
              response = await send(true)
              result = await response.json()
            }
            // 503 carries `reason` for diagnosis; the owner cannot act on a refusal it cannot read.
            if (!response.ok) throw new Error(result.error === undefined ? 'モデルを変更できませんでした'
              : [result.error, result.reason].filter(part => typeof part === 'string' && part).join(' — '))
            current = { ...(result.selected ?? { model: entry.model, provider: entry.provider }) }
            directory.syncInputs?.()
            return { ok: true, value: { selected: current } }
          } catch (error) {
            return { ok: false, error: { code: 'pshermes/model-selection', message: error.message } }
          }
        }
        // dsh 0.2.3 invokes a callback; 0.2.2 invokes the sessions service.
        if (typeof nativeSelect === 'function') directory.selectModel = selectModel
        else directory.sessions = { selectModel }
        ctx.sessions.scope(sessionId).effect(() => () => {
          directory.catalog = nativeCatalog
          directory.projected = nativeProjected
          if (typeof nativeSelect === 'function') directory.selectModel = nativeSelect
          else directory.sessions = nativeSessions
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
      ctx.slots.inject('conversation.composer', () => ctx.slots.register({
        name: 'conversation.composer', id: 'pshermes-approval', priority: -1,
        select: ({ sessionId, session, pendingInteraction: pending }) => {
          if (!sessionId || ownedHarness(sessionId, session) !== 'hermes' || pending?.kind !== 'question' || pending.questions.length !== 1) return null
          const item = pending.questions[0]
          return item.id.startsWith('pshermes-approval:') && item.intent?.kind === 'approval' ? { pending, item } : null
        },
      }, ({ matched: { pending, item }, renderFactorySlot }) => {
        const canAnswer = () => {
          const state = pending.snapshot()
          return state.channel !== 'none' && !state.closed
        }
        const answer = label => canAnswer() && pending.answer({ answers: [{ id: item.id, selected: [label] }] })
        return renderFactorySlot('conversation.approval.card', {
          requestKey: `pshermes-approval:${pending.key}`, title: item.question,
          description: item.detail?.replace(/^(`{3,})\n([\s\S]*)\n\1$/, '$2'),
          canAnswer, onAllow: () => answer(item.intent.approve), onReject: () => answer(item.intent.reject),
          ...(item.intent.always ? { onAlways: () => answer(item.intent.always) } : {}),
        })
      }))
      ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
        name: 'tool.call.toolview', key: 'skill_view',
      }, ({ phase, block, callId, inspect }) => {
        if (phase === 'result' && callId.startsWith('hermes:') && block.meta?.pshermesSkillRead === true) return null
        // Pending, failed, older and reference-only reads retain inspectable tool evidence.
        return jsxs('details', { children: [
          jsx('summary', { children: ['skill_view', block.args?.name, block.isError && '失敗'].filter(Boolean).join(' · ') }),
          jsx('pre', { children: block.call?.argsRaw ?? block.argsRaw ?? '' }),
          ...(block.content ?? []).filter(part => part.type === 'text').map((part, index) => jsx('pre', { children: part.text }, index)),
          inspect && jsx('button', { type: 'button', onClick: inspect, children: '詳細' }),
        ] })
      }))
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
