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
  let entry
  const opened = []
  const started = []
  const notices = []
  const nativeOptions = []
  let refreshes = 0
  const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: value => { entry = value } } },
    fetch, AbortSignal, console, CSS: { escape: value => value },
    document: { querySelector: () => null, createElement: () => ({ dataset: {} }), head: { append() {} } },
  })
  const plugin = entry.factory(name => {
    if (!(name in runtime)) throw new Error(`Unexpected module ${name}`)
    return name === 'react' ? { ...React, useState: initial => [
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
    slots: { inject: (_name, factory) => factory(), register: (options, component) => { registrations.set(options.name, { ...options, component }) } },
    sessions: { async refresh() { refreshes++; await harness.refresh?.() },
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
  const name = registrations.get('sidebar.brand.name')
  return { registrations, opened, started, notices, nativeOptions, modelDirectories, originalDirectoryFor, uiWorkspace, originalRestoreBlank, originalStartSession,
    dispose: () => { for (const effect of effects.reverse()) effect() }, refreshes: () => refreshes,
    start: name.inject().onStart,
    renderName: () => name.component({ ...hooks, ...name.inject() }),
    renderMark: () => registrations.get('sidebar.brand.mark').component({ size: 16 }),
    renderSettings: (sessionId = 'a') => {
      const settings = registrations.get('conversation.input.left')
      return settings.component({ ...hooks, ...settings.inject?.(), sessionId })
    },
    renderPreset: (sessionId = 'a') => registrations.get('conversation.session.header.actions').component({ ...hooks, sessionId }),
  }
}

test('brand mark and name replace the shell fallbacks through the public brand seats', async () => {
  const h = await load()
  assert.deepEqual([...h.registrations.keys()], ['sidebar.brand.mark', 'sidebar.brand.name', 'conversation.session.header.actions', 'conversation.input.left', 'sidebar.footer.action'])
  assert.equal(h.renderMark().props.src, '/api/pshermes/hermes/brand.svg')
  assert.deepEqual(h.renderMark().props.width, 16)
})

test('the collapsed rail offers the same switcher, because the brand row unmounts', async () => {
  const h = await load()
  const rail = h.registrations.get('sidebar.footer.action').component
  assert.equal(rail({ wide: true }), null)
  const collapsed = rail({ wide: false })
  assert.deepEqual(collapsed.props.rail, true)
  assert.deepEqual(collapsed.type, h.registrations.get('sidebar.brand.name').component)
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
  assert.match(nativeTrigger.props['aria-label'], /現在のモード: deepseek harness/)
  assert.equal(nativeTrigger.props.children[0].type, 'BrandWordmark')
  assert.equal(nativeTrigger.props.children[0].props.includeMark, false)
  const blank = await load()
  assert.equal(blank.renderName().props.anchor.props.children[0].props.src, '/api/pshermes/wordmark.svg')
  assert.match(blank.renderName().props.anchor.props['aria-label'], /新しい会話を開始/)
})

test('read-only Hermes settings and friendly preset label never alter native dsh controls', async () => {
  const sessions = { a: { projectionValues: { agentPreset: 'pshermes-hermes-owned' } } }
  const h = await load({ sessions, settings: { status: 'ready', model: 'native-model', yolo: true, approvalMode: 'off', observedAt: 0 } })
  const settings = h.renderSettings()
  assert.equal(settings.props.children[1].props.children, 'モデル: native-model')
  assert.match(settings.props.children[2].props.children, /YOLO（承認省略）/)
  assert.match(settings.props.children[0].props.children, /\[data-conversation-session="a"\]/)
  assert.match(settings.props.children[0].props.children, /conversation.input.model/)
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

test('Pi joins the model-first and manual modes without changing routed wordmarks', async () => {
  const h = await load({ sessions: {
    a: { id: 'session-pshermes-model-a', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'pshermes-hermes-owned' } },
  } })
  const menu = h.renderName().props
  assert.deepEqual(Array.from(menu.items.filter(item => item.type !== 'label'), item => item.id), ['pshermes', 'hermes', 'dsh', 'pi'])
  assert.equal(menu.items.find(item => item.id === 'pshermes').label, 'pshermes')
  assert.match(menu.anchor.props['aria-label'], /現在のモード: pshermes/)
  assert.equal(menu.anchor.props.children[0].props.src, '/api/pshermes/wordmark.svg')
})

test('pshermes starts with the native default selection, without a bespoke model menu', async () => {
  const requests = []
  const h = await load({}, async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) })
    return Response.json({ sessionId: 'session-pshermes-model-new' }, { status: 201 })
  })
  await h.start('pshermes', 'workspace-a')
  assert.deepEqual(requests, [{ url: '/api/pshermes/sessions', body: { workspaceId: 'workspace-a', model: 'chosen-model' } }])
  assert.deepEqual(h.opened, ['session-pshermes-model-new'])
  await assert.rejects(h.start('unknown'), /会話モード/)
  assert.equal(requests.length, 1)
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

test('native ModelDirectory is adapted only for pshermes; catalog, actions and teardown stay session-scoped', async () => {
  const id = 'session-pshermes-model-native'
  const calls = []
  const catalog = {
    load: async () => {}, reasoningFor: () => ({ defaultEffort: 'medium' }),
    store: { getSnapshot: () => ({ status: 'ready', value: { default: { model: 'native', provider: 'p' }, groups: [
      { id: 'p', name: 'Native', models: [{ id: 'native', name: 'Native model' }] },
    ], failures: [] } }) },
  }
  const nativeSelections = []
  const wire = { selectModel: async selection => { nativeSelections.push(selection); return { ok: true, value: {} } } }
  const projected = { getSnapshot: () => ({ next: { model: 'native', provider: 'p' } }) }
  const directory = { catalog, sessions: wire, projected,
    store: { update() {} }, async load() { await this.catalog.load() },
  }
  const manual = { catalog, sessions: wire, projected }
  const reasoning = { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] }
  const routes = [{ model: 'native', harness: 'dsh', provider: 'p' }, { model: 'solar', harness: 'hermes', provider: 'nous', reasoning }]
  const h = await load({ directories: { [id]: directory, manual }, workspaces: [{ workspaceId: 'work', sessionIds: [id] }] }, async (url, options) => {
    calls.push({ url, body: options?.body && JSON.parse(options.body) })
    return Response.json(url === '/api/pshermes/models' ? { models: routes } : { sessionId: 'session-pshermes-model-next' })
  })
  assert.equal(h.modelDirectories.directoryFor('manual'), manual)
  assert.equal(manual.sessions, wire)
  assert.equal(h.modelDirectories.directoryFor(id), directory, 'reuse the real directory, not a replacement selector')
  await directory.catalog.load()
  const groups = directory.catalog.store.getSnapshot().value.groups
  assert.deepEqual(Array.from(groups, group => group.id), ['p', 'nous'])
  assert.equal(catalog.store.getSnapshot().value.groups.length, 1, 'do not change the native global catalog')
  assert.equal(directory.catalog.reasoningFor({ model: 'solar', provider: 'nous' }).efforts[0].id, 'low')
  assert.equal(groups[1].models[0].reasoning.efforts[1].id, 'high')
  assert.equal((await directory.sessions.selectModel({ model: 'native', provider: 'p', reasoningEffort: 'high', sessionId: id })).ok, true)
  assert.equal(nativeSelections.length, 1)
  assert.equal(nativeSelections[0].reasoningEffort, 'high')
  assert.deepEqual(h.opened, [], 'effort-only changes must not open a new conversation')
  assert.equal((await directory.sessions.selectModel({ model: 'solar', provider: 'nous', sessionId: id })).ok, true)
  // The resolved harness travels with the model so a model with several routes keeps its own.
  assert.deepEqual(calls.at(-1), { url: '/api/pshermes/sessions', body: { model: 'solar', harness: 'hermes', workspaceId: 'work' } })
  assert.deepEqual(h.opened, ['session-pshermes-model-next'])
  const before = calls.length
  // A model outside the routing table stays a native selection, so the ordinary dsh
  // picker keeps working; it must not create a pshermes session.
  assert.equal((await directory.sessions.selectModel({ model: 'unmapped', provider: 'p' })).ok, true)
  assert.equal((await directory.sessions.selectModel({ model: 'solar', provider: 'wrong' })).ok, true)
  assert.equal(calls.length, before)
  assert.equal(nativeSelections.length, 3, 'both unmatched selections reached the native selector')
  h.dispose()
  assert.equal(h.modelDirectories.directoryFor, h.originalDirectoryFor)
  assert.equal(directory.catalog, catalog)
  assert.equal(directory.sessions, wire)
  assert.equal(directory.projected, projected)
})

test('the standard selector on a routed Hermes view uses its own native/selected model, not the dsh default', async () => {
  const id = 'session-pshermes-model-hermes'
  const directory = {
    catalog: { load: async () => {}, reasoningFor: () => undefined,
      store: { getSnapshot: () => ({ status: 'ready', value: { default: { model: 'wrong', provider: 'dsh' }, groups: [] } }) } },
    projected: { getSnapshot: () => ({ next: null }) }, sessions: {},
    store: { update() {} }, async load() { await this.catalog.load() },
  }
  let failEffort = false
  const h = await load({ directories: { [id]: directory }, sessions: { [id]: { projectionValues: { agentPreset: 'pshermes-hermes-owned' } } } },
    async url => url === '/api/pshermes/hermes/reasoning' && failEffort
      ? Response.json({ error: 'Effort unavailable' }, { status: 503 })
      : Response.json(url === '/api/pshermes/models'
        ? { models: [{ model: 'solar', harness: 'hermes', provider: 'nous', reasoning: { efforts: [{ id: 'high', name: 'High' }] } }] }
        : url === '/api/pshermes/hermes/reasoning' ? { reasoningEffort: 'high' }
        : { status: 'not-started', selectedModel: 'solar', selectedReasoningEffort: 'high' }))
  h.modelDirectories.directoryFor(id)
  await directory.catalog.load()
  assert.equal(directory.projected.getSnapshot().next.model, 'solar')
  assert.equal(directory.projected.getSnapshot().next.provider, 'nous')
  assert.equal(directory.projected.getSnapshot().next.reasoningEffort, 'high')
  assert.equal((await directory.sessions.selectModel({ sessionId: id, model: 'solar', provider: 'nous', reasoningEffort: 'high' })).ok, true)
  assert.deepEqual(h.opened, [], 'Hermes effort-only selection retains its conversation')
  assert.equal((await directory.sessions.selectModel({ sessionId: id, model: 'solar', provider: 'nous' })).ok, true, 'Default remains selectable')
  failEffort = true
  assert.equal((await directory.sessions.selectModel({ sessionId: id, model: 'solar', provider: 'nous', reasoningEffort: 'high' })).ok, false)
  assert.equal(directory.projected.getSnapshot().next.reasoningEffort, 'high', 'failure must not invent a new selected effort')
  assert.deepEqual(h.opened, [])
  h.dispose()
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
  assert.match(routed.renderName().props.anchor.props['aria-label'], /モード: pshermes/)
  assert.equal(routed.renderPreset(routedId).props.children.at(-1), 'Pi')
  routed.dispose()
})

test('explicit Pi uses its eligible catalog and keeps Pi when choosing River DeepSeek', async () => {
  const id = 'session-pshermes-pi-manual'
  const calls = []
  const nativeCatalog = { load: async () => {}, reasoningFor() {}, store: { getSnapshot: () => ({ status: 'ready', value: {
    groups: [{ id: 'dsh-only', models: [{ id: 'unavailable' }] }], failures: [],
  } }) } }
  const directory = { catalog: nativeCatalog, projected: { getSnapshot: () => ({ next: null }) }, sessions: {},
    store: { update() {} }, async load() { await this.catalog.load() } }
  const models = ['glm', 'deepseek'].map(model => ({ model, harness: 'pi', provider: 'river', reasoning: { efforts: [{ id: 'off', name: 'Off' }] } }))
  const h = await load({ sessions: { [id]: { id, projectionValues: { agentPreset: 'pshermes-pi-owned' } } },
    directories: { [id]: directory }, workspaces: [{ workspaceId: 'work', sessionIds: [id] }] }, async (url, options) => {
    calls.push({ url, body: options?.body && JSON.parse(options.body) })
    return Response.json(url.endsWith('/models') ? { models } : url.includes('/settings?')
      ? { model: 'glm', reasoningEffort: 'off' } : { sessionId: 'session-pshermes-pi-deepseek' })
  })
  h.modelDirectories.directoryFor(id)
  await directory.catalog.load()
  assert(calls.some(call => call.url === '/api/pshermes/pi/models'), 'manual Pi must not use the global dsh routing catalog')
  assert.deepEqual(Array.from(directory.catalog.store.getSnapshot().value.groups, group => group.id), ['river'])
  assert.equal((await directory.sessions.selectModel({ model: 'deepseek', provider: 'river', reasoningEffort: 'off' })).ok, true)
  // The manual Pi endpoint is harness-specific and refuses a harness field.
  assert.deepEqual(calls.at(-1), { url: '/api/pshermes/pi/sessions', body: { model: 'deepseek', workspaceId: 'work', reasoningEffort: 'off' } })
  assert.deepEqual(h.opened, ['session-pshermes-pi-deepseek'])
  h.dispose()
})

test('native model-load and selection failures surface without opening or falling back', async () => {
  const id = 'session-pshermes-model-failed'
  const state = {}
  const directory = {
    catalog: { load: async () => {}, reasoningFor() {}, store: { getSnapshot: () => ({ value: null }) } },
    projected: { getSnapshot: () => ({ next: null }) }, sessions: {},
    store: { update: change => change(state) }, async load() { await this.catalog.load() },
  }
  const h = await load({ directories: { [id]: directory } }, async () => Response.json({}, { status: 503 }))
  h.modelDirectories.directoryFor(id)
  await assert.rejects(directory.load(), /モデル対応表/)
  assert.equal(state.status, 'error')
  assert.match(state.error, /モデル対応表/)
  assert.equal((await directory.sessions.selectModel({ model: 'unknown', provider: 'p' })).ok, false)
  assert.deepEqual(h.opened, [])
  assert.deepEqual(h.started, [])
  h.dispose()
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

test('New Session defaults to pshermes in the current workspace; explicit native actions and teardown remain intact', async () => {
  const requests = []
  const h = await load({ sessions: { current: { id: 'current', retainedBy: { mainView: 1 } } },
    workspaces: [{ workspaceId: 'work', sessionIds: ['current'] }],
  }, async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) })
    return Response.json({ sessionId: 'session-pshermes-model-new' }, { status: 201 })
  })
  await h.uiWorkspace.startSession()
  assert.deepEqual(requests, [{ url: '/api/pshermes/sessions', body: { model: 'chosen-model', workspaceId: 'work' } }])
  assert.deepEqual(h.opened, ['session-pshermes-model-new'])
  assert.deepEqual(h.started, [])
  h.uiWorkspace.startSession('explicit', { agentPreset: 'cordis', prompt: 'keep this draft' })
  assert.deepEqual(h.started, ['explicit'])
  assert.deepEqual(h.nativeOptions, [{ agentPreset: 'cordis', prompt: 'keep this draft' }])
  await h.uiWorkspace.startSession('clear-native', { clearPreviousDraft: true })
  assert.deepEqual(h.started, ['explicit', 'clear-native'])
  assert.deepEqual(h.nativeOptions[1], { clearPreviousDraft: true })
  assert.equal(requests.length, 1, 'explicit native draft clearing must not create a routed conversation')
  h.dispose()
  assert.equal(h.uiWorkspace.startSession, h.originalStartSession)
})

test('default-mode creation errors use the native notification instead of silently falling back to dsh', async () => {
  const h = await load({}, async () => Response.json({ error: 'Model is not mapped' }, { status: 400 }))
  await h.uiWorkspace.startSession('work')
  assert.deepEqual(h.opened, [])
  assert.deepEqual(h.started, [])
  assert.equal(h.notices[0].kind, 'createFailed')
  assert.match(h.notices[0].message, /not mapped/)
})

for (const mode of ['pshermes', 'hermes']) {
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

test('starting DeepSeek Harness delegates to the native new-session flow only', async () => {
  let requests = 0
  const h = await load({}, async () => { requests++; return Response.json({}) })
  await h.start('dsh', 'workspace-a')
  assert.equal(requests, 0)
  assert.deepEqual(h.started, ['workspace-a'])
  assert.deepEqual(h.opened, [])
})

test('a refused creation surfaces its error without opening or retrying', async () => {
  let requests = 0
  const h = await load({}, async () => { requests++; return Response.json({ error: 'Unavailable' }, { status: 503 }) })
  await assert.rejects(h.start('hermes'), /Unavailable/)
  assert.equal(requests, 1)
  assert.equal(h.refreshes(), 0)
  assert.deepEqual(h.opened, [])
})

test('a model routed to two harnesses of one provider stays distinguishable and keeps its harness', async () => {
  const id = 'session-pshermes-model-shared'
  const calls = []
  const catalog = {
    load: async () => {}, reasoningFor: () => ({ defaultEffort: 'medium' }),
    store: { getSnapshot: () => ({ status: 'ready', value: { default: { model: 'shared', provider: 'openai' }, groups: [
      { id: 'openai', name: 'openai', models: [{ id: 'shared', name: 'shared' }] },
    ], failures: [] } }) },
  }
  const directory = { catalog, sessions: { selectModel: async () => ({ ok: true, value: {} }) },
    projected: { getSnapshot: () => ({ next: null }) }, store: { update() {} }, async load() { await this.catalog.load() } }
  const reasoning = { efforts: [{ id: 'high', name: 'High' }] }
  const routes = [
    { model: 'shared', harness: 'dsh', provider: 'openai' },
    { model: 'shared', harness: 'pi', provider: 'openai', reasoning },
  ]
  const h = await load({ directories: { [id]: directory }, workspaces: [{ workspaceId: 'work', sessionIds: [id] }] },
    async (url, options) => {
      calls.push({ url, body: options?.body && JSON.parse(options.body) })
      return Response.json(url === '/api/pshermes/models' ? { models: routes } : { sessionId: 'session-pshermes-model-pi' })
    })
  h.modelDirectories.directoryFor(id)
  await directory.catalog.load()
  const groups = directory.catalog.store.getSnapshot().value.groups
  // One provider group cannot hold the same model twice, so the harness qualifies the group.
  // A dsh route keeps the identity a native dsh session reports; the routed one is qualified.
  assert.deepEqual(Array.from(groups, group => group.id), ['openai', 'openai#pi'])
  assert.equal((await directory.sessions.selectModel({ model: 'shared', provider: 'openai#pi', reasoningEffort: 'high' })).ok, true)
  assert.deepEqual(calls.at(-1), { url: '/api/pshermes/sessions',
    body: { model: 'shared', harness: 'pi', workspaceId: 'work', reasoningEffort: 'high' } })
  h.dispose()
})

test('a shared provider keeps one identity between the picker and an effort-only change', async () => {
  const id = 'session-pshermes-model-shared-hermes'
  const directory = {
    catalog: { load: async () => {}, reasoningFor: () => undefined,
      store: { getSnapshot: () => ({ status: 'ready', value: { default: { model: 'wrong', provider: 'dsh' }, groups: [] } }) } },
    projected: { getSnapshot: () => ({ next: null }) }, sessions: {},
    store: { update() {} }, async load() { await this.catalog.load() },
  }
  const calls = []
  const reasoning = { efforts: [{ id: 'high', name: 'High' }] }
  const h = await load({ directories: { [id]: directory }, sessions: { [id]: { projectionValues: { agentPreset: 'pshermes-hermes-owned' } } } },
    async (url, options) => {
      calls.push(url)
      return Response.json(url === '/api/pshermes/models'
        ? { models: [{ model: 'shared', harness: 'dsh', provider: 'openai' },
          { model: 'shared', harness: 'hermes', provider: 'openai', reasoning }] }
        : url === '/api/pshermes/hermes/reasoning' ? { reasoningEffort: 'high' }
        : { status: 'not-started', selectedModel: 'shared', selectedReasoningEffort: 'high' })
    })
  h.modelDirectories.directoryFor(id)
  await directory.catalog.load()
  // The projected selection must match the qualified group the picker hands back.
  assert.equal(directory.projected.getSnapshot().next.provider, 'openai#hermes')
  assert.equal((await directory.sessions.selectModel({ sessionId: id, model: 'shared', provider: 'openai#hermes', reasoningEffort: 'high' })).ok, true)
  assert(calls.includes('/api/pshermes/hermes/reasoning'), 'an effort change on the current model must not create a conversation')
  assert.deepEqual(h.opened, [])
  h.dispose()
})
