import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const React = {
  useState: initial => [initial, () => {}],
  useEffect: () => {},
  useRef: value => ({ current: value }),
}
const runtime = {
  react: React,
  'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
  '@deepseek-ai/dsh-client-ui-primitives': { Menu: 'Menu', BrandWordmark: 'BrandWordmark' },
}

async function load(harness = {}, fetch) {
  const registrations = new Map()
  const register = (options, component) => {
    registrations.set(`${options.name}:${options.id ?? options.key ?? ''}`, { ...options, component })
  }
  let entry
  const opened = []
  const started = []
  const notices = []
  const nativeOptions = []
  const created = []
  let refreshes = 0
  const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: value => { entry = value } }, ...(harness.confirm === undefined ? {} : { confirm: harness.confirm }) },
    fetch, AbortSignal, AbortController, setTimeout: harness.setTimeout ?? setTimeout, clearTimeout, console, CSS: { escape: value => value },
    document: { querySelector: () => null, createElement: () => ({ dataset: {} }), head: { append() {} } },
  })
  const plugin = entry.factory(name => {
    if (!(name in runtime)) throw new Error(`Unexpected module ${name}`)
    return name === 'react' ? harness.react ?? { ...React, useState: initial => [
      initial?.sessionId ? { sessionId: harness.settingsSessionId ?? initial.sessionId, value: harness.settings ?? null } : initial,
      () => {},
    ] } : runtime[name]
  })
  const effects = []
  const modelDirectories = {
    catalog: { load: async () => ({ default: harness.defaultModel ?? { model: 'chosen-model', provider: 'p' } }) },
    directoryFor: id => harness.directories?.[id],
  }
  const originalDirectoryFor = modelDirectories.directoryFor
  const uiWorkspace = {
    openSession: id => opened.push(id),
    startSession: (workspaceId, options) => { started.push(workspaceId); nativeOptions.push(options) },
    notify: notice => notices.push(notice),
    restoreBlank: async (_workspaceId, id) => { started.push(id); return id },
  }
  const originalRestoreBlank = uiWorkspace.restoreBlank
  const originalStartSession = uiWorkspace.startSession
  plugin.apply({
    effect: setup => effects.push(setup()),
    modelDirectories,
    workspaces: { list: { getSnapshot: () => ({ items: harness.workspaces ?? [] }) } },
    slots: { inject: (_name, factory) => factory(), register },
    sessions: { async refresh() { refreshes++; await harness.refresh?.() },
      async create(options) {
        created.push(options)
        if (harness.createError) throw harness.createError
        return harness.createId ?? 'session-dsh-new'
      },
      list: { getSnapshot: () => ({ byId: harness.sessions ?? {} }) },
      scope: sessionId => ({ effect: setup => effects.push(setup()), get: name => {
        assert.equal(name, 'conversation')
        return { cancel: () => harness.cancel(sessionId) }
      } }),
    },
    uiWorkspace,
  })
  const hooks = {
    useWorkspaces: selector => selector({ items: harness.workspaces ?? [] }),
    useSessions: selector => selector({ byId: harness.sessions ?? {} }),
    useInput: selector => selector(harness.input ?? { phase: 'plain' }),
  }
  const name = registrations.get('sidebar.brand.name:pshermes-hermes-harness')
  return { registrations, register, opened, started, notices, nativeOptions, created, modelDirectories, originalDirectoryFor, uiWorkspace, originalRestoreBlank, originalStartSession,
    dispose: () => { for (const effect of effects.reverse()) effect() }, refreshes: () => refreshes,
    start: name.inject().onStart,
    renderName: () => name.component({ ...hooks, ...name.inject() }),
    renderMark: () => registrations.get('sidebar.brand.mark:pshermes-hermes-brand').component({ size: 16 }),
    renderSettings: (sessionId = 'a') => {
      const settings = registrations.get('conversation.input.left:pshermes-settings')
      return settings.component({ ...hooks, ...settings.inject?.(), sessionId })
    },
    renderPreset: (sessionId = 'a') => registrations.get('conversation.session.header.actions:pshermes-owner').component({ ...hooks, sessionId }),
  }
}

test('brand mark and name replace the shell fallbacks through the public brand seats', async () => {
  const h = await load()
  assert.deepEqual([...h.registrations.keys()], [
    'conversation.composer:pshermes-approval', 'tool.call.toolview:skill_view',
    'sidebar.brand.mark:pshermes-hermes-brand', 'sidebar.brand.name:pshermes-hermes-harness',
    'conversation.session.header.actions:pshermes-owner', 'conversation.input.left:pshermes-settings',
    'sidebar.footer.action:pshermes-hermes-harness-rail',
    'main:pshermes-dashboard', 'sidebar.panellist:pshermes-dashboard',
  ])
  assert.equal(h.renderMark().props.src, '/api/pshermes/hermes/brand.svg')
  assert.deepEqual(h.renderMark().props.width, 16)
})

test('only a live Hermes approval card answers its own request', async () => {
  const { registrations } = await load()
  const slot = registrations.get('conversation.composer:pshermes-approval')
  const answers = []
  let closed = false
  const item = { id: 'pshermes-approval:abc', question: 'Run?', detail: '\x60\x60\x60\nprintf foo\nprintf bar\n\x60\x60\x60',
    intent: { kind: 'approval', approve: 'once', reject: 'deny', always: 'always' } }
  const pendingInteraction = { kind: 'question', key: 'key', questions: [item],
    snapshot: () => ({ channel: 'local', closed }), answer: a => answers.push(a.answers[0].selected[0]) }
  const props = { sessionId: 'session-pshermes-hermes-a', pendingInteraction }
  const matched = slot.select(props)
  const card = slot.component({ matched, renderFactorySlot: (name, input) => {
    assert.equal(name, 'conversation.approval.card')
    return input
  } })
  assert.equal(card.description, 'printf foo\nprintf bar')
  await card.onAllow(); await card.onReject(); await card.onAlways()
  closed = true
  await card.onAllow()
  assert.deepEqual(answers, ['once', 'deny', 'always'])
  assert.equal(slot.select({ ...props, sessionId: 'session-pshermes-pi-a' }), null)
  assert.equal(slot.select({ ...props, pendingInteraction: { ...pendingInteraction, questions: [{ ...item, id: 'cua-app-access' }] } }), null)
})

test('only a settled and projected Hermes skill read hides its tool row', async () => {
  const { registrations } = await load()
  const render = registrations.get('tool.call.toolview:skill_view').component
  const props = { callId: 'hermes:1:tool', phase: 'result', block: { meta: { pshermesSkillRead: true } } }
  assert.equal(render(props), null)
  for (const value of [{ ...props, phase: 'start' }, { ...props, block: {} }, { ...props, callId: 'pi:1:tool' }]) {
    assert.equal(render(value).type, 'details')
  }
})

test('one slot name keeps every registration, keyed by its id', async () => {
  const h = await load()
  h.register({ name: 'sidebar.footer.action', id: 'pshermes-dashboard' }, () => null)
  const footer = [...h.registrations.entries()].filter(([key]) => key.startsWith('sidebar.footer.action'))
  assert.deepEqual(footer.map(([key]) => key), ['sidebar.footer.action:pshermes-hermes-harness-rail', 'sidebar.footer.action:pshermes-dashboard'])
  assert.equal(footer[1][1].id, 'pshermes-dashboard')
  assert.notEqual(footer[0][1].component, footer[1][1].component)
})

test('the collapsed rail offers the same switcher, because the brand row unmounts', async () => {
  const h = await load()
  const rail = h.registrations.get('sidebar.footer.action:pshermes-hermes-harness-rail').component
  assert.equal(rail({ wide: true }), null)
  const collapsed = rail({ wide: false })
  assert.deepEqual(collapsed.props.rail, true)
  assert.deepEqual(collapsed.type, h.registrations.get('sidebar.brand.name:pshermes-hermes-harness').component)
})

test('the label shows the open conversation owner, never a claim about rebinding', async () => {
  const hermes = await load({ sessions: {
    a: { id: 'a', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'pshermes-hermes-owned' } },
  } })
  const hermesTrigger = hermes.renderName().props.anchor
  assert.match(hermesTrigger.props['aria-label'], /現在のモード: hermes/)
  const wordmark = hermesTrigger.props.children[0]
  assert.equal(wordmark.type, 'img')
  assert.equal(wordmark.props.src, '/api/pshermes/hermes/wordmark.svg')
  assert.equal(wordmark.props.height, 20)
  assert.equal(wordmark.props.alt, '')
  const native = await load({ sessions: {
    a: { id: 'a', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'standard' } },
  } })
  const nativeTrigger = native.renderName().props.anchor
  assert.match(nativeTrigger.props['aria-label'], /現在のモード: dsh/)
  assert.equal(nativeTrigger.props.children[0].type, 'BrandWordmark')
  assert.equal(nativeTrigger.props.children[0].props.includeMark, false)
  const blank = await load()
  assert.equal(blank.renderName().props.anchor.props.children[0].type, 'BrandWordmark')
  assert.match(blank.renderName().props.anchor.props['aria-label'], /現在のモード: dsh。新しい会話を開始/)
})

test('read-only Hermes settings and friendly preset label never alter native dsh controls', async () => {
  const sessions = { a: { projectionValues: { agentPreset: 'pshermes-hermes-owned' } } }
  const h = await load({ sessions, settings: { status: 'ready', model: 'native-model', yolo: true, approvalMode: 'off', observedAt: 0 } })
  const settings = h.renderSettings()
  assert.equal(settings.props.children[1].props.children, 'モデル: native-model')
  assert.match(settings.props.children[2].props.children, /YOLO（承認省略）/)
  assert.match(settings.props.children[0].props.children, /\[data-conversation-session="a"\]/)
  // The model seat stays usable: the picker serves this harness's catalogue.
  assert.doesNotMatch(settings.props.children[0].props.children, /conversation.input.model/)
  assert.match(settings.props.children[0].props.children, /conversation.input.permission/)
  assert.equal(h.renderPreset().props.children.at(-1), 'Hermes')
  const native = await load({ sessions: { a: { projectionValues: { agentPreset: 'standard' } } } })
  assert.equal(native.renderSettings(), null)
  assert.equal(native.renderPreset(), null)
  const unknown = await load({ sessions, settings: { status: 'ready', model: 'native-model', yolo: null, approvalMode: 'manual', observedAt: 0 } })
  assert.match(unknown.renderSettings().props.children[2].props.children, /承認: 未確認/)
})

test('a running owned command offers Stop through its exact native conversation scope', async () => {
  for (const harness of ['pi', 'hermes']) {
    const calls = []
    const h = await load({ sessions: { a: { running: true, projectionValues: { agentPreset: `pshermes-${harness}-owned` } } },
      input: { phase: 'submitting', claim: { name: 'waiting', token: '/waiting' }, draft: '/waiting ' },
      cancel: async id => { calls.push(id) } })
    const button = h.renderSettings().props.children.find(child => child?.props?.['data-pshermes-command-stop'])
    assert.ok(button, 'a locked nonempty command draft must still offer Stop')
    assert.equal(button.props.type, 'button')
    assert.equal(button.props['aria-label'], 'Stop command')
    await button.props.onClick()
    assert.deepEqual(calls, ['a'], 'use native cancellation for this conversation, never discard or resend')
  }
})

test('command Stop leaves idle, ordinary model-turn and native dsh controls alone', async () => {
  for (const [preset, running, input] of [
    ['pshermes-pi-owned', false, { phase: 'submitting', claim: {} }],
    ['pshermes-pi-owned', true, { phase: 'plain' }],
    ['pshermes-pi-owned', true, { phase: 'claimed', claim: {} }],
    ['pshermes-pi-owned', true, { phase: 'submitting' }],
    ['standard', true, { phase: 'submitting', claim: {} }],
  ]) {
    const h = await load({ sessions: { a: { running, projectionValues: { agentPreset: preset } } }, input })
    const pane = h.renderSettings()
    assert.equal(pane?.props.children.some(child => child?.props?.['data-pshermes-command-stop']) ?? false, false)
  }
})

test('a recovered partial answer is labelled unknown, escaped and scoped to its Hermes view', async () => {
  const sessions = { a: { projectionValues: { agentPreset: 'pshermes-hermes-owned' } } }
  const settings = { status: 'unavailable', recoveryRequired: true, checkpoint: { turn: 2, text: '<script>partial</script>\nretained' } }
  const h = await load({ sessions, settings })
  const children = h.renderSettings().props.children
  const recovery = children.find(child => child?.props?.['data-pshermes-recovery'])
  assert.ok(recovery, 'the unknown-outcome warning is rendered')
  assert.equal(recovery.props.role, 'status')
  assert.equal(recovery.props['data-pshermes-recovery'], 'a')
  assert.match(recovery.props.children[0].props.children, /結果未確定.*自動再送/)
  const text = recovery.props.children[1]
  assert.equal(text.props.children, '<script>partial</script>\nretained')
  assert.equal(text.props.dangerouslySetInnerHTML, undefined)
  const other = await load({ sessions, settings, settingsSessionId: 'other' })
  assert.equal(other.renderSettings().props.children.some(child => child?.props?.['data-pshermes-recovery']), false)
})

test('an unknown-outcome view offers one explicit discard and then shows it as abandoned', async () => {
  const sessions = { a: { projectionValues: { agentPreset: 'pshermes-hermes-owned' } } }
  const checkpoint = { turn: 2, text: 'partial answer' }
  const calls = []
  const h = await load({ sessions, settings: { status: 'unavailable', recoveryRequired: true, checkpoint } },
    async (url, options) => {
      calls.push([url, options?.body && JSON.parse(options.body)])
      return Response.json({ discarded: true })
    })
  const recovery = h.renderSettings().props.children.find(child => child?.props?.['data-pshermes-recovery'])
  const button = recovery.props.children.find(child => child?.props?.['data-pshermes-discard'])
  assert.equal(button.props['data-pshermes-discard'], 'a')
  assert.match(button.props.children, /破棄.*再送しません/)
  await button.props.onClick()
  assert.deepEqual(calls, [['/api/pshermes/hermes/discard', { sessionId: 'a' }]])
  const refused = await load({ sessions, settings: { status: 'unavailable', recoveryRequired: true, checkpoint } },
    async () => Response.json({ error: 'No unknown-outcome Hermes turn was discarded' }, { status: 409 }))
  const refusedButton = refused.renderSettings().props.children
    .find(child => child?.props?.['data-pshermes-recovery']).props.children
    .find(child => child?.props?.['data-pshermes-discard'])
  await refusedButton.props.onClick()
  const discarded = await load({ sessions, settings: { status: 'ready', model: 'native-model', observedAt: 0,
    discarded: { at: 1, reason: 'abandoned by user', checkpoint } } })
  const banner = discarded.renderSettings().props.children.find(child => child?.props?.['data-pshermes-discarded'])
  assert.match(banner.props.children[0].props.children, /破棄済み.*自動再送はしていません/)
  assert.equal(banner.props.children[1].props.children, 'partial answer')
  const pi = await load({ sessions: { p: { id: 'session-pshermes-pi-x', projectionValues: { agentPreset: 'pshermes-pi-owned' } } },
    settings: { status: 'unavailable', recoveryRequired: true, checkpoint } },
  async (url, options) => { calls.push([url, options?.body && JSON.parse(options.body)]); return Response.json({ discarded: true }) })
  const piButton = pi.renderSettings('p').props.children
    .find(child => child?.props?.['data-pshermes-recovery']).props.children
    .find(child => child?.props?.['data-pshermes-discard'])
  assert.equal(piButton.props['data-pshermes-discard'], 'p')
  await piButton.props.onClick()
  assert.deepEqual(calls.at(-1), ['/api/pshermes/pi/discard', { sessionId: 'p' }])
  const pending = await load({ sessions, settings: { status: 'unavailable', recoveryRequired: true,
    checkpoint: { turn: 3, text: 'new uncertain prefix' },
    discarded: { at: 1, reason: 'abandoned by user', checkpoint } } })
  const children = pending.renderSettings().props.children
  assert.equal(children.find(child => child?.props?.['data-pshermes-discarded']).props.children[1].props.children, 'partial answer')
  assert.equal(children.find(child => child?.props?.['data-pshermes-recovery']).props.children[1].props.children, 'new uncertain prefix')
})

for (const status of ['unavailable', 'ready']) test(`Pi central request uncertainty explains ${status} admission without offering native discard`, async () => {
  const h = await load({ sessions: { a: { projectionValues: { agentPreset: 'pshermes-pi-owned' } } },
    settings: { status, authenticationError: 'auth/request-uncertain' } })
  const pane = h.renderSettings()
  const banner = pane.props.children.find(child => child?.props?.role === 'status')
  assert.match(banner.props.children, /中央認証.*未確定.*再送/)
  assert.doesNotMatch(banner.props.children, /設定・バージョン|Pi RPC/)
  assert.equal(pane.props.children.some(child => child?.props?.['data-pshermes-recovery']), false)
})

test('switching views does not display another session settings while fetching', async () => {
  const h = await load({ sessions: { a: { projectionValues: { agentPreset: 'pshermes-hermes-owned' } } },
    settingsSessionId: 'other', settings: { status: 'ready', model: 'foreign-model', yolo: true } })
  assert.equal(h.renderSettings().props.children[1].props.children, 'モデル: 確認中…')
})

test('the harness menu offers exactly the three harnesses, with no model-driven mode', async () => {
  const h = await load({ sessions: {
    a: { id: 'session-pshermes-model-a', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'pshermes-hermes-owned' } },
  } })
  const menu = h.renderName().props
  assert.deepEqual(Array.from(menu.items.filter(item => item.type !== 'label'), item => item.id), ['hermes', 'dsh', 'pi'])
  assert.match(menu.anchor.props['aria-label'], /現在のモード: hermes/)
  assert.equal(menu.anchor.props.children[0].props.src, '/api/pshermes/hermes/wordmark.svg')
})

test('a plain new conversation is dsh’s own and never adopts an owned blank', async () => {
  let requests = 0
  const h = await load({ createId: 'session-dsh-new' }, async () => { requests++; return Response.json({}) })
  await h.uiWorkspace.startSession('workspace-a')
  assert.deepEqual(Array.from(h.created, entry => entry.workspaceId), ['workspace-a'])
  assert.deepEqual(h.opened, ['session-dsh-new'])
  assert.deepEqual(h.started, [])
  assert.equal(requests, 0)
  await assert.rejects(h.start('unknown'), /会話モード/)
})

test('model-routed views keep the standard model seat; only manual Hermes hides ineffective dsh controls', async () => {
  const nativeId = 'session-pshermes-model-native'
  const hermesId = 'session-pshermes-model-hermes'
  const h = await load({ sessions: {
    [nativeId]: { projectionValues: { agentPreset: 'standard' } },
    [hermesId]: { projectionValues: { agentPreset: 'pshermes-hermes-owned' } },
  } })
  assert.equal(h.renderSettings(nativeId), null)
  const pane = h.renderSettings(hermesId)
  assert.doesNotMatch(pane.props.children[0].props.children, /conversation.input.model/)
  assert.match(pane.props.children[0].props.children, /conversation.input.permission/)
})

test('Pi opens its owned endpoint, shows its own label and retains the standard model seat', async () => {
  const id = 'session-pshermes-pi-one'
  const calls = []
  const h = await load({ sessions: { [id]: { id, retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'pshermes-pi-owned' } } },
    settings: { status: 'ready', model: 'glm', observedAt: 0 } }, async (url, options) => {
    calls.push([url, options?.body && JSON.parse(options.body)])
    return Response.json({ sessionId: id }, { status: 201 })
  })
  await h.start('pi', 'work')
  assert.equal(calls[0][0], '/api/pshermes/pi/sessions')
  assert.deepEqual(calls[0][1], { workspaceId: 'work' })
  assert.deepEqual(h.opened, [id])
  assert.match(h.renderName().props.anchor.props['aria-label'], /モード: pi/)
  assert.equal(h.renderPreset(id).props.children.at(-1), 'Pi')
  const settings = h.renderSettings(id)
  assert.doesNotMatch(settings.props.children[0].props.children, /conversation.input.model/)
  assert.match(settings.props.children[2].props.children, /Pi RPC/)
  const routedId = 'session-pshermes-model-pi-two'
  await h.uiWorkspace.restoreBlank('work', routedId)
  assert.match(calls.at(-1)[0], /^\/api\/pshermes\/pi\/settings\?/)
  h.dispose()
  const routed = await load({ sessions: { [routedId]: { id: routedId, retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'pshermes-pi-owned' } } } })
  assert.match(routed.renderName().props.anchor.props['aria-label'], /モード: pi/)
  assert.equal(routed.renderPreset(routedId).props.children.at(-1), 'Pi')
  routed.dispose()
})

test('restoring an owned blank never invokes the native unknown-preset fallback', async () => {
  const id = 'session-pshermes-model-hermes'
  const h = await load({}, async () => Response.json({ status: 'not-started', selectedModel: 'solar' }))
  assert.equal(await h.uiWorkspace.restoreBlank('work', id), id)
  assert.deepEqual(h.started, [])
  h.dispose()
  assert.equal(h.uiWorkspace.restoreBlank, h.originalRestoreBlank)
  const dsh = await load({}, async () => Response.json({}, { status: 404 }))
  assert.equal(await dsh.uiWorkspace.restoreBlank('work', 'session-pshermes-model-dsh'), 'session-pshermes-model-dsh')
  assert.deepEqual(dsh.started, ['session-pshermes-model-dsh'])
  const failed = await load({}, async () => Response.json({}, { status: 503 }))
  await assert.rejects(failed.uiWorkspace.restoreBlank('work', id), /dsh には切り替えません/)
  assert.deepEqual(failed.started, [])
})

test('starting Hermes uses the owner endpoint and opens the fresh view', async () => {
  const requests = []
  const h = await load({}, async (url, options) => {
    requests.push({ url, options })
    return Response.json({ sessionId: 'session-hermes-new' }, { status: 201 })
  })
  await h.start('hermes', 'workspace-a')
  assert.equal(requests[0].url, '/api/pshermes/hermes/sessions')
  assert.deepEqual(JSON.parse(requests[0].options.body), { workspaceId: 'workspace-a' })
  assert.equal(h.refreshes(), 1)
  assert.deepEqual(h.opened, ['session-hermes-new'])
})

test('a plain new conversation uses the current workspace; explicit native actions and teardown remain intact', async () => {
  const requests = []
  const h = await load({ sessions: { current: { id: 'current', retainedBy: { mainView: 1 } } },
    workspaces: [{ workspaceId: 'work', sessionIds: ['current'] }],
  }, async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) })
    return Response.json({ sessionId: 'session-pshermes-model-new' }, { status: 201 })
  })
  await h.uiWorkspace.startSession()
  assert.deepEqual(requests, [], 'a new conversation never routes through pshermes')
  assert.deepEqual(Array.from(h.created, entry => entry.workspaceId), ['work'])
  assert.deepEqual(h.opened, ['session-dsh-new'])
  assert.deepEqual(h.started, [])
  h.uiWorkspace.startSession('explicit', { agentPreset: 'cordis', prompt: 'keep this draft' })
  assert.deepEqual(h.started, ['explicit'])
  assert.deepEqual(h.nativeOptions.at(-1), { agentPreset: 'cordis', prompt: 'keep this draft' })
  await h.uiWorkspace.startSession('clear-native', { clearPreviousDraft: true })
  assert.deepEqual(h.started, ['explicit', 'clear-native'])
  assert.deepEqual(h.nativeOptions.at(-1), { clearPreviousDraft: true })
  assert.equal(requests.length, 0, 'every new conversation is native')
  h.dispose()
  assert.equal(h.uiWorkspace.startSession, h.originalStartSession)
})

for (const mode of ['hermes']) {
  test(`${mode} opens the exact pushed session without a redundant full-list refresh`, async () => {
    const id = `session-pshermes-${mode === 'hermes' ? 'hermes' : 'model'}-new`
    const sessions = {}
    let requests = 0
    const h = await load({ sessions, refresh: () => { throw new Error('Unnecessary list refresh') } }, async () => {
      requests++
      sessions[id] = { id, projectionValues: { agentPreset: 'pshermes-hermes-owned' } }
      return Response.json({ sessionId: id }, { status: 201 })
    })
    await h.start(mode, 'work')
    assert.equal(requests, 1)
    assert.equal(h.refreshes(), 0)
    assert.deepEqual(h.opened, [id])
    assert.deepEqual(h.started, [])
  })

  test(`${mode} still waits for catalog discovery when its pushed row has not arrived`, async () => {
    const id = 'session-pshermes-model-new'
    const sessions = { unrelated: { id: 'unrelated' } }
    let completeRefresh
    let beganRefresh
    const refreshing = new Promise(resolve => { beganRefresh = resolve })
    const h = await load({ sessions, refresh: () => {
      beganRefresh()
      return new Promise(resolve => { completeRefresh = () => { sessions[id] = { id }; resolve() } })
    } }, async () => Response.json({ sessionId: id }, { status: 201 }))
    const pending = h.start(mode, 'work')
    await refreshing
    assert.deepEqual(h.opened, [], 'never open an unknown session before discovery')
    assert.equal(h.refreshes(), 1)
    completeRefresh()
    await pending
    assert.deepEqual(h.opened, [id])
  })

  test(`${mode} discovery failure preserves the current view without retry or native fallback`, async () => {
    let requests = 0
    const h = await load({ refresh: async () => { throw new Error('Discovery failed') } }, async () => {
      requests++
      return Response.json({ sessionId: 'not-yet-listed' }, { status: 201 })
    })
    await assert.rejects(h.start(mode, 'work'), /Discovery failed/)
    assert.equal(requests, 1)
    assert.equal(h.refreshes(), 1)
    assert.deepEqual(h.opened, [])
    assert.deepEqual(h.started, [])
  })
}

test('starting DeepSeek Harness creates a fresh session instead of adopting an owned blank', async () => {
  let requests = 0
  const h = await load({}, async () => { requests++; return Response.json({}) })
  await h.start('dsh', 'workspace-a')
  assert.equal(requests, 0)
  assert.deepEqual(Array.from(h.created, entry => entry.workspaceId), ['workspace-a'])
  assert.deepEqual(h.opened, ['session-dsh-new'])
  assert.deepEqual(h.started, [])
})

test('a refused creation surfaces its error without opening or retrying', async () => {
  let requests = 0
  const h = await load({}, async () => { requests++; return Response.json({ error: 'Unavailable' }, { status: 503 }) })
  await assert.rejects(h.start('hermes'), /Unavailable/)
  assert.equal(requests, 1)
  assert.equal(h.refreshes(), 0)
  assert.deepEqual(h.opened, [])
})


test('native picker opens share one Host refresh without changing selection or wrapping the shared catalog', async () => {
  const calls = [], selected = { provider: 'pshermes', model: 'work/a' }
  const delayed = Promise.withResolvers()
  const catalog = { async load() { return selected } }
  const original = async function () { return this.catalog.load() }
  const directory = { load: original, catalog, select() { assert.fail('opening must not select') } }
  const h = await load({ directories: { native: directory } }, async (url, options) => {
    calls.push(url)
    assert.equal(options.cache, 'no-store')
    return delayed.promise
  })
  const view = h.modelDirectories.directoryFor('native')
  assert.equal(view, directory)
  const first = view.load(), second = h.modelDirectories.directoryFor('native').load()
  assert.deepEqual(calls, ['/api/pshermes/provider/models'])
  assert.equal(await catalog.load(), selected, 'a notification reload does not recursively refresh the Host')
  delayed.resolve(new Response(null, { status: 204 }))
  assert.deepEqual(await Promise.all([first, second]), [selected, selected])
  await view.load()
  assert.equal(calls.length, 2, 'a later open refreshes again')
  h.dispose()
  assert.equal(directory.load, original)
})

for (const direct of [true, false]) test(`owned picker routes model and effort through the harness (${direct ? 'callback' : 'sessions'} API)`, async () => {
  const id = 'session-pshermes-hermes-owned'
  const calls = []
  const nativeSelect = () => assert.fail('owned picker called dsh session/selectModel')
  const sessions = { selectModel: nativeSelect }
  const directory = {
    ...(direct ? { selectModel: nativeSelect, select(selection) { return this.selectModel(selection) } }
      : { sessions, select(selection) { return this.sessions.selectModel({ sessionId: id, ...selection }) } }),
    catalog: { load: async () => {}, reasoningFor: () => undefined,
      store: { getSnapshot: () => ({ status: 'ready', value: { default: { model: 'native', provider: 'p' }, groups: [] } }) } },
    projected: { getSnapshot: () => ({ next: null }) },
    store: { update() {} }, async load() { await this.catalog.load() },
  }
  const h = await load({ sessions: { [id]: { id, projectionValues: { agentPreset: 'pshermes-hermes-owned' } } },
    directories: { [id]: directory }, workspaces: [{ workspaceId: 'work', sessionIds: [id] }] },
  async (url, options) => {
    calls.push({ url, body: options?.body && JSON.parse(options.body) })
    if (url.split('?')[0] === '/api/pshermes/hermes/models') return Response.json({ models: [
      { model: 'solar', harness: 'hermes', provider: 'nous', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
      { model: 'plan@registration/gpt-6.1-sol', name: 'openai/gpt-6.1-sol', provider: 'custom:pshermes' },
    ] })
    if (url.includes('/settings?')) return Response.json({ status: 'ready', model: 'solar', reasoningEffort: 'high' })
    if (url === '/api/pshermes/hermes/reasoning') return Response.json({ reasoningEffort: 'high' })
    return Response.json({ sessionId: 'session-pshermes-hermes-new' }, { status: 201 })
  })
  h.modelDirectories.directoryFor(id)
  await directory.catalog.load()
  // The picker shows the harness catalogue, not dsh's global one.
  assert.deepEqual(Array.from(directory.catalog.store.getSnapshot().value.groups, group => group.id), ['nous', 'custom:pshermes'])
  const choice = directory.catalog.store.getSnapshot().value.groups[1].models[0]
  assert.equal(choice.name, 'openai/gpt-6.1-sol')
  assert.equal(choice.id, 'plan@registration/gpt-6.1-sol')
  assert.equal(directory.projected.getSnapshot().next.model, 'solar')
  // An effort change on the current model stays in the conversation.
  assert.equal((await directory.select({ model: 'solar', provider: 'nous', reasoningEffort: 'high' })).ok, true)
  assert(calls.some(call => call.url === '/api/pshermes/hermes/reasoning'))
  assert.ok((await directory.select({ model: choice.id, provider: 'custom:pshermes' })).ok)
  assert.equal(calls.find(call => call.url === '/api/pshermes/hermes/model').body.model, choice.id)
  assert.ok(calls.every(call => call.url !== '/api/pshermes/provider/models'))
  assert.deepEqual(h.opened, [])
  h.dispose()
  assert.equal(direct ? directory.selectModel : directory.sessions, direct ? nativeSelect : sessions)
})

for (const [answer, ok, pattern] of [[{ selected: { model: 'luna', provider: 'nous' } }, true, null],
  [{ error: 'This model is expensive' }, false, /expensive/]]) {
  test(`composer model selection ${ok ? 'changes' : 'keeps'} the owned view without starting anything: ${pattern ?? 'accepted'}`, async () => {
    const id = 'session-pshermes-hermes-owned'
    const calls = []
    const directory = {
      catalog: { load: async () => {}, reasoningFor: () => undefined,
        store: { getSnapshot: () => ({ status: 'ready', value: { default: { model: 'native', provider: 'p' }, groups: [] } }) } },
      projected: { getSnapshot: () => ({ next: null }) }, sessions: {},
      store: { update() {} }, async load() { await this.catalog.load() },
    }
    const h = await load({ sessions: { [id]: { id, projectionValues: { agentPreset: 'pshermes-hermes-owned' } } },
      directories: { [id]: directory }, workspaces: [{ workspaceId: 'work', sessionIds: [id] }] },
    async (url, options) => {
      calls.push({ url, body: options?.body && JSON.parse(options.body) })
      if (url.split('?')[0] === '/api/pshermes/hermes/models') return Response.json({ models: [
        { model: 'solar', harness: 'hermes', provider: 'nous', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
        { model: 'luna', harness: 'hermes', provider: 'nous', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
      ] })
      if (url.includes('/settings?')) return Response.json({ status: 'ready', model: 'solar', reasoningEffort: 'high' })
      if (url === '/api/pshermes/hermes/model') return Response.json(answer, ok ? undefined : { status: 409 })
      throw new Error(`Unexpected request ${url}`)
    })
    h.modelDirectories.directoryFor(id)
    await directory.catalog.load()
    const result = await directory.sessions.selectModel({ sessionId: id, model: 'luna', provider: 'nous' })
    assert.equal(result.ok, ok)
    if (pattern) assert.match(result.error.message, pattern)
    assert.deepEqual(calls.find(entry => entry.url === '/api/pshermes/hermes/model').body,
      { sessionId: id, model: 'luna', provider: 'nous' })
    assert.deepEqual(h.opened, [], 'no new conversation is opened')
    assert.deepEqual(h.started, [], 'no harness session is started')
    h.dispose()
  })
}

// Issue #96: the 503 already carries `reason`. Without it the owner sees "could not confirm" and
// has nothing to act on, so the diagnosis must reach the same message the picker shows.
test('composer model selection surfaces the server reason behind a 503', async () => {
  const id = 'session-pshermes-hermes-owned'
  const directory = {
    catalog: { load: async () => {}, reasoningFor: () => undefined,
      store: { getSnapshot: () => ({ status: 'ready', value: { default: { model: 'native', provider: 'p' }, groups: [] } }) } },
    projected: { getSnapshot: () => ({ next: null }) }, sessions: {},
    store: { update() {} }, async load() { await this.catalog.load() },
  }
  const h = await load({ sessions: { [id]: { id, projectionValues: { agentPreset: 'pshermes-hermes-owned' } } },
    directories: { [id]: directory }, workspaces: [{ workspaceId: 'work', sessionIds: [id] }] },
  async url => {
    if (url.split('?')[0] === '/api/pshermes/hermes/models') return Response.json({ models: [
      { model: 'solar', harness: 'hermes', provider: 'nous', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
      { model: 'luna', harness: 'hermes', provider: 'nous', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
    ] })
    if (url.includes('/settings?')) return Response.json({ status: 'ready', model: 'solar', reasoningEffort: 'high' })
    if (url === '/api/pshermes/hermes/model') return Response.json({
      error: 'Could not confirm the hermes model; the view keeps its native model',
      reason: 'Hermes model change was not confirmed' }, { status: 503 })
    throw new Error(`Unexpected request ${url}`)
  })
  h.modelDirectories.directoryFor(id)
  await directory.catalog.load()
  const result = await directory.sessions.selectModel({ sessionId: id, model: 'luna', provider: 'nous' })
  assert.equal(result.ok, false)
  // Both halves reach the owner: the fixed copy, and the reason this one failed.
  assert.match(result.error.message, /Could not confirm the hermes model/)
  assert.match(result.error.message, /Hermes model change was not confirmed/)
  h.dispose()
})

// Hermes refuses an expensive model until the owner says so, and the client is the only place that
// can ask: without this the picker offered a model that could never be selected.
for (const [approve, expected, ok] of [[true, 2, true], [false, 1, false]]) test(`composer model selection ${approve ? 'resubmits an expensive model once approved' : 'stops at the owners refusal'}`, async () => {
  const id = 'session-pshermes-hermes-owned'
  const calls = []
  const asked = []
  const directory = {
    catalog: { load: async () => {}, reasoningFor: () => undefined,
      store: { getSnapshot: () => ({ status: 'ready', value: { default: { model: 'native', provider: 'p' }, groups: [] } }) } },
    projected: { getSnapshot: () => ({ next: null }) }, sessions: {},
    store: { update() {} }, async load() { await this.catalog.load() },
  }
  const h = await load({ sessions: { [id]: { id, projectionValues: { agentPreset: 'pshermes-hermes-owned' } } },
    directories: { [id]: directory }, workspaces: [{ workspaceId: 'work', sessionIds: [id] }],
    confirm: message => { asked.push(message); return approve } },
  async (url, options) => {
    calls.push({ url, body: options?.body && JSON.parse(options.body) })
    if (url.split('?')[0] === '/api/pshermes/hermes/models') return Response.json({ models: [
      { model: 'solar', harness: 'hermes', provider: 'nous', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
      { model: 'luna', harness: 'hermes', provider: 'nous', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
    ] })
    if (url.includes('/settings?')) return Response.json({ status: 'ready', model: 'solar', reasoningEffort: 'high' })
    if (url === '/api/pshermes/hermes/model') {
      const body = JSON.parse(options.body)
      if (body.confirmExpensive !== true) {
        return Response.json({ error: 'This model is expensive', confirmRequired: true }, { status: 409 })
      }
      return Response.json({ selected: { model: 'luna', provider: 'nous' } })
    }
    throw new Error(`Unexpected request ${url}`)
  })
  h.modelDirectories.directoryFor(id)
  await directory.catalog.load()
  const result = await directory.sessions.selectModel({ sessionId: id, model: 'luna', provider: 'nous' })
  assert.equal(result.ok, ok)
  const posted = calls.filter(entry => entry.url === '/api/pshermes/hermes/model')
  assert.equal(posted.length, expected)
  assert.equal(asked.length, 1, 'the owner is asked exactly once')
  assert.match(asked[0], /expensive/)
  assert.equal(posted.at(-1).body.confirmExpensive, approve ? true : undefined)
  h.dispose()
})

const overview = () => ({ registryValid: true, incomplete: [{ providerId: 'new', secretEnv: 'NEW_KEY' }],
  auth: { state: 'signed-out', active: null, registrations: [] }, ready: { state: 'stale' },
  usesChatgpt: false })
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)]
const textOf = tree => {
  if (!tree || typeof tree === 'boolean') return ''
  if (typeof tree === 'object') return [tree.props?.children].flat(Infinity).map(textOf).join(' ')
  return String(tree)
}
async function dashboardHarness(t, respond = async () => Response.json(overview())) {
  const states = [], refs = [], effects = [], cleanups = [], calls = [], timers = []
  let cursor = 0, mounted = false
  const react = {
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }] },
    useRef(initial) { const i = cursor++; refs[i] ??= { current: initial }; return refs[i] },
    useEffect(effect) { cursor++; if (!mounted) effects.push(effect) },
  }
  const h = await load({ react, setTimeout: (fn, delay) => { timers.push({ fn, delay }); return 0 } }, async (url, options) => {
    calls.push({ url, options, body: options?.body && JSON.parse(options.body) })
    return respond(url, options)
  })
  const panel = h.registrations.get('main:pshermes-dashboard')
  assert.ok(panel, 'keyed main dashboard registered')
  const render = () => { cursor = 0; const tree = panel.component({}); mounted = true; return tree }
  render()
  for (const effect of effects) cleanups.push(effect())
  const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)) }
  await flush()
  t.after(() => { for (const cleanup of cleanups) cleanup?.() })
  const click = async label => {
    const button = nodes(render()).find(n => n.type === 'button' && textOf(n) === label)
    assert.ok(button, label); await button.props.onClick(); await flush()
  }
  return { ...h, render, click, calls, timers, flush }
}

test('dashboard banner states why an unpublished or defective configuration cannot run', async t => {
  for (const [ready, copy] of [
    [{ state: 'uninitialized' }, '設定が未初期化です。ダッシュボードで初期化してください'],
    [{ state: 'validation', defect: 'Model configuration: providers: invalid object or unknown field' }, 'Model configuration: providers: invalid object or unknown field'],
  ]) {
    const h = await dashboardHarness(t, async () => Response.json({ ...overview(), ready }))
    const banner = nodes(h.render()).filter(n => n.props?.['data-pshermes-readiness'])
    assert.equal(banner.length, 1, ready.state)
    assert.equal(banner[0].props['data-pshermes-readiness'], ready.state)
    assert.equal(banner[0].props.role, 'alert')
    assert.equal(textOf(banner[0]), copy)
  }
  // A settled or repairable-by-apply state needs no banner; only the two blocked states do.
  for (const state of ['active', 'stale']) {
    const h = await dashboardHarness(t, async () => Response.json({ ...overview(), ready: { state } }))
    assert.deepEqual(nodes(h.render()).filter(n => n.props?.['data-pshermes-readiness']), [], state)
    h.dispose()
  }
})

test('dashboard registers a sized brand icon and keyed main, polls overview without raw source', async t => {
  const h = await dashboardHarness(t)
  const icon = h.registrations.get('sidebar.panellist:pshermes-dashboard')
  assert.equal(icon.label(), 'pshermes')
  assert.equal(icon.component({ size: 22 }).props.src, '/api/pshermes/hermes/brand.svg')
  assert.equal(icon.component({ size: 22 }).props.width, 22)
  const text = textOf(h.render())
  assert.match(text, /レジストリ 有効/)
  assert.match(text, /new: NEW_KEY/)
  // Nothing has been applied in this view yet, so every runtime row is simply unconfirmed.
  for (const harness of ['hermes', 'pi', 'dsh']) assert.match(text, new RegExp(`${harness} 未確認`))
  assert.equal(h.timers[0].delay, 5000)
  await h.timers[0].fn(); await h.flush()
  assert.equal(h.calls.length, 2)
  for (const call of h.calls) { assert.equal(call.url, '/api/pshermes/dashboard/overview'); assert.equal(call.options.cache, 'no-store'); assert.ok(call.options.signal) }
})

test('dashboard login shows browser progress, posts consent once, and conflicts never retry', async t => {
  let finish
  const h = await dashboardHarness(t, async url => url.endsWith('/auth/login') ? new Promise(resolve => { finish = resolve }) : Response.json(overview()))
  const pending = h.click('ChatGPT にログイン')
  assert.match(textOf(h.render()), /ブラウザで認証を完了してください/)
  finish(Response.json({ error: 'Authentication changed in another operation. Reload and try again.' }, { status: 409 }))
  await pending
  const call = h.calls.find(call => call.url.endsWith('/auth/login'))
  assert.deepEqual(call.body, { consent: true }); assert.equal(call.options.method, 'POST')
  assert.match(textOf(h.render()), /認証状態.*再読み込み.*再試行/)
  assert.ok(nodes(h.render()).some(n => n.props?.role === 'alert'))
  await h.timers.at(-1).fn(); await h.flush()
  assert.equal(h.calls.filter(call => call.url.endsWith('/auth/login')).length, 1)
})

test('dashboard apply distinguishes failed, pending Host restart and applied', async t => {
  let hermes = 'applied'
  const h = await dashboardHarness(t, async url => Response.json(url.endsWith('/apply')
    ? { ok: true, perRuntime: { hermes, pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' } }
    : overview()))
  await h.click('適用')
  assert.match(textOf(h.render()), /次回Host再起動時に適用されます/)
  assert.match(textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'hermes')), /^hermes 適用済み/)
  hermes = 'failed'; await h.click('適用')
  assert.match(textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'hermes')), /失敗/)
  assert.match(textOf(h.render()), /失敗.*この画面.*再読み込み/s)
  assert.deepEqual(h.calls.find(c => c.url.endsWith('/apply')).body, {})
  assert.match(textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'dsh')), /適用待ち/)
  hermes = 'applied'; await h.click('適用')
  assert.match(textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'hermes')), /適用済み/)
})

test('dashboard renders live-applied and failed dsh outcomes without restart wording', async t => {
  let dsh = 'applied'
  // A live apply clears dsh's hold; a failed one keeps it; the raw fallback stages a restart marker.
  const h = await dashboardHarness(t, async url => Response.json(url.endsWith('/apply')
    ? { ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh } }
    : overview()))
  const dshLine = () => textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'dsh'))
  await h.click('適用')
  assert.match(dshLine(), /適用済み/)
  assert.doesNotMatch(dshLine(), /次回Host再起動時に適用されます/)
  dsh = 'failed'; await h.click('適用')
  assert.match(dshLine(), /失敗/)
  assert.doesNotMatch(dshLine(), /次回Host再起動時に適用されます/)
  dsh = 'pending-host-restart'; await h.click('適用')
  assert.match(dshLine(), /次回Host再起動時に適用されます/)
})

test('dashboard shows the refusal wording of an apply refused before writing for an apply refused before writing', async t => {
  const refusal = 'The dsh configuration file does not belong to this running profile; publish from the profile that serves this dashboard.'
  const h = await dashboardHarness(t, async url => url.endsWith('/apply')
    ? Response.json({ error: refusal, refused: true }, { status: 409 })
    : Response.json(overview()))
  await h.click('適用')
  assert.match(textOf(h.render()), new RegExp(refusal.replace(/[.]/g, '\.')))
  assert.doesNotMatch(textOf(h.render()), /適用できません/)
  assert.doesNotMatch(textOf(h.render()), /変更の一部が保存された/)
  // Only the apply route's own refusals are rendered verbatim; a bare 409 keeps the busy copy.
  const busy = await dashboardHarness(t, async url => url.endsWith('/apply')
    ? Response.json({ error: 'Managed runtimes must be idle before applying configuration' }, { status: 409 })
    : Response.json(overview()))
  await busy.click('適用')
  assert.match(textOf(busy.render()), /適用できません。実行中の処理が完了してから再試行してください/)
})

test('dashboard discloses a live apply that landed one namespace as a partial save, not a refusal', async t => {
  // The seam wrote llm-pi-ai before failing on agent-default-model; the answer says so via committed.
  const h = await dashboardHarness(t, async url => url.endsWith('/apply')
    ? Response.json({ error: 'settings namespace "agent-default-model" changed since it was read', committed: true }, { status: 500 })
    : Response.json(overview()))
  await h.click('適用')
  assert.match(textOf(h.render()), /変更の一部が保存された可能性があります/)
  assert.match(textOf(h.render()), /保存結果: 変更あり/)
  assert.doesNotMatch(textOf(h.render()), /適用できません/)
})

test('dashboard unreadable mutation responses are unconfirmed, never successful or retried', async t => {
  for (const [button, path, body] of [['ChatGPT にログイン', 'auth/login', '<html>proxy</html>'],
    ['ログアウト', 'auth/logout', '{'], ['適用', 'apply', '<html>proxy</html>']]) {
    const h = await dashboardHarness(t, async url => url.endsWith(`/${path}`)
      ? new Response(body, { status: 200 }) : Response.json(overview()))
    await h.click(button)
    assert.doesNotMatch(textOf(h.render()), /保存しました/)
    assert.match(textOf(h.render()), /サーバーの応答を確認できませんでした。変更が保存されたか不明です。この画面を再読み込みして状態を確認してください/)
    assert.ok(nodes(h.render()).some(n => n.props?.role === 'alert'))
    await h.timers.at(-1).fn(); await h.flush()
    assert.equal(h.calls.filter(c => c.url.endsWith(`/${path}`)).length, 1)
  }
})

test('dashboard failed overview refresh suppresses stale success and distinguishes last read from unconfirmed state', async t => {
  for (const status of [500, 403, 401, 'unreadable']) {
    let failing = false
    const h = await dashboardHarness(t, async (_url, options) => {
      if (options?.method === 'POST') return Response.json({ ok: true })
      return failing ? new Response('<html>unavailable</html>', { status: status === 'unreadable' ? 200 : status }) : Response.json(overview())
    })
    await h.click('適用')
    assert.match(textOf(h.render()), /レジストリ 有効/)
    assert.match(textOf(h.render()), /保存しました/)
    failing = true
    await h.timers.at(-1).fn(); await h.flush()
    assert.doesNotMatch(textOf(h.render()), /保存しました|レジストリ 有効/)
    assert.match(textOf(h.render()), /最新の状態は未確認です/)
    assert.match(textOf(h.render()), /最終更新: \d+秒前/)
    if (status === 401 || status === 403) assert.match(textOf(h.render()), /この画面にアクセスできません/)

    assert.equal(nodes(h.render()).some(n => n.props?.['data-runtime']), false)
    failing = false
    await h.timers.at(-1).fn(); await h.flush(); h.render()
    assert.match(textOf(h.render()), /レジストリ 有効/)
    assert.doesNotMatch(textOf(h.render()), /保存しました|最新の状態は未確認です/)
    failing = true
    await h.click('ChatGPT にログイン')
    assert.doesNotMatch(textOf(h.render()), /保存しました|レジストリ 有効/)
  }
  const neverLoaded = await dashboardHarness(t, async () => new Response('unavailable', { status: 500 }))
  assert.match(textOf(neverLoaded.render()), /まだ状態を取得できていません/)
  assert.match(textOf(neverLoaded.render()), /最新の状態は未確認です/)
  assert.doesNotMatch(textOf(neverLoaded.render()), /最終更新:/)
})

test('dashboard acknowledges a successful mutation even when its follow-up overview fails', async t => {
  let failing = false
  const h = await dashboardHarness(t, async (_url, options) => {
    if (options?.method === 'POST') { failing = true; return Response.json({ state: 'stored' }) }
    return failing ? new Response('unavailable', { status: 500 }) : Response.json(overview())
  })
  await h.click('ChatGPT にログイン')
  assert.match(textOf(h.render()), /保存は完了しました。最新の状態は未確認です。再読み込みして確認してください。/)
  assert.doesNotMatch(textOf(h.render()), /保存しました|レジストリ 有効/)
  assert.equal(h.calls.filter(c => c.options.method === 'POST').length, 1)
})

test('dashboard acknowledges a successful mutation when a newer successful poll supersedes its read', async t => {
  let finishFollowUp, afterMutation = false, reads = 0, failing = false
  const h = await dashboardHarness(t, async (_url, options) => {
    if (options?.method === 'POST') { afterMutation = true; return Response.json({ state: 'stored' }) }
    if (afterMutation && ++reads === 1) return new Promise(resolve => { finishFollowUp = resolve })
    if (failing) return new Response('unavailable', { status: 500 })
    return Response.json({ ...overview(), auth: { state: afterMutation ? 'stored' : 'signed-out', registrations: [] } })
  })
  const mutation = h.click('ChatGPT にログイン')
  await h.flush()
  await h.timers.at(-1).fn(); await h.flush()
  assert.match(textOf(h.render()), /認証 接続済み/)
  finishFollowUp(Response.json(overview()))
  await mutation
  assert.match(textOf(h.render()), /保存は完了しました/)
  assert.doesNotMatch(textOf(h.render()), /最新の状態は未確認です/)
  assert.doesNotMatch(textOf(h.render()), /保存しました|認証: signed-out/)
  assert.equal(h.calls.filter(c => c.options.method === 'POST').length, 1)
  failing = true
  await h.timers.at(-1).fn(); await h.flush()
  assert.match(textOf(h.render()), /保存は完了しました。最新の状態は未確認です。再読み込みして確認してください。/)
  assert.doesNotMatch(textOf(h.render()), /保存しました|レジストリ 有効/)
  failing = false
  await h.timers.at(-1).fn(); await h.flush()
  assert.match(textOf(h.render()), /レジストリ 有効/)
  assert.doesNotMatch(textOf(h.render()), /保存は完了しました|保存しました|最新の状態は未確認です/)
})

test('dashboard retains acknowledged operation history through failed polls until the next successful read', async t => {
  let failing = false
  const h = await dashboardHarness(t, async (_url, options) => {
    if (options?.method === 'POST') return Response.json({ state: 'stored' })
    return failing ? new Response('unavailable', { status: 500 }) : Response.json(overview())
  })
  await h.click('ChatGPT にログイン')
  assert.match(textOf(h.render()), /保存しました/)
  failing = true
  for (let i = 0; i < 2; i++) {
    await h.timers.at(-1).fn(); await h.flush()
    assert.match(textOf(h.render()), /保存は完了しました。最新の状態は未確認です。再読み込みして確認してください。/)
    assert.doesNotMatch(textOf(h.render()), /保存しました|レジストリ 有効/)
  }
  failing = false
  await h.timers.at(-1).fn(); await h.flush()
  assert.match(textOf(h.render()), /レジストリ 有効/)
  assert.doesNotMatch(textOf(h.render()), /保存は完了しました|保存しました|最新の状態は未確認です/)
})

test('dashboard keeps the previous acknowledgement while a new mutation stalls or returns unreadable JSON', async t => {
  let mutations = 0, finishSecond
  const h = await dashboardHarness(t, async (_url, options) => {
    if (options?.method !== 'POST') return Response.json(overview())
    if (++mutations === 1) return Response.json({ state: 'stored' })
    return new Promise(resolve => { finishSecond = resolve })
  })
  await h.click('ChatGPT にログイン')
  assert.match(textOf(h.render()), /保存しました/)
  const second = h.click('ログアウト')
  await h.flush()
  assert.match(textOf(h.render()), /保存しました/, 'starting an operation is not an accepted overview read')
  finishSecond(new Response('<html>unreadable</html>', { status: 200 }))
  await second
  assert.match(textOf(h.render()), /保存しました/, 'the previous acknowledged outcome survives an unconfirmed new operation')
  assert.match(textOf(h.render()), /サーバーの応答を確認できませんでした。変更が保存されたか不明です/)
  assert.equal(h.calls.filter(c => c.url.endsWith('/overview')).length, 2, 'no successful overview intervened')
  assert.equal(mutations, 2, 'neither operation was retried')
  await h.timers.at(-1).fn(); await h.flush()
  assert.doesNotMatch(textOf(h.render()), /保存しました|保存は完了しました/)
})

test('dashboard renders one account row per registration and offers a signed-out account choice', async t => {
  const value = overview()
  const row = n => ({ id: `private-${n}`, label: `ChatGPT ${n}`, connected: false })
  value.auth.registrations = [row(1)]
  const h = await dashboardHarness(t, async () => Response.json(value))
  const rows = () => nodes(h.render()).filter(n => n.type === 'li' && textOf(n).includes('未接続'))
  assert.equal(rows().length, 1)
  value.auth.registrations.push(row(2)); await h.timers.at(-1).fn(); await h.flush()
  assert.equal(rows().length, 2)
  assert.ok(!textOf(h.render()).includes('private-'))
  const choose = nodes(rows()[1]).find(n => n.type === 'button')
  assert.ok(choose)
  await choose.props.onClick()
  assert.deepEqual(h.calls.find(c => c.options.method === 'POST').body, { consent: true, registrationId: row(2).id })
})

test('managed create refusal and signed-out dashboard show the sign-in action without transport details', async t => {
  const message = 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。'
  const createError = Object.assign(new Error(`session create failed: auth/login-required: ${message}`), {
    rpcError: { code: 'auth/login-required', message },
  })
  const h = await load({ createError })
  await h.uiWorkspace.startSession()
  assert.equal(h.notices[0].message, message)
  assert.equal(h.created.length, 1); assert.equal(h.opened.length, 0)
  const panel = await dashboardHarness(t)
  assert.ok(textOf(panel.render()).includes(message))
})

test('dashboard refuses a parsed overview whose auth registrations are not an array instead of rendering an exception', async t => {
  const h = await dashboardHarness(t, async () => Response.json({ ...overview(), auth: { state: 'signed-out' } }))
  assert.doesNotThrow(() => h.render())
  const text = textOf(h.render())
  assert.match(text, /ダッシュボードを取得できませんでした。再読み込みしてください/)
  assert.doesNotMatch(text, /レジストリ 有効|認証 接続済み/)
  assert.ok(nodes(h.render()).some(n => n.props?.role === 'alert'))
  assert.equal(nodes(h.render()).some(n => n.props?.['data-runtime']), false)
})

test('dashboard shows unverified key state when the overview omits the incomplete list', async t => {
  const value = overview()
  delete value.incomplete
  const h = await dashboardHarness(t, async () => Response.json(value))
  const summary = nodes(h.render()).find(n => n.type === 'dl')
  const facts = nodes(summary).filter(n => n.type === 'dt' || n.type === 'dd')
  assert.equal(textOf(facts[facts.findIndex(n => textOf(n) === '未登録のキー') + 1]), '未確認')
})

test('dashboard overview pairs status labels with values and scopes its interactive styles', async t => {
  const h = await dashboardHarness(t)
  const tree = h.render()
  const summary = nodes(tree).find(n => n.type === 'dl')
  assert.ok(summary, 'overview facts use a definition list')
  assert.equal(nodes(summary).filter(n => n.type === 'dt').length, nodes(summary).filter(n => n.type === 'dd').length)
  assert.match(textOf(summary), /レジストリ 有効/)
  const css = nodes(tree).find(n => n.type === 'style')?.props.children
  for (const rule of ['[data-pshermes-dashboard]', '[aria-pressed="true"]', ':disabled', '[role="alert"]']) assert.ok(css.includes(rule))
})

const chatgptOverview = ready => ({ ...overview(), ready, usesChatgpt: true })
const setupOverview = state => ({ ...overview(),
  pending: { hermes: 'model', pi: 'model', dsh: 'none' }, ready: { state } })
test('dashboard offers the generate action only where a configuration can be published', async t => {
  for (const state of ['uninitialized', 'stale']) {
    const h = await dashboardHarness(t, async () => Response.json(setupOverview(state)))
    // One screen: the former Setup/Overview tabs are gone, so nothing is hidden behind a tab.
    assert.equal(nodes(h.render()).some(n => n.type === 'button' && n.props['aria-pressed'] !== undefined), false, state)
    const label = state === 'uninitialized' ? '設定を生成して適用' : '適用'
    const publish = nodes(h.render()).find(n => n.type === 'button' && textOf(n) === label)
    assert.ok(publish, `${state} offers ${label}`)
    h.dispose()
  }
  // A running configuration and a defective registry have nothing to publish from this panel.
  for (const ready of [{ state: 'active' }, { state: 'validation', defect: 'Model configuration: providers: invalid object or unknown field' }]) {
    const h = await dashboardHarness(t, async () => Response.json({ ...overview(), ready }))
    assert.equal(nodes(h.render()).some(n => n.type === 'button' && textOf(n) === '設定を生成して適用'), false)
    if (ready.state === 'validation') {
      assert.equal(textOf(nodes(h.render()).find(n => n.props?.['data-pshermes-readiness'])), ready.defect)
    }
    h.dispose()
  }
})

test('dashboard Setup offers sign-in only where a model routes to a ChatGPT provider', async t => {
  const signedOut = await dashboardHarness(t, async () => Response.json(chatgptOverview({ state: 'uninitialized' })))
  assert.match(textOf(signedOut.render()), /ChatGPT にログインしてください/)
  await signedOut.click('ChatGPT にログイン')
  const login = signedOut.calls.find(call => call.url.endsWith('/auth/login'))
  assert.equal(login.options.method, 'POST')
  assert.deepEqual(login.body, { consent: true })
  // A signed-in store and a registry that needs no ChatGPT account both drop the prompt.
  for (const value of [chatgptOverview({ state: 'uninitialized' }), setupOverview('uninitialized')]) {
    if (value.usesChatgpt) value.auth = { state: 'stored', active: 'a', registrations: [] }
    const h = await dashboardHarness(t, async () => Response.json(value))
    // The action prompt belongs to a ChatGPT-routed registry; the account section keeps its button.
    assert.doesNotMatch(textOf(h.render()), /ChatGPT にログインしてください/)
    assert.equal(nodes(h.render()).some(n => n.type === 'button' && textOf(n) === 'ChatGPT にログイン'),
      value.auth.state === 'signed-out')
    h.dispose()
  }
})

test('dashboard Setup publishes configuration, reads the overview once and words each runtime honestly', async t => {
  let settled = false
  const h = await dashboardHarness(t, async (_url, options) => options?.method === 'POST'
    ? Response.json({ ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' }, hostRestartRequired: true })
    : Response.json({ ...setupOverview('stale'), ...(settled ? { pending: { hermes: 'none', pi: 'model', dsh: 'none' } } : {}) }))
  const reads = () => h.calls.filter(call => call.url.endsWith('/overview')).length
  const before = reads()
  await h.click('適用')
  // A stale mount re-publishes through the apply engine, which also verifies each runtime.
  const publish = h.calls.find(call => call.url.endsWith('/apply'))
  assert.equal(publish.options.method, 'POST')
  assert.deepEqual(publish.body, {})
  assert.equal(reads(), before + 1, 'exactly one overview refresh follows the publish')
  const outcome = nodes(h.render()).find(n => n.props && Object.hasOwn(n.props, 'data-pshermes-setup-outcome'))
  assert.ok(outcome, 'the per-runtime outcome is rendered')
  const text = textOf(outcome)
  assert.match(text, /hermes 適用済み/)
  assert.match(text, /次回Host再起動時に適用されます/)
  assert.match(text, /次回の子プロセス起動時に適用されます/)
  assert.equal(nodes(outcome).some(n => n.props?.['data-runtime'] === 'dsh'), true)
  // Hermes adopts on its own restart, Pi at the next child, and only dsh waits for the Host.
  for (const harness of ['hermes', 'pi']) {
    assert.match(textOf(nodes(outcome).find(n => n.props?.['data-runtime'] === harness)), /適用済み/, harness)
  }
  assert.match(textOf(nodes(outcome).find(n => n.props?.['data-runtime'] === 'dsh')), /適用待ち/)
  // A later refresh keeps the same outcome.
  settled = true
  await h.timers.at(-1).fn(); await h.flush()
  assert.match(textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'hermes')), /適用済み/)
})

test('dashboard Setup renders the publish refusal copies without retrying', async t => {
  for (const [status, body, copy] of [
    [409, { error: 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。' }, /ChatGPT セッションを作成するには、ダッシュボードでログインしてください。/],
    [409, { error: 'Hermes is already running; stop it explicitly before generating configuration.' }, /Hermes is already running; stop it explicitly before generating configuration\./],
    [500, { error: 'Configuration publication did not complete; inspect the native files and pending state before retrying.' }, /操作を完了できませんでした。入力と状態を確認してください/],
  ]) {
    const h = await dashboardHarness(t, async url => url.endsWith('/setup/publish')
      ? Response.json(body, { status }) : Response.json(setupOverview('uninitialized')))
    await h.click('設定を生成して適用')
    const alerts = nodes(h.render()).filter(n => n.props?.role === 'alert')
    assert.ok(alerts.some(alert => copy.test(textOf(alert))), `${status} renders its copy: ${alerts.map(textOf)}`)
    assert.doesNotMatch(textOf(h.render()), /保存しました/)
    assert.equal(h.calls.filter(call => call.url.endsWith('/setup/publish')).length, 1, 'a refusal is never retried')
    const retry = nodes(h.render()).find(n => n.type === 'button' && textOf(n) === '設定を生成して適用')
    assert.equal(retry.props.disabled, false, `${status} leaves the publish action available`)
    h.dispose()
  }
})

test('dashboard Setup explains the drift re-publish separately from the first publish', async t => {
  const first = await dashboardHarness(t, async () => Response.json(setupOverview('uninitialized')))
  assert.match(textOf(first.render()), /設定がまだ公開されていません/)
  assert.match(textOf(first.render()), /生成して適用すると、dsh・Pi・Hermes のネイティブ設定ファイルが公開されます。dsh への反映には Host の再起動が必要です。/)
  const stale = await dashboardHarness(t, async () => Response.json(setupOverview('stale')))
  assert.match(textOf(stale.render()), /公開済みの設定がレジストリと一致していません（ドリフト）。生成して適用すると、現在のレジストリの内容で再公開されます。/)
  assert.doesNotMatch(textOf(stale.render()), /設定がまだ公開されていません/)
})

test('dashboard Setup never renders a published-but-unrestarted Hermes as Active', async t => {
  // A publish only writes Hermes' files, so its result must stay Pending whatever hold the refresh
  // reports — including the pre-publish 'none' hold paired with the new result. The real-apply step
  // tail runs on a stale overview: an uninitialized mount has no engine and its Apply is disabled.
  {
    const h = await dashboardHarness(t, async (url, options) => {
      if (options?.method === 'POST' && url.endsWith('/apply')) return Response.json({ ok: true,
        perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' } })
      return Response.json(setupOverview('stale'))
    })
    const hermesLine = () => textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'hermes'))
    await h.click('適用')
    assert.match(hermesLine(), /^hermes 適用済み/, 'applied after apply')
    // A later refresh keeps the same outcome: nothing promotes a runtime except another apply.
    await h.timers.at(-1).fn(); await h.flush()
    assert.match(hermesLine(), /^hermes 適用済み/, 'applied after refresh')
    h.dispose()
  }
})

test('dashboard Setup points to Overview instead of posting a login that needs an account choice', async t => {
  const chosen = { ...chatgptOverview({ state: 'uninitialized' }),
    auth: { state: 'signed-out', active: null, registrations: [{ id: 'a' }, { id: 'b' }] } }
  const h = await dashboardHarness(t, async () => Response.json(chosen))
  assert.match(textOf(h.render()), /詳細の認証欄から、ログインするアカウントを選べます。/)
  assert.equal(nodes(h.render()).some(n => n.type === 'button' && textOf(n) === 'ChatGPT にログイン'), false,
    'Setup must not post a consent-only login that the server refuses')
  // The account list itself stays Overview's job; Setup duplicates no per-account buttons.
  assert.equal(nodes(h.render()).some(n => n.type === 'button' && ['a', 'b'].includes(textOf(n))), false)
  assert.equal(h.calls.some(call => call.url.endsWith('/auth/login')), false)
  // A single registration still signs in from Setup as before.
  const single = { ...chosen, auth: { state: 'signed-out', active: null, registrations: [{ id: 'a' }] } }
  const one = await dashboardHarness(t, async () => Response.json(single))
  assert.doesNotMatch(textOf(one.render()), /詳細の認証欄から/)
  await one.click('ChatGPT にログイン')
  assert.deepEqual(one.calls.find(call => call.url.endsWith('/auth/login')).body, { consent: true })
})

// An uninitialized mount installs the dashboard without an applyEngine, so its Apply is a
// guaranteed 500: the only recovery is the Host restart that recomputes readiness.
// The Apply-operation tail now runs on a stale overview: an uninitialized mount disables Apply
// (it has no engine), so the disabled state is asserted separately below.
const publishThen = state => (_url, options) => options?.method === 'POST'
  ? Response.json({ ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' }, hostRestartRequired: true })
  : Response.json({ ...overview(), pending: { hermes: 'model', pi: 'model', dsh: 'none' }, ready: { state } })

test('dashboard Setup sends an uninitialized mount to a Host restart instead of Apply', async t => {
  const h = await dashboardHarness(t, publishThen('uninitialized'))
  assert.match(textOf(h.render()), /設定がまだ公開されていません/)
  await h.click('設定を生成して適用')
  const text = textOf(h.render())
  assert.match(text, /設定を公開しました/)
  assert.match(text, /まず Host を再起動してください/, 'restart is the recovery on this mount')
  assert.doesNotMatch(text, /設定がまだ公開されていません/, 'the pre-publish intro must not survive the publish')
  assert.doesNotMatch(text, /反映には適用 \(Apply\) が必要です/, 'Apply cannot run on this mount')
})

test('dashboard Overview offers Apply for pending settings but not for healthy or uninitialized mounts', async t => {
  const applyButton = tree => nodes(tree).find(n => n.type === 'button' && textOf(n) === '適用')
  const uninitialized = await dashboardHarness(t, publishThen('uninitialized'))
  assert.equal(applyButton(uninitialized.render()), undefined, 'no engine exists before the restart')
  // A stale mount keeps its engine, and a real apply is exactly its recovery.
  const stale = await dashboardHarness(t, publishThen('stale'))
  assert.equal(applyButton(stale.render()).props.disabled, false, 'stale mounts still apply')
  // Active mounts were never gated.
  const active = await dashboardHarness(t, async () => Response.json({ ...overview(), ready: { state: 'active' }, pending: { hermes: 'none', pi: 'none', dsh: 'none' } }))
  assert.equal(applyButton(active.render()), undefined, 'nothing to apply')
})

// A fresh install has no registry at all, so the first action creates the store before anything
// can be generated from it.
const storelessOverview = () => ({ ...overview(), registryValid: false, incomplete: undefined, ready: { state: 'uninitialized' } })
test('dashboard creates the missing store before offering a publish', async t => {
  const created = await dashboardHarness(t, async (url, options) => options?.method === 'POST'
    ? Response.json({ ok: true, hostRestartRequired: true })
    : Response.json(storelessOverview()))
  const text = textOf(created.render())
  assert.match(text, /設定がまだありません/)
  assert.equal(nodes(created.render()).some(n => n.type === 'button' && textOf(n) === '設定を生成して適用'), false,
    'nothing can be published before a registry exists')
  await created.click('設定を作成')
  const call = created.calls.find(entry => entry.url.endsWith('/setup/initialize'))
  assert.equal(call.options.method, 'POST')
  assert.deepEqual(call.body, {})
  assert.equal(created.calls.filter(entry => entry.url.endsWith('/setup/publish')).length, 0)

  // The store creation's refusal is an owner-facing copy, never the generic busy text.
  const refused = await dashboardHarness(t, async (url, options) => options?.method === 'POST'
    ? Response.json({ error: 'A configuration already exists here; reload the dashboard to see it.' }, { status: 409 })
    : Response.json(storelessOverview()))
  await refused.click('設定を作成')
  assert.ok(nodes(refused.render()).filter(n => n.props?.role === 'alert')
    .some(alert => /A configuration already exists here/.test(textOf(alert))))
})

test('dashboard reports a loopback that could not start without hiding the rest of the state', async t => {
  for (const [reason, copy] of [['port-in-use', /このポートは他のプログラムが使用しています/],
    ['connections-invalid', /接続設定を読み込めませんでした/]]) {
    const h = await dashboardHarness(t, async () => Response.json({ ...overview(), localProvider: { state: 'failed', reason } }))
    const text = textOf(h.render())
    assert.match(text, /ローカルプロバイダを起動できません/)
    assert.match(text, copy)
    // The registry facts stay rendered: the failure is one card, not a replacement for the panel.
    assert.match(text, /レジストリ 有効/)
    h.dispose()
  }
})
