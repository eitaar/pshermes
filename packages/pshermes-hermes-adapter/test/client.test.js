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
    window: { __ModuleLoader__: { load: value => { entry = value } } },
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
    'sidebar.brand.mark:pshermes-hermes-brand', 'sidebar.brand.name:pshermes-hermes-harness',
    'conversation.session.header.actions:pshermes-owner', 'conversation.input.left:pshermes-settings',
    'sidebar.footer.action:pshermes-hermes-harness-rail',
    'main:pshermes-dashboard', 'sidebar.panellist:pshermes-dashboard',
  ])
  assert.equal(h.renderMark().props.src, '/api/pshermes/hermes/brand.svg')
  assert.deepEqual(h.renderMark().props.width, 16)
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


test('an owned view keeps dsh selection identity and serves its harness catalogue', async () => {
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
    if (url === '/api/pshermes/hermes/models') return Response.json({ models: [
      { model: 'solar', harness: 'hermes', provider: 'nous', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
    ] })
    if (url.includes('/settings?')) return Response.json({ status: 'ready', model: 'solar', reasoningEffort: 'high' })
    if (url === '/api/pshermes/hermes/reasoning') return Response.json({ reasoningEffort: 'high' })
    return Response.json({ sessionId: 'session-pshermes-hermes-new' }, { status: 201 })
  })
  h.modelDirectories.directoryFor(id)
  await directory.catalog.load()
  // The picker shows the harness catalogue, not dsh's global one.
  assert.deepEqual(Array.from(directory.catalog.store.getSnapshot().value.groups, group => group.id), ['nous'])
  assert.equal(directory.projected.getSnapshot().next.model, 'solar')
  // An effort change on the current model stays in the conversation.
  assert.equal((await directory.sessions.selectModel({ sessionId: id, model: 'solar', provider: 'nous', reasoningEffort: 'high' })).ok, true)
  assert(calls.some(call => call.url === '/api/pshermes/hermes/reasoning'))
  assert.deepEqual(h.opened, [])
  h.dispose()
  assert.equal(directory.sessions, directory.sessions)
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
      if (url === '/api/pshermes/hermes/models') return Response.json({ models: [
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

const overview = () => ({ registryValid: true, incomplete: [{ providerId: 'new', secretEnv: 'NEW_KEY' }],
  auth: { state: 'signed-out', active: null, registrations: [] }, pending: { hermes: 'model', pi: 'credential', dsh: 'model' },
  registry: { providers: { new: { baseUrl: 'https://example.invalid', api: 'openai-completions', apiKeyEnv: 'NEW_KEY' } },
    models: { 'new/basic': { provider: 'new', model: 'basic', capabilities: { input: ['text'], contextWindow: 1000, maxTokens: 100, reasoning: [] } } },
    defaults: { hermes: 'new/basic', pi: 'new/basic', dsh: 'new/basic' } } })
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)]
const textOf = tree => !tree || typeof tree === 'boolean' ? '' : typeof tree !== 'object' ? String(tree)
  : [tree.props?.children].flat(Infinity).map(textOf).join(' ')
async function dashboardHarness(t, respond = async () => Response.json(overview())) {
  const states = [], refs = [], effects = [], cleanups = [], calls = [], timers = []
  let cursor = 0, mounted = false
  const react = {
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }] },
    useRef(initial) { const i = cursor++; return refs[i] ??= { current: initial } },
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
  t.after(() => cleanups.forEach(cleanup => cleanup?.()))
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
  assert.match(textOf(h.render()), /Registry: Valid.*new.*NEW_KEY.*signed-out.*hermes.*model.*pi.*credential.*dsh/s)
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

test('dashboard apply distinguishes hold-remains, failed, pending Host restart and active', async t => {
  let hermes = 'applied-hold-remains'
  const h = await dashboardHarness(t, async url => Response.json(url.endsWith('/apply')
    ? { ok: true, perRuntime: { hermes, pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' } }
    : { ...overview(), pending: { hermes: hermes === 'applied' ? 'none' : 'model', pi: 'model', dsh: 'none' } }))
  await h.click('Runtimes'); await h.click('Apply')
  assert.match(textOf(h.render()), /適用は完了しましたが保留が残っています。次回の適用で解消されます/)
  assert.match(textOf(h.render()), /次回Host再起動時に適用されます/)
  assert.doesNotMatch(textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'hermes')), /Active|Failed/)
  hermes = 'failed'; await h.click('Apply')
  assert.match(textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'hermes')), /Failed/)
  assert.match(textOf(h.render()), /Failed.*この画面.*再読み込み/s)
  assert.deepEqual(h.calls.find(c => c.url.endsWith('/apply')).body, {})
  assert.match(textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'dsh')), /Pending/)
  hermes = 'applied'; await h.click('Apply')
  assert.match(textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'hermes')), /Active/)
})

test('dashboard unreadable mutation responses are unconfirmed, never successful or retried', async t => {
  for (const [button, path, body] of [['ChatGPT にログイン', 'auth/login', '<html>proxy</html>'],
    ['ログアウト', 'auth/logout', '{'], ['Apply', 'apply', '<html>proxy</html>']]) {
    const h = await dashboardHarness(t, async url => url.endsWith('/' + path)
      ? new Response(body, { status: 200 }) : Response.json(overview()))
    if (path === 'apply') await h.click('Runtimes')
    await h.click(button)
    assert.doesNotMatch(textOf(h.render()), /保存しました/)
    assert.match(textOf(h.render()), /サーバーの応答を確認できませんでした。変更が保存されたか不明です。この画面を再読み込みして状態を確認してください/)
    assert.ok(nodes(h.render()).some(n => n.props?.role === 'alert'))
    await h.timers.at(-1).fn(); await h.flush()
    assert.equal(h.calls.filter(c => c.url.endsWith('/' + path)).length, 1)
  }
  const repair = await dashboardHarness(t, async url => url.endsWith('/registry')
    ? new Response('<html>proxy</html>', { status: 200 }) : Response.json(overview()))
  await repair.click('レジストリを修復')
  assert.match(textOf(repair.render()), /サーバーの応答を確認できませんでした。レジストリを再読み込みしてください/)
  assert.equal(nodes(repair.render()).some(n => n.props?.name === 'source'), false)
})

test('dashboard failed overview refresh suppresses stale success and distinguishes last read from unconfirmed state', async t => {
  for (const status of [500, 403, 401, 'unreadable']) {
    let failing = false
    const h = await dashboardHarness(t, async (_url, options) => options?.method === 'POST' ? Response.json({ ok: true })
      : failing ? new Response('<html>unavailable</html>', { status: status === 'unreadable' ? 200 : status }) : Response.json(overview()))
    await h.click('Runtimes'); await h.click('Apply'); await h.click('Overview')
    assert.match(textOf(h.render()), /Registry: Valid/)
    assert.match(textOf(h.render()), /保存しました/)
    failing = true
    await h.timers.at(-1).fn(); await h.flush()
    assert.doesNotMatch(textOf(h.render()), /保存しました|Registry: Valid/)
    assert.match(textOf(h.render()), /最新の状態は未確認です/)
    assert.match(textOf(h.render()), /最終取得成功: \d{4}-\d{2}-\d{2}T[^ ]+Z/)
    if (status === 401 || status === 403) assert.match(textOf(h.render()), /この画面にアクセスできません/)
    await h.click('Runtimes')
    assert.equal(nodes(h.render()).some(n => n.props?.['data-runtime']), false)
    failing = false
    await h.timers.at(-1).fn(); await h.flush(); await h.click('Overview')
    assert.match(textOf(h.render()), /Registry: Valid/)
    assert.doesNotMatch(textOf(h.render()), /保存しました|最新の状態は未確認です/)
    failing = true
    await h.click('ChatGPT にログイン')
    assert.doesNotMatch(textOf(h.render()), /保存しました|Registry: Valid/)
  }
  const neverLoaded = await dashboardHarness(t, async () => new Response('unavailable', { status: 500 }))
  assert.match(textOf(neverLoaded.render()), /まだ状態を取得できていません/)
  assert.match(textOf(neverLoaded.render()), /最新の状態は未確認です/)
  assert.doesNotMatch(textOf(neverLoaded.render()), /最終取得成功:/)
})

test('dashboard acknowledges a successful mutation even when its follow-up overview fails', async t => {
  let failing = false
  const h = await dashboardHarness(t, async (_url, options) => {
    if (options?.method === 'POST') { failing = true; return Response.json({ state: 'stored' }) }
    return failing ? new Response('unavailable', { status: 500 }) : Response.json(overview())
  })
  await h.click('ChatGPT にログイン')
  assert.match(textOf(h.render()), /保存は完了しました。最新の状態は未確認です。再読み込みして確認してください。/)
  assert.doesNotMatch(textOf(h.render()), /保存しました|Registry: Valid/)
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
  assert.match(textOf(h.render()), /認証: stored/)
  finishFollowUp(Response.json(overview()))
  await mutation
  assert.match(textOf(h.render()), /保存は完了しました/)
  assert.doesNotMatch(textOf(h.render()), /最新の状態は未確認です/)
  assert.doesNotMatch(textOf(h.render()), /保存しました|認証: signed-out/)
  assert.equal(h.calls.filter(c => c.options.method === 'POST').length, 1)
  failing = true
  await h.timers.at(-1).fn(); await h.flush()
  assert.match(textOf(h.render()), /保存は完了しました。最新の状態は未確認です。再読み込みして確認してください。/)
  assert.doesNotMatch(textOf(h.render()), /保存しました|Registry: Valid/)
  failing = false
  await h.timers.at(-1).fn(); await h.flush()
  assert.match(textOf(h.render()), /Registry: Valid/)
  assert.doesNotMatch(textOf(h.render()), /保存は完了しました|保存しました|最新の状態は未確認です/)
})

test('dashboard retains acknowledged operation history through failed polls until the next successful read', async t => {
  let failing = false
  const h = await dashboardHarness(t, async (_url, options) => options?.method === 'POST' ? Response.json({ state: 'stored' })
    : failing ? new Response('unavailable', { status: 500 }) : Response.json(overview()))
  await h.click('ChatGPT にログイン')
  assert.match(textOf(h.render()), /保存しました/)
  failing = true
  for (let i = 0; i < 2; i++) {
    await h.timers.at(-1).fn(); await h.flush()
    assert.match(textOf(h.render()), /保存は完了しました。最新の状態は未確認です。再読み込みして確認してください。/)
    assert.doesNotMatch(textOf(h.render()), /保存しました|Registry: Valid/)
  }
  failing = false
  await h.timers.at(-1).fn(); await h.flush()
  assert.match(textOf(h.render()), /Registry: Valid/)
  assert.doesNotMatch(textOf(h.render()), /保存は完了しました|保存しました|最新の状態は未確認です/)
})

test('dashboard transient overview failure keeps provider drafts mounted but disables submission', async t => {
  let status = 200
  const h = await dashboardHarness(t, async () => status === 200 ? Response.json(overview()) : new Response('unavailable', { status }))
  await h.click('Providers')
  nodes(h.render()).find(n => n.props?.name === 'id').props.onChange({ target: { value: 'typed-provider' } })
  nodes(h.render()).find(n => n.props?.name === 'baseUrl').props.onChange({ target: { value: 'https://typed.invalid/v1' } })
  status = 500
  await h.timers.at(-1).fn(); await h.flush()
  const form = nodes(h.render()).find(n => n.type === 'form' && n.props['aria-label'] === 'Add provider')
  assert.ok(form, 'the same provider form remains in the rendered tab during transient failure')
  assert.equal(nodes(form).find(n => n.props?.name === 'id').props.value, 'typed-provider')
  assert.equal(nodes(form).find(n => n.props?.name === 'baseUrl').props.value, 'https://typed.invalid/v1')
  assert.equal(nodes(form).find(n => n.type === 'button' && n.props.type === 'submit').props.disabled, true)
  status = 403
  await h.timers.at(-1).fn(); await h.flush()
  assert.match(textOf(h.render()), /この画面にアクセスできません/)
  assert.equal(nodes(h.render()).some(n => n.type === 'form'), false)
  status = 200
  await h.timers.at(-1).fn(); await h.flush()
  assert.equal(nodes(h.render()).find(n => n.props?.name === 'id').props.value, 'typed-provider')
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
  const rows = () => nodes(h.render()).filter(n => n.type === 'li' && textOf(n).includes('Disconnected'))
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

test('provider form explains the required reference and displays the sanitized validation reason', async t => {
  const reason = 'Model configuration: providers[2]: supported api and apiKeyEnv reference required'
  const h = await dashboardHarness(t, async url => url.endsWith('/providers')
    ? Response.json({ error: 'Configuration operation failed.', errors: [reason] }, { status: 400 }) : Response.json(overview()))
  await h.click('Providers')
  const form = nodes(h.render()).find(n => n.type === 'form' && n.props['aria-label'] === 'Add provider')
  await form.props.onSubmit({ preventDefault() {} })
  assert.ok(textOf(nodes(h.render()).find(n => n.props.role === 'alert')).includes(reason))
  const reference = nodes(form).find(n => n.props.name === 'apiKeyEnv')
  assert.equal(reference.props.required, true)
  assert.match(reference.props['aria-label'], /環境変数名.*必須/)
})

test('dashboard refuses a parsed overview whose auth registrations are not an array instead of rendering an exception', async t => {
  const h = await dashboardHarness(t, async () => Response.json({ ...overview(), auth: { state: 'signed-out' } }))
  assert.doesNotThrow(() => h.render())
  const text = textOf(h.render())
  assert.match(text, /ダッシュボードを取得できませんでした。再読み込みしてください/)
  assert.doesNotMatch(text, /Registry: Valid|認証: signed-out/)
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
  assert.match(textOf(summary), /Registry: Valid/)
  const css = nodes(tree).find(n => n.type === 'style')?.props.children
  for (const rule of ['[data-pshermes-dashboard]', '[aria-pressed="true"]', ':disabled', '[role="alert"]']) assert.ok(css.includes(rule))
})
