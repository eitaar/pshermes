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
  let refreshes = 0
  const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: value => { entry = value } } },
    fetch, AbortSignal, console,
    document: { querySelector: () => null, createElement: () => ({ dataset: {} }), head: { append() {} } },
  })
  const plugin = entry.factory(name => {
    if (!(name in runtime)) throw new Error(`Unexpected module ${name}`)
    return runtime[name]
  })
  plugin.apply({
    slots: { inject: (_name, factory) => factory(), register: (options, component) => { registrations.set(options.name, { ...options, component }) } },
    sessions: { async refresh() { refreshes++ } },
    uiWorkspace: {
      openSession: id => opened.push(id),
      startSession: (workspaceId) => started.push(workspaceId),
    },
  })
  const hooks = {
    useWorkspaces: selector => selector({ items: harness.workspaces ?? [] }),
    useSessions: selector => selector({ byId: harness.sessions ?? {} }),
  }
  const name = registrations.get('sidebar.brand.name')
  return { registrations, opened, started, refreshes: () => refreshes,
    start: name.inject().onStart,
    renderName: () => name.component({ ...hooks, ...name.inject() }),
    renderMark: () => registrations.get('sidebar.brand.mark').component({ size: 16 }),
  }
}

test('brand mark and name replace the shell fallbacks through the public brand seats', async () => {
  const h = await load()
  assert.deepEqual([...h.registrations.keys()], ['sidebar.brand.mark', 'sidebar.brand.name', 'sidebar.footer.action'])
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
  assert.match(hermesTrigger.props['aria-label'], /現在のハーネス: hermes/)
  const wordmark = hermesTrigger.props.children[0]
  assert.equal(wordmark.type, 'img')
  assert.equal(wordmark.props.src, '/api/pshermes/hermes/wordmark.svg')
  assert.equal(wordmark.props.height, 20)
  assert.equal(wordmark.props.alt, '')
  const native = await load({ sessions: {
    a: { id: 'a', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'standard' } },
  } })
  const nativeTrigger = native.renderName().props.anchor
  assert.match(nativeTrigger.props['aria-label'], /現在のハーネス: deepseek harness/)
  assert.equal(nativeTrigger.props.children[0].type, 'BrandWordmark')
  assert.equal(nativeTrigger.props.children[0].props.includeMark, false)
  const blank = await load()
  assert.equal(blank.renderName().props.anchor.props.children[0].type, 'BrandWordmark')
  assert.match(blank.renderName().props.anchor.props['aria-label'], /新しい会話を開始/)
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
