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
  assert.ok(calls.every(call => call.url !== '/api/pshermes/provider/models'))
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
    if (url === '/api/pshermes/hermes/models') return Response.json({ models: [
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

test('dashboard renders live-applied and failed dsh outcomes without restart wording', async t => {
  let dsh = 'applied'
  // A live apply clears dsh's hold; a failed one keeps it; the raw fallback stages a restart marker.
  const holds = { applied: 'none', failed: 'model', 'pending-host-restart': 'model' }
  const h = await dashboardHarness(t, async url => Response.json(url.endsWith('/apply')
    ? { ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh } }
    : { ...overview(), pending: { hermes: 'none', pi: 'model', dsh: holds[dsh] } }))
  const dshLine = () => textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'dsh'))
  await h.click('Runtimes'); await h.click('Apply')
  assert.match(dshLine(), /Active/)
  assert.doesNotMatch(dshLine(), /次回Host再起動時に適用されます/)
  dsh = 'failed'; await h.click('Apply')
  assert.match(dshLine(), /Failed/)
  assert.match(dshLine(), /hold: model/)
  assert.doesNotMatch(dshLine(), /次回Host再起動時に適用されます/)
  dsh = 'pending-host-restart'; await h.click('Apply')
  assert.match(dshLine(), /次回Host再起動時に適用されます/)
})

test('dashboard shows the refusal wording of an apply refused before writing for an apply refused before writing', async t => {
  const refusal = 'The dsh configuration file does not belong to this running profile; publish from the profile that serves this dashboard.'
  const h = await dashboardHarness(t, async url => url.endsWith('/apply')
    ? Response.json({ error: refusal, refused: true }, { status: 409 })
    : Response.json(overview()))
  await h.click('Runtimes'); await h.click('Apply')
  assert.match(textOf(h.render()), new RegExp(refusal.replace(/[.]/g, '\.')))
  assert.doesNotMatch(textOf(h.render()), /適用できません/)
  assert.doesNotMatch(textOf(h.render()), /変更の一部が保存された/)
  // Only the apply route's own refusals are rendered verbatim; a bare 409 keeps the busy copy.
  const busy = await dashboardHarness(t, async url => url.endsWith('/apply')
    ? Response.json({ error: 'Managed runtimes must be idle before applying configuration' }, { status: 409 })
    : Response.json(overview()))
  await busy.click('Runtimes'); await busy.click('Apply')
  assert.match(textOf(busy.render()), /適用できません。実行中の処理が完了してから再試行してください/)
})

test('dashboard discloses a live apply that landed one namespace as a partial save, not a refusal', async t => {
  // The seam wrote llm-pi-ai before failing on agent-default-model; the answer says so via committed.
  const h = await dashboardHarness(t, async url => url.endsWith('/apply')
    ? Response.json({ error: 'settings namespace "agent-default-model" changed since it was read', committed: true }, { status: 500 })
    : Response.json(overview()))
  await h.click('Runtimes'); await h.click('Apply')
  assert.match(textOf(h.render()), /変更の一部が保存された可能性があります/)
  assert.match(textOf(h.render()), /保存結果: 変更あり/)
  assert.doesNotMatch(textOf(h.render()), /適用できません/)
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

const chatgptOverview = ready => ({ ...overview(), ready,
  registry: { providers: { openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' } },
    models: { 'openai/gpt': { provider: 'openai', model: 'gpt', capabilities: { input: ['text'], contextWindow: 1000, maxTokens: 100, reasoning: [] } } },
    defaults: { hermes: 'openai/gpt', pi: 'openai/gpt', dsh: 'openai/gpt' } } })
const setupOverview = state => ({ ...overview(),
  pending: { hermes: 'model', pi: 'model', dsh: 'none' }, ready: { state } })
const tabButtons = tree => nodes(tree).filter(n => n.type === 'button' && n.props['aria-pressed'] !== undefined)

test('dashboard Setup tab exists only where a configuration can be published', async t => {
  for (const state of ['uninitialized', 'stale']) {
    const h = await dashboardHarness(t, async () => Response.json(setupOverview(state)))
    assert.deepEqual(tabButtons(h.render()).map(textOf), ['Setup', 'Overview', 'Providers', 'Models', 'Runtimes'], state)
    assert.equal(tabButtons(h.render())[0].props['aria-pressed'], true, `${state} leads with Setup`)
    assert.equal(textOf(nodes(h.render()).find(n => n.type === 'h2')), 'Setup')
    const publish = nodes(h.render()).find(n => n.type === 'button' && textOf(n) === '設定を生成して適用')
    assert.ok(publish, `${state} offers the generate action`)
    h.dispose()
  }
  // A running configuration and a defective registry have nothing to publish from this tab.
  for (const ready of [{ state: 'active' }, { state: 'validation', defect: 'Model configuration: providers: invalid object or unknown field' }]) {
    const h = await dashboardHarness(t, async () => Response.json({ ...overview(), ready }))
    assert.deepEqual(tabButtons(h.render()).map(textOf), ['Overview', 'Providers', 'Models', 'Runtimes'], ready.state)
    assert.equal(textOf(nodes(h.render()).find(n => n.type === 'h2')), 'Overview')
    assert.equal(nodes(h.render()).some(n => n.type === 'button' && textOf(n) === '設定を生成して適用'), false)
    if (ready.state === 'validation') {
      assert.equal(textOf(nodes(h.render()).find(n => n.props?.['data-pshermes-readiness'])), ready.defect)
    }
    h.dispose()
  }
})

test('dashboard Setup offers sign-in only where a model routes to a ChatGPT provider', async t => {
  const signedOut = await dashboardHarness(t, async () => Response.json(chatgptOverview({ state: 'uninitialized' })))
  assert.match(textOf(signedOut.render()), /ChatGPT セッションを作成するには、ダッシュボードでログインしてください。/)
  await signedOut.click('ChatGPT にログイン')
  const login = signedOut.calls.find(call => call.url.endsWith('/auth/login'))
  assert.equal(login.options.method, 'POST')
  assert.deepEqual(login.body, { consent: true })
  // A signed-in store and a registry that needs no ChatGPT account both drop the prompt.
  for (const value of [chatgptOverview({ state: 'uninitialized' }), setupOverview('uninitialized')]) {
    if (value.registry.providers.openai) value.auth = { state: 'stored', active: 'a', registrations: [] }
    const h = await dashboardHarness(t, async () => Response.json(value))
    assert.doesNotMatch(textOf(h.render()), /ChatGPT セッションを作成するには/)
    assert.equal(nodes(h.render()).some(n => n.type === 'button' && textOf(n) === 'ChatGPT にログイン'), false)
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
  await h.click('設定を生成して適用')
  const publish = h.calls.find(call => call.url.endsWith('/setup/publish'))
  assert.equal(publish.options.method, 'POST')
  assert.deepEqual(publish.body, {})
  assert.equal(reads(), before + 1, 'exactly one overview refresh follows the publish')
  const outcome = nodes(h.render()).find(n => n.props && Object.hasOwn(n.props, 'data-pshermes-setup-outcome'))
  assert.ok(outcome, 'the per-runtime outcome is rendered in the Setup tab')
  const text = textOf(outcome)
  assert.match(text, /hermes: Pending · hold: model/)
  assert.match(text, /次回Host再起動時に適用されます/)
  assert.match(text, /次回の子プロセス起動時に適用されます/)
  assert.match(text, /Hermes の設定ファイルを公開しました。反映には適用 \(Apply\) が必要です/)
  assert.equal(nodes(outcome).some(n => n.props?.['data-runtime'] === 'dsh'), true)
  for (const harness of ['hermes', 'pi', 'dsh']) {
    assert.match(textOf(nodes(outcome).find(n => n.props?.['data-runtime'] === harness)), /Pending/, harness)
  }
  // A real apply that cleared Hermes' hold must not keep claiming its files wait for one.
  settled = true
  await h.timers.at(-1).fn(); await h.flush()
  assert.doesNotMatch(textOf(h.render()), /Hermes の設定ファイルを公開しました。反映には適用 \(Apply\) が必要です/)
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
  assert.match(textOf(first.render()), /設定がまだ公開されていません。生成して適用すると、dsh・Pi・Hermes のネイティブ設定ファイルが公開されます。dsh への反映には Host の再起動が必要です。/)
  const stale = await dashboardHarness(t, async () => Response.json(setupOverview('stale')))
  assert.match(textOf(stale.render()), /公開済みの設定がレジストリと一致していません（ドリフト）。生成して適用すると、現在のレジストリの内容で再公開されます。/)
  assert.doesNotMatch(textOf(stale.render()), /設定がまだ公開されていません/)
})

test('dashboard Setup never renders a published-but-unrestarted Hermes as Active', async t => {
  // A publish only writes Hermes' files, so its result must stay Pending whatever hold the refresh
  // reports — including the pre-publish 'none' hold paired with the new result. The real-apply step
  // tail runs on a stale overview: an uninitialized mount has no engine and its Apply is disabled.
  for (const hold of ['none', 'model']) {
    let applied = false
    const h = await dashboardHarness(t, async (url, options) => {
      if (options?.method === 'POST' && url.endsWith('/apply')) { applied = true; return Response.json({ ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' } }) }
      if (options?.method === 'POST') return Response.json({ ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' }, hostRestartRequired: true })
      return Response.json({ ...setupOverview(applied ? 'stale' : 'uninitialized'), pending: { hermes: applied ? 'none' : hold, pi: 'model', dsh: 'none' } })
    })
    const hermesLine = () => textOf(nodes(h.render()).find(n => n.props?.['data-runtime'] === 'hermes'))
    const pendingWith = hold => new RegExp(`^hermes: Pending · hold: ${hold}\\b`)
    await h.click('設定を生成して適用')
    assert.match(hermesLine(), pendingWith(hold), `hold ${hold} after publish`)
    // A later clean refresh cannot promote it either; only a real apply clears the hold.
    await h.timers.at(-1).fn(); await h.flush()
    assert.match(hermesLine(), pendingWith(hold), `hold ${hold} after refresh`)
    await h.click('Runtimes'); await h.click('Apply')
    assert.match(hermesLine(), /^hermes: Active/, 'a real apply still reaches Active')
    h.dispose()
  }
})

test('dashboard Setup pins the qualifier rendering while the Hermes hold stands', async t => {
  const h = await dashboardHarness(t, async (_url, options) => Response.json(options?.method === 'POST'
    ? { ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' }, hostRestartRequired: true }
    : setupOverview('stale')))
  await h.click('設定を生成して適用')
  const outcome = nodes(h.render()).find(n => n.props && Object.hasOwn(n.props, 'data-pshermes-setup-outcome'))
  assert.match(textOf(nodes(outcome).find(n => n.props?.['data-runtime'] === 'hermes')), /hermes: Pending · hold: model/)
  assert.match(textOf(outcome), /Hermes の設定ファイルを公開しました。反映には適用 \(Apply\) が必要です/)
})

test('dashboard Setup points to Overview instead of posting a login that needs an account choice', async t => {
  const chosen = { ...chatgptOverview({ state: 'uninitialized' }),
    auth: { state: 'signed-out', active: null, registrations: [{ id: 'a' }, { id: 'b' }] } }
  const h = await dashboardHarness(t, async () => Response.json(chosen))
  assert.match(textOf(h.render()), /Overview の認証欄からアカウントを選んでログインしてください/)
  assert.equal(nodes(h.render()).some(n => n.type === 'button' && textOf(n) === 'ChatGPT にログイン'), false,
    'Setup must not post a consent-only login that the server refuses')
  // The account list itself stays Overview's job; Setup duplicates no per-account buttons.
  assert.equal(nodes(h.render()).some(n => n.type === 'button' && ['a', 'b'].includes(textOf(n))), false)
  assert.equal(h.calls.some(call => call.url.endsWith('/auth/login')), false)
  // A single registration still signs in from Setup as before.
  const single = { ...chosen, auth: { state: 'signed-out', active: null, registrations: [{ id: 'a' }] } }
  const one = await dashboardHarness(t, async () => Response.json(single))
  assert.doesNotMatch(textOf(one.render()), /Overview の認証欄から/)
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

// The seam path answers with `dsh: 'applied'` and no `hostRestartRequired` at all, while the raw
// path keeps staging a restart marker. The client's only restart claim is the per-runtime value
// itself (it never reads `hostRestartRequired`), so the seam shape must read as a live apply.
test('dashboard Setup renders the seam-path dsh outcome as applied, never as a pending restart', async t => {
  const h = await dashboardHarness(t, async (url, options) => options?.method === 'POST'
    ? Response.json({ ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'applied' } })
    : Response.json(setupOverview('stale')))
  await h.click('設定を生成して適用')
  const outcome = nodes(h.render()).find(n => n.props && Object.hasOwn(n.props, 'data-pshermes-setup-outcome'))
  assert.ok(outcome, 'the per-runtime outcome is rendered in the Setup tab')
  const dshLine = textOf(nodes(outcome).find(n => n.props?.['data-runtime'] === 'dsh'))
  assert.match(dshLine, /Active/)
  assert.doesNotMatch(dshLine, /次回Host再起動時に適用されます/, 'a live apply cleared the hold; nothing awaits a restart')
  const text = textOf(h.render())
  assert.doesNotMatch(text, /まず Host を再起動してください/, 'this mount keeps its apply engine, so a restart is not the recovery')
  // A seam publish still writes Hermes' own files, so its applied never proves a restart ran.
  assert.match(text, /Hermes の設定ファイルを公開しました。反映には適用 \(Apply\) が必要です/)
})

// Regression pin for the raw path: the legacy shape keeps today's restart suffix, and the client
// still derives it from `dsh: 'pending-host-restart'` rather than from `hostRestartRequired`.
test('dashboard Setup keeps the raw-path restart wording when dsh stages a marker', async t => {
  const h = await dashboardHarness(t, async (url, options) => options?.method === 'POST'
    ? Response.json({ ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' },
      hostRestartRequired: true })
    : Response.json(setupOverview('stale')))
  await h.click('設定を生成して適用')
  const outcome = nodes(h.render()).find(n => n.props && Object.hasOwn(n.props, 'data-pshermes-setup-outcome'))
  const dshLine = textOf(nodes(outcome).find(n => n.props?.['data-runtime'] === 'dsh'))
  assert.match(dshLine, /Pending/)
  assert.match(dshLine, /次回Host再起動時に適用されます/)
  // The flag alone is not what words the line: dropping it changes nothing the owner reads.
  const flagless = await dashboardHarness(t, async (url, options) => options?.method === 'POST'
    ? Response.json({ ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' } })
    : Response.json(setupOverview('stale')))
  await flagless.click('設定を生成して適用')
  assert.equal(textOf(nodes(flagless.render()).find(n => n.props && Object.hasOwn(n.props, 'data-pshermes-setup-outcome'))),
    textOf(outcome))
})

test('dashboard Setup sends an uninitialized mount to a Host restart instead of Apply', async t => {
  const h = await dashboardHarness(t, publishThen('uninitialized'))
  assert.match(textOf(h.render()), /設定がまだ公開されていません/)
  await h.click('設定を生成して適用')
  const text = textOf(h.render())
  assert.match(text, /設定を公開しました。まず Host を再起動してください/, 'restart is the recovery on this mount')
  assert.doesNotMatch(text, /設定がまだ公開されていません/, 'the pre-publish intro must not survive the publish')
  assert.doesNotMatch(text, /反映には適用 \(Apply\) が必要です/, 'Apply cannot run on this mount')
})

test('dashboard Runtimes disables Apply only while the mount has no engine', async t => {
  const applyButton = tree => nodes(tree).find(n => n.type === 'button' && textOf(n) === 'Apply')
  const uninitialized = await dashboardHarness(t, publishThen('uninitialized'))
  await uninitialized.click('Runtimes')
  assert.equal(applyButton(uninitialized.render()).props.disabled, true, 'no engine exists before the restart')
  // A stale mount keeps its engine, and a real apply is exactly its recovery.
  const stale = await dashboardHarness(t, publishThen('stale'))
  await stale.click('Runtimes')
  assert.equal(applyButton(stale.render()).props.disabled, false, 'stale mounts still apply')
  // Active mounts were never gated.
  const active = await dashboardHarness(t, async () => Response.json({ ...overview(), ready: { state: 'active' } }))
  await active.click('Runtimes')
  assert.equal(applyButton(active.render()).props.disabled, false, 'an applied mount keeps Apply')
})

const modelsOverview = () => ({ ...overview(), incomplete: [],
  registry: { providers: {
    river: { baseUrl: 'https://river.invalid/v1', api: 'openai-completions', apiKeyEnv: 'RIVER_KEY' },
    ghost: { baseUrl: 'https://ghost.invalid/v1', api: 'openai-completions', apiKeyEnv: 'GHOST_KEY' } },
  models: {}, defaults: { hermes: '', pi: '', dsh: '' } } })
const discoverButton = tree => nodes(tree).find(n => n.type === 'button' && textOf(n) === '候補を取得して全登録')

test('dashboard models tab registers discovered candidates and reports the outcome', async t => {
  const h = await dashboardHarness(t, async url => url.endsWith('/models/discover')
    ? Response.json({ ok: true, added: ['river/m1', 'river/m2'], skipped: [] })
    : Response.json(modelsOverview()))
  await h.click('Models')
  const row = provider => nodes(h.render()).find(n => n.type === 'li' && textOf(n).startsWith(provider))
  assert.match(textOf(row('river')), /候補を取得して全登録/)
  assert.match(textOf(row('ghost')), /候補を取得して全登録/)
  // The second row's own button must send the second row's provider, not the first one's.
  const ghostButton = nodes(row('ghost')).find(n => n.type === 'button' && textOf(n) === '候補を取得して全登録')
  assert.ok(ghostButton, 'the ghost row owns its own discover button')
  await ghostButton.props.onClick(); await h.flush()
  const call = h.calls.find(c => c.url.endsWith('/models/discover'))
  assert.equal(call.options.method, 'POST')
  assert.deepEqual(call.body, { providerId: 'ghost' })
  assert.match(textOf(h.render()), /2 件を登録しました（スキップ 0 件）/)
  // Counts only: the added IDs belong to the registry list, not to a copy this client invents.
  assert.doesNotMatch(textOf(h.render()), /river\/m1/)
})

test('dashboard models tab shows a fixed refusal copy when discovery fails', async t => {
  // Every refusal the route can answer with is rendered as-is; none is invented here.
  for (const [copy, status] of [
    ['候補の取得に失敗しました。エンドポイントと資格を確認してください', 400],
    ['候補の取得に失敗しました。資格が拒否されました', 400],
    ['候補の取得に失敗しました。応答形式を確認してください', 400],
    ['ChatGPT セッションを作成するには、ダッシュボードでログインしてください。', 400],
    ['Provider API key has surrounding whitespace', 400],
    ['Unknown provider ID', 404],
  ]) {
    const h = await dashboardHarness(t, async url => url.endsWith('/models/discover')
      ? Response.json({ error: copy }, { status }) : Response.json(modelsOverview()))
    await h.click('Models'); await h.click('候補を取得して全登録')
    assert.equal(textOf(nodes(h.render()).find(n => n.props?.role === 'alert')), copy)
    assert.doesNotMatch(textOf(h.render()), /件を登録しました/)
    assert.equal(discoverButton(h.render()).props.disabled, false, `${status} leaves the retry available`)
  }
  // A batch that wrote before failing is a partial save: the route sends committed and no ok/added.
  const partial = await dashboardHarness(t, async url => url.endsWith('/models/discover')
    ? Response.json({ error: 'Configuration operation failed. Check the configuration and try again.', committed: { yaml: true, env: false } }, { status: 500 })
    : Response.json(modelsOverview()))
  await partial.click('Models'); await partial.click('候補を取得して全登録')
  const text = textOf(partial.render())
  assert.match(text, /変更の一部が保存された可能性があります/)
  assert.match(text, /保存結果: YAML=true, env=false/)
  assert.doesNotMatch(text, /件を登録しました/)
})

test('dashboard discover button is disabled while a discovery is in flight', async t => {
  let finish
  const h = await dashboardHarness(t, async url => url.endsWith('/models/discover')
    ? new Promise(resolve => { finish = resolve }) : Response.json(modelsOverview()))
  await h.click('Models')
  const first = discoverButton(h.render()).props.onClick()
  const second = discoverButton(h.render()).props.onClick()
  await h.flush()
  assert.equal(discoverButton(h.render()).props.disabled, true)
  finish(Response.json({ ok: true, added: ['river/m1'], skipped: ['river/m2'] }))
  await Promise.all([first, second])
  assert.equal(h.calls.filter(call => call.url.endsWith('/models/discover')).length, 1, 'a double click posts once')
  assert.match(textOf(h.render()), /1 件を登録しました（スキップ 1 件）/)
  assert.equal(discoverButton(h.render()).props.disabled, false)
})

test('dashboard models tab never renders an unfixed discovery error or malformed save metadata', async t => {
  // A route that echoes a diagnostic or a credential into `error` must not reach the alert: only
  // the fixed sentences the route documents are shown, and everything else is replaced.
  for (const [body, status] of [
    [{ error: 'upstream exploded: key=sk-live-MARKER-1' }, 400],
    [{ error: 'MARKER-2' }, 404],
    [{ error: 'Configuration operation failed. Check the configuration and try again.', committed: { yaml: 'MARKER-3', env: false } }, 500],
    [{ error: 'Configuration operation failed. Check the configuration and try again.', committed: { yaml: true, env: 'MARKER-4' } }, 500],
    [{ error: 'Configuration operation failed. Check the configuration and try again.', committed: { note: 'MARKER-5' } }, 500],
  ]) {
    const h = await dashboardHarness(t, async url => url.endsWith('/models/discover')
      ? Response.json(body, { status }) : Response.json(modelsOverview()))
    await h.click('Models'); await h.click('候補を取得して全登録')
    const text = textOf(h.render())
    assert.doesNotMatch(text, /MARKER/, `${status} must not render the payload's own words`)
    assert.doesNotMatch(text, /件を登録しました/)
    const alert = textOf(nodes(h.render()).find(n => n.props?.role === 'alert'))
    const copy = status === 500
      ? '変更の一部が保存された可能性があります。状態を確認してから再試行してください'
      : '操作を完了できませんでした。入力と状態を確認してください'
    assert.ok(alert.startsWith(copy), `${status} keeps the generic determination`)
    // Only present booleans are formatted, and only after the generic determination.
    assert.match(alert.slice(copy.length),
      /^(\n保存結果: (YAML|env)=(true|false)(, (YAML|env)=(true|false))?)?$/,
      'malformed metadata is never interpolated')
    assert.equal(discoverButton(h.render()).props.disabled, false)
  }
  // A well-formed partial save keeps its established line.
  const valid = await dashboardHarness(t, async url => url.endsWith('/models/discover')
    ? Response.json({ error: 'Configuration operation failed. Check the configuration and try again.', committed: { yaml: true, env: false } }, { status: 500 })
    : Response.json(modelsOverview()))
  await valid.click('Models'); await valid.click('候補を取得して全登録')
  assert.match(textOf(valid.render()), /保存結果: YAML=true, env=false/)
})

test('dashboard models tab refuses to announce a discovery it cannot confirm', async t => {
  // Neither shape is the route's success contract, and both could have written models already.
  for (const body of [{}, { ok: true, added: 'river/m1', skipped: [] }, { ok: true, added: [], skipped: undefined },
    { ok: false, added: [], skipped: [] }]) {
    const h = await dashboardHarness(t, async url => url.endsWith('/models/discover')
      ? Response.json(body) : Response.json(modelsOverview()))
    await h.click('Models'); await h.click('候補を取得して全登録')
    const text = textOf(h.render())
    assert.doesNotMatch(text, /件を登録しました|保存しました/, JSON.stringify(body))
    assert.match(text, /操作結果を確認できませんでした。変更が保存された可能性があります。状態を再読み込みして確認してください/)
    assert.equal(discoverButton(h.render()).props.disabled, false)
  }
})

test('dashboard keeps a non-2xx failure on its failure path even when its body looks like success', async t => {
  // A 500 that carries {ok:true, added, skipped} is still a failure: the counts must never
  // replace the partial-save refusal that explains what happened.
  const h = await dashboardHarness(t, async url => url.endsWith('/models/discover')
    ? Response.json({ ok: true, added: ['river/m1'], skipped: [], error: 'Configuration operation failed. Check the configuration and try again.', committed: { yaml: true, env: false } }, { status: 500 })
    : Response.json(modelsOverview()))
  await h.click('Models'); await h.click('候補を取得して全登録')
  const text = textOf(h.render())
  assert.doesNotMatch(text, /件を登録しました/)
  assert.match(text, /変更の一部が保存された可能性があります/)
  assert.match(text, /保存結果: YAML=true, env=false/)
  assert.equal(textOf(nodes(h.render()).find(n => n.props?.role === 'alert')),
    '変更の一部が保存された可能性があります。状態を確認してから再試行してください\n保存結果: YAML=true, env=false',
    'the partial save stays the alert; the injected counts never replace it')
})

test('dashboard registry repair reports the YAML-only commit a failed hold leaves behind', async t => {
  // repairRegistry writes models.yml, then records holds; a hold failure answers committed:{yaml:true}
  // with no env field. That saved YAML is a confirmed fact and must not be dropped.
  const h = await dashboardHarness(t, async (url, options) => url.endsWith('/registry') && !options?.method
    ? Response.json({ source: 'providers:\n  river:\n    baseUrl: https://river.invalid/v1\n' })
    : url.endsWith('/registry') && options?.method === 'POST'
    ? Response.json({ error: 'Configuration operation failed. Check the configuration and try again.', committed: { yaml: true } }, { status: 500 })
    : Response.json(overview()))
  await h.click('Overview'); await h.click('レジストリを修復')
  const form = nodes(h.render()).find(n => n.type === 'form' && n.props['aria-label'] === 'Save registry')
  await form.props.onSubmit({ preventDefault() {} }); await h.flush()
  const text = textOf(h.render())
  assert.match(text, /変更の一部が保存された可能性があります/)
  assert.match(text, /保存結果: YAML=true/, 'the confirmed YAML write is still reported')
  assert.doesNotMatch(text, /env=/, 'no env line is invented for a field the response omits')
})
