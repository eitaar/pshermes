import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { admissionHoldMessage, readPending, setPending } from '../src/pending-holds.js'
import { createConfigurationSnapshot } from '../src/configuration-snapshot.js'
import { createApplyEngine } from '../src/apply-engine.js'
import { BRAND_PATH, CREATE_PATH, OWNER_PRESET, installConversations } from '../src/conversations.js'

async function host({ saved = [], failMount = false, missing = [], readSettings = () => undefined, setReasoning, setModel, discard, compact, catalog = [],
  harness = 'hermes', defaultEntry, beforePublish, deleting = [], holdGate, getCatalog, getSessionCatalog, getDefaultEntry } = {}) {
  const routes = new Map()
  const views = new Map(saved)
  const published = []
  const mounted = []
  const mountedOptions = []
  const released = []
  const warnings = []
  const disposers = []
  const ctx = {
    pshermesSessions: { async publish(_owner, options) {
      published.push(options)
      await beforePublish?.(options)
      return { dispose: async () => released.push(options.sessionId) }
    } },
    sessionPersistence: { stat: async id => !missing.includes(id) },
    workspaceRegistry: { get: id => id === 'workspace-a' ? { path: '/workspace-a' } : undefined },
    connection: { fetch: { register(route) { routes.set(route.path, route); return async () => { routes.delete(route.path) } } } },
    effect: setup => { disposers.push(setup()) },
    logger: () => ({ error() {}, warn: (...args) => warnings.push(args) }),
  }
  const service = await installConversations(ctx, { sessionId: 'legacy', cwd: '/default' }, {
    mappings: { views: () => [...views], rememberView: async (id, value) => views.set(id, value), deletion: id => deleting.includes(id) },
    mount: async config => { if (failMount) throw new Error('mount refused'); mounted.push(config.sessionId); mountedOptions.push(config) },
    readSettings, setReasoning, setModel, discard, compact, harness, defaultEntry, catalog, holdGate, getCatalog, getSessionCatalog, getDefaultEntry,
  })
  const disposeAll = async () => { for (const dispose of disposers.reverse()) await dispose() }
  return { ctx, routes, service, views, published, mounted, mountedOptions, released, warnings, disposeAll,
    brand: () => routes.get(BRAND_PATH).fetch(new Request(`http://localhost${BRAND_PATH}`)),
    post: (value = {}, headers = { 'content-type': 'application/json' }) => routes.get(`/api/pshermes/${harness}/sessions`).fetch(
      new Request(`http://localhost/api/pshermes/${harness}/sessions`, { method: 'POST', headers, body: JSON.stringify(value) })),
  }
}

for (const harness of ['hermes', 'pi']) test(`${harness} creation refuses a credential hold without publishing or mounting`, async t => {
  const consulted = []
  const h = await host({ harness, holdGate: async name => {
    consulted.push(name)
    return admissionHoldMessage({ [harness]: 'credential' }, name)
  } })
  t.after(h.disposeAll)
  const response = await h.post()
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { error: 'キー変更の適用待ちです。ダッシュボードで適用してください' })
  assert.deepEqual(consulted, [harness])
  assert.equal(h.views.size, 0)
  assert.deepEqual(h.published, [])
  assert.deepEqual(h.mounted, [])
})

test('a Hermes hold does not block Pi creation', async t => {
  const h = await host({ harness: 'pi', holdGate: async harness => admissionHoldMessage({ hermes: 'credential' }, harness) })
  t.after(h.disposeAll)
  assert.equal((await h.post()).status, 201)
})

test('corrupt pending state refuses creation before side effects', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-conversation-hold-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeFile(join(directory, '.pshermes-pending.json'), '{')
  const h = await host({ holdGate: harness => readPending(directory).then(p => admissionHoldMessage(p.holds, harness)) })
  t.after(h.disposeAll)
  await assert.rejects(h.post(), /pending.*invalid JSON/)
  assert.equal(h.views.size, 0)
  assert.deepEqual(h.published, [])
  assert.deepEqual(h.mounted, [])
})

test('pending Pi deletion is not restored and its publication can be released exactly once', async () => {
  const h = await host({ harness: 'pi', saved: [['deleting', { cwd: '/work' }], ['retained', { cwd: '/work' }]], deleting: ['deleting'] })
  assert.deepEqual(h.mounted, ['retained'])
  await h.service.release('retained')
  await h.service.release('retained')
  assert.deepEqual(h.released, ['retained'])
})

test('owner create endpoint publishes two independent Hermes views without touching dsh', async () => {
  const h = await host()
  const route = h.routes.get(CREATE_PATH)
  assert.deepEqual(route.methods, ['POST'])
  assert.equal(route.requestBody, 'buffered')
  const first = await h.post({ workspaceId: 'workspace-a' })
  const second = await h.post({ workspaceId: 'workspace-a' })
  assert.equal(first.status, 201)
  const a = await first.json()
  const b = await second.json()
  assert.notEqual(a.sessionId, b.sessionId)
  assert.match(a.sessionId, /^session-pshermes-hermes-/)
  assert.deepEqual(h.mounted, [a.sessionId, b.sessionId])
  assert.ok(h.published.every(row => row.agentPreset === OWNER_PRESET && row.cwd === '/workspace-a'))
  assert.deepEqual([...h.views.keys()], [a.sessionId, b.sessionId])
  await h.disposeAll()
  assert.equal(h.routes.has(CREATE_PATH), false)
})

test('explicit Pi catalogs eligible models, validates selection and preserves Pi identity across restore', async () => {
  const catalog = [{ model: 'deepseek', provider: 'river', reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } },
    { model: 'glm', provider: 'river', reasoning: { efforts: [{ id: 'off' }] } }]
  const h = await host({ harness: 'pi', catalog, defaultEntry: { model: 'glm', provider: 'river' } })
  const catalogRoute = h.routes.get('/api/pshermes/pi/models')
  assert(catalogRoute, 'explicit Pi needs its own eligible catalog')
  const response_ = await catalogRoute.fetch()
  assert.equal(response_.headers.get('cache-control'), 'no-store')
  assert.deepEqual((await response_.json()).models.map(({ model, harness, provider }) => ({ model, harness, provider })), [
    { model: 'deepseek', harness: 'pi', provider: 'river' }, { model: 'glm', harness: 'pi', provider: 'river' },
  ])
  const post = body => h.routes.get('/api/pshermes/pi/sessions').fetch(new Request('http://localhost/api/pshermes/pi/sessions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  for (const body of [{ model: 'missing' }, { model: 'deepseek', reasoningEffort: 'max' }, { model: 'deepseek', provider: 'other' },
    { model: 'deepseek', harness: 'dsh' }, { reasoningEffort: 'high' }, { model: 'deepseek', workspaceId: 'missing' }]) {
    assert.equal((await post(body)).status, 400)
  }
  assert.equal(h.published.length, 0)
  assert.equal((await post({})).status, 201)
  assert.equal(h.mountedOptions[0].modelRoute.model, 'glm', 'configured Pi default must not become the first distributed model')
  const response = await post({ model: 'deepseek', reasoningEffort: 'high' })
  assert.equal(response.status, 201)
  const { sessionId } = await response.json()
  assert.match(sessionId, /^session-pshermes-pi-/)
  assert.deepEqual(h.views.get(sessionId).modelRoute, { model: 'deepseek', provider: 'river', reasoningEffort: 'high' })
  assert.equal(h.published.at(-1).agentPreset, 'pshermes-pi-owned')
  const restored = await host({ harness: 'pi', catalog, defaultEntry: { model: 'glm', provider: 'river' }, saved: [[sessionId, h.views.get(sessionId)]] })
  assert.deepEqual(restored.mountedOptions[0].modelRoute, h.views.get(sessionId).modelRoute)
  await restored.disposeAll(); await h.disposeAll()
})

test('the brand mark is served read-only from the package asset', async () => {
  const h = await host()
  assert.deepEqual(h.routes.get(BRAND_PATH).methods, ['GET', 'HEAD'])
  const response = await h.brand()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/svg+xml')
  assert.match(await response.text(), /^<\?xml[^>]*>\s*<svg/)
  await h.disposeAll()
})

test('the trimmed Hermes wordmark is served without an opaque white counter', async () => {
  const h = await host()
  const path = '/api/pshermes/hermes/wordmark.svg'
  const route = h.routes.get(path)
  assert.ok(route, 'wordmark route must exist')
  assert.deepEqual(route.methods, ['GET', 'HEAD'])
  const response = await route.fetch(new Request(`http://localhost${path}`))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/svg+xml')
  const svg = await response.text()
  assert.match(svg, /viewBox="0 40 300 70"/)
  assert.match(svg, /fill-rule="evenodd"/)
  assert.doesNotMatch(svg, /#ffffff|<script|<image|<foreignObject|href=/i)
  await h.disposeAll()
  assert.equal(h.routes.has(path), false)
})

test('settings are read-only, uncached and reject native/unknown selectors', async () => {
  const ids = []
  const h = await host({ readSettings: id => { ids.push(id); return id === 'owned' ? { status: 'not-started' } : undefined } })
  const path = '/api/pshermes/hermes/settings'
  const route = h.routes.get(path)
  assert.ok(route)
  assert.deepEqual(route.methods, ['GET'])
  for (const query of ['', '?sessionId=', '?sessionId=a&sessionId=b', '?sessionId=owned&key=full']) {
    assert.equal((await route.fetch(new Request(`http://localhost${path}${query}`))).status, 400)
  }
  assert.deepEqual(ids, [])
  assert.equal((await route.fetch(new Request(`http://localhost${path}?sessionId=native`))).status, 404)
  const response = await route.fetch(new Request(`http://localhost${path}?sessionId=owned`))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { status: 'not-started' })
  await h.disposeAll()
  assert.equal(h.routes.has(path), false)
})

test('reasoning writes accept only configured levels on an owned Hermes view, never global/native selectors', async () => {
  const calls = []
  const h = await host({ saved: [['owned', { cwd: '/work', modelRoute: { model: 'solar', provider: 'nous' } }]],
    catalog: [{ model: 'solar', provider: 'nous', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }],
    setReasoning: async (id, effort) => { calls.push([id, effort]); return { reasoningEffort: effort } },
  })
  const route = h.routes.get('/api/pshermes/hermes/reasoning')
  assert.ok(route)
  const post = body => route.fetch(new Request('http://localhost/api/pshermes/hermes/reasoning', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  for (const body of [null, [], { sessionId: 'native', reasoningEffort: 'high' }, { sessionId: 'owned', reasoningEffort: 'max' },
    { sessionId: 'owned', reasoningEffort: 'show' }, { sessionId: 'owned', reasoningEffort: 'high', scope: 'global' }]) {
    assert.equal((await post(body)).status, 400)
  }
  assert.deepEqual(calls, [])
  const response = await post({ sessionId: 'owned', reasoningEffort: 'high' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { reasoningEffort: 'high' })
  assert.deepEqual(calls, [['owned', 'high']])
  await h.disposeAll()
  assert.equal(h.routes.has('/api/pshermes/hermes/reasoning'), false)
})

test('discard is owner-only, requires an unknown-outcome view and never resends', async () => {
  const discarded = []
  const h = await host({ saved: [['owned', { cwd: '/work' }]],
    discard: async id => {
      if (id === 'stale') throw new Error('No unknown-outcome Hermes turn to discard')
      discarded.push(id); return { discarded: true }
    },
  })
  const route = h.routes.get('/api/pshermes/hermes/discard')
  assert.deepEqual(route.methods, ['POST'])
  const post = body => route.fetch(new Request('http://localhost/api/pshermes/hermes/discard', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  for (const body of [null, [], {}, { sessionId: 'owned', resend: true }, { sessionId: '' }, { sessionId: 'native' }]) {
    assert.ok([400, 404].includes((await post(body)).status))
  }
  assert.deepEqual(discarded, [])
  const response = await post({ sessionId: 'owned' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { discarded: true })
  assert.deepEqual(discarded, ['owned'])
  await h.disposeAll()
  assert.equal(h.routes.has('/api/pshermes/hermes/discard'), false)
})

test('compaction is owner-only and answers a refusal without changing the view', async () => {
  const compacted = []
  const h = await host({ saved: [['owned', { cwd: '/work' }]],
    compact: async id => {
      if (id === 'stale') throw new Error('Hermes has an unknown-outcome turn; recovery required before compaction')
      compacted.push(id); return { compacted: true }
    },
  })
  const route = h.routes.get('/api/pshermes/hermes/compact')
  assert.deepEqual(route.methods, ['POST'])
  const post = body => route.fetch(new Request('http://localhost/api/pshermes/hermes/compact', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  for (const body of [null, [], {}, { sessionId: 'owned', replay: true }, { sessionId: '' }, { sessionId: 'native' }]) {
    assert.ok([400, 404].includes((await post(body)).status))
  }
  assert.deepEqual(compacted, [], 'a malformed request never reaches a harness')
  const response = await post({ sessionId: 'owned' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { compacted: true })
  assert.deepEqual(compacted, ['owned'])
  await h.disposeAll()
  assert.equal(h.routes.has('/api/pshermes/hermes/compact'), false)
})

test('settings failures return unavailable without exposing backend details', async () => {
  const h = await host({ readSettings: () => { throw new Error('secret') } })
  const response = await h.routes.get('/api/pshermes/hermes/settings').fetch(new Request('http://localhost/api/pshermes/hermes/settings?sessionId=owned'))
  assert.equal(response.status, 503)
  assert.doesNotMatch(await response.text(), /secret/)
})

test('restore reopens indexed Hermes views, not deleted logs or ordinary sessions', async () => {
  const h = await host({ saved: [['hermes-a', { cwd: '/a' }], ['deleted', { cwd: '/gone' }]], missing: ['deleted'] })
  assert.deepEqual(h.mounted, ['hermes-a'])
  assert.deepEqual(h.published, [{ sessionId: 'hermes-a', cwd: '/a', agentPreset: OWNER_PRESET }])
})

test('a missing restored workspace keeps other views, branding and JSON settings available', async () => {
  for (const harness of ['hermes', 'pi']) {
    const saved = [['healthy-before', { cwd: '/before' }], ['unavailable', { cwd: '/gone' }], ['healthy-after', { cwd: '/after' }]]
    const h = await host({ saved, harness,
      beforePublish: ({ sessionId }) => {
        if (sessionId === 'unavailable') throw Object.assign(new Error('workspace directory is missing'), { code: 'ENOENT', syscall: 'realpath' })
      },
      readSettings: id => id.startsWith('healthy-') ? { status: 'not-started' } : undefined,
    })
    try {
      assert.deepEqual(h.mounted, ['healthy-before', 'healthy-after'])
      assert.deepEqual([...h.views], saved, 'unavailable history must stay indexed without rebinding')
      assert.equal(h.warnings.length, 1)
      assert.ok(h.warnings[0].includes('unavailable'))
      const path = `/api/pshermes/${harness}/settings`
      const route = h.routes.get(path)
      const healthy = await route.fetch(new Request(`http://localhost${path}?sessionId=healthy-after`))
      assert.equal(healthy.status, 200)
      assert.deepEqual(await healthy.json(), { status: 'not-started' })
      const unavailable = await route.fetch(new Request(`http://localhost${path}?sessionId=unavailable`))
      assert.equal(unavailable.status, 404)
      assert.deepEqual(await unavailable.json(), { error: `${harness} view is not available` })
      if (harness === 'hermes') {
        const brand = await h.routes.get('/api/pshermes/wordmark.svg').fetch()
        assert.equal(brand.status, 200)
        assert.match(await brand.text(), /<title>pshermes<\/title>/)
      }
    } finally { await h.disposeAll() }
  }
})

test('unexpected restoration failures are not treated as a missing workspace', async () => {
  for (const failure of [new Error('mount refused'), Object.assign(new Error('access denied'), { code: 'EACCES', syscall: 'realpath' }),
    Object.assign(new Error('log missing'), { code: 'ENOENT', syscall: 'open' })]) {
    await assert.rejects(host({ saved: [['owned', { cwd: '/work' }]], beforePublish: () => { throw failure } }),
      error => error === failure)
  }
})

test('model-driven Hermes views persist the selected model route across restore', async () => {
  const modelRoute = { model: 'chosen', provider: 'provider' }
  const h = await host()
  const created = await h.service.create('workspace-a', modelRoute)
  assert.match(created.sessionId, /^session-pshermes-model-/)
  assert.deepEqual(h.views.get(created.sessionId), { cwd: '/workspace-a', modelRoute })
  assert.deepEqual(h.mountedOptions[0].modelRoute, modelRoute)
  const restored = await host({ saved: [...h.views] })
  assert.deepEqual(restored.mountedOptions[0].modelRoute, modelRoute)
  await h.disposeAll()
  await restored.disposeAll()
})

test('the pshermes wordmark is self-contained vector geometry, not a font-dependent text element', async () => {
  const h = await host()
  const path = '/api/pshermes/wordmark.svg'
  const response = await h.routes.get(path).fetch(new Request(`http://localhost${path}`))
  assert.equal(response.status, 200)
  const svg = await response.text()
  assert.match(svg, /<title>pshermes<\/title>/)
  assert.match(svg, /<path /)
  assert.doesNotMatch(svg, /<text|<script|<image|<foreignObject|href=/i)
  await h.disposeAll()
})

test('create rejects untrusted selectors and malformed input before publication', async () => {
  const h = await host()
  for (const input of [null, [], { workspaceId: 4 }, { workspaceId: '' }, { workspaceId: 'unknown' }, { sessionId: 'native' }, { cwd: '/elsewhere' }]) {
    assert.equal((await h.post(input)).status, 400)
  }
  assert.equal((await h.post({}, {})).status, 415)
  const malformed = await h.routes.get(CREATE_PATH).fetch(new Request('http://localhost' + CREATE_PATH,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' }))
  assert.equal(malformed.status, 400)
  assert.deepEqual(h.published, [])
  assert.equal(h.views.size, 0)
})

test('a failed Agent mount releases its view and does not retry or run a native fallback', async () => {
  const h = await host({ failMount: true })
  const response = await h.post()
  assert.equal(response.status, 503)
  assert.equal(h.published.length, 1)
  assert.deepEqual(h.released, [h.published[0].sessionId])
  assert.deepEqual(h.mounted, [])
})

test('a wire model reachable through two providers keeps the configured provider and refuses an ambiguous pick', async () => {
  const catalog = [
    { model: 'shared', provider: 'first', reasoning: { efforts: [{ id: 'off' }] } },
    { model: 'shared', provider: 'second', reasoning: { efforts: [{ id: 'off' }] } },
  ]
  const h = await host({ catalog, defaultEntry: { model: 'shared', provider: 'second' } })
  // The configured default carries its provider; the first catalog entry must not decide.
  assert.equal((await h.post({})).status, 201)
  assert.deepEqual(h.mountedOptions[0].modelRoute, { model: 'shared', provider: 'second', reasoningEffort: 'off' })
  // Without a provider an ambiguous model is refused rather than silently resolving to the first.
  assert.equal((await h.post({ model: 'shared' })).status, 400)
  assert.equal((await h.post({ model: 'shared', provider: 'first' })).status, 201)
  assert.deepEqual(h.mountedOptions.at(-1).modelRoute, { model: 'shared', provider: 'first' })
})

test('a model change on an owned view is routed to the harness and never creates a session', async () => {
  const calls = []
  const h = await host({
    saved: [['owned', { cwd: '/work', modelRoute: { model: 'solar', provider: 'nous', reasoningEffort: 'low' } }]],
    catalog: [{ model: 'solar', provider: 'nous', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } },
      { model: 'luna', provider: 'nous', reasoning: { efforts: [{ id: 'high' }] } },
      { model: 'twin', provider: 'a', reasoning: { efforts: [{ id: 'low' }] } },
      { model: 'twin', provider: 'b', reasoning: { efforts: [{ id: 'low' }] } }],
    setModel: async (id, selection) => { calls.push([id, selection]); return { model: selection.model, provider: selection.provider } },
  })
  const route = h.routes.get('/api/pshermes/hermes/model')
  const post = body => route.fetch(new Request('http://localhost/api/pshermes/hermes/model', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  for (const body of [null, [], { model: 'luna' },
    { sessionId: 'owned', model: 'luna', scope: 'global' }, { sessionId: 'owned', model: 'missing' },
    { sessionId: 'owned', model: 'twin' }, { sessionId: 'owned', model: 'luna', reasoningEffort: 'low' },
    { sessionId: 'owned', model: 'luna', confirmExpensive: 'yes' }]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body))
  }
  for (const body of [{ sessionId: 'unknown', model: 'luna' }, { sessionId: 'native', model: 'luna' }]) {
    assert.equal((await post(body)).status, 404, 'an unknown view is never created')
  }
  assert.deepEqual(calls, [], 'no refusal reaches the harness')
  const mountedBefore = [...h.mounted]
  const publishedBefore = h.published.length
  const response = await post({ sessionId: 'owned', model: 'luna', provider: 'nous', reasoningEffort: 'high' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { selected: { model: 'luna', provider: 'nous' } })
  assert.deepEqual(calls, [['owned', { model: 'luna', provider: 'nous', efforts: ['high'], reasoningEffort: 'high', confirmExpensive: false }]])
  assert.deepEqual(h.mounted, mountedBefore, 'a model change never mounts a view')
  assert.equal(h.published.length, publishedBefore, 'a model change never publishes a session')
})

test('the Pi picker refreshes its own child and validates a switch against that child without refreshing again', async t => {
  const a = { provider: 'pshermes', model: 'fixture/a', reasoning: { efforts: [{ id: 'off' }] } }
  const b = { ...a, model: 'fixture/b' }
  const refreshed = [], switched = []
  const h = await host({ harness: 'pi', catalog: [a], saved: ['left', 'right'].map(id => [id, { cwd: '/work', modelRoute: a }]),
    getSessionCatalog: async (id, refresh) => { if (refresh) refreshed.push(id); return id === 'left' ? [a, b] : [a] },
    setModel: async (id, selection) => { switched.push(id); return selection },
  })
  t.after(h.disposeAll)
  const get = id => h.routes.get('/api/pshermes/pi/models').fetch(new Request(`http://localhost/models?sessionId=${id}`))
  const select = id => h.routes.get('/api/pshermes/pi/model').fetch(new Request('http://localhost/model', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: id, model: b.model, provider: b.provider }),
  }))
  assert.deepEqual((await (await get('left')).json()).models.map(row => row.model), ['fixture/a', 'fixture/b'])
  assert.equal((await get('unknown')).status, 404)
  assert.equal((await select('right')).status, 400)
  assert.equal((await select('left')).status, 200)
  assert.deepEqual(refreshed, ['left'])
  assert.deepEqual(switched, ['left'])
})

test('the Hermes picker serves a provider-scoped live catalog to every owned view', async t => {
  const a = { provider: 'pshermes', model: 'fixture/a', reasoning: { efforts: [{ id: 'none' }] } }
  const b = { ...a, model: 'plan@registration/gpt-6.1-sol', displayName: 'openai/gpt-6.1-sol' }
  const served = []
  const h = await host({ harness: 'hermes', catalog: [a], saved: [['left', { cwd: '/work', modelRoute: a }]],
    getSessionCatalog: async (id, refresh) => { served.push([id, refresh]); return refresh ? [a, b] : [a, b] },
    setModel: async (_id, selection) => selection,
  })
  t.after(h.disposeAll)
  const bare = await h.routes.get('/api/pshermes/hermes/models').fetch(new Request('http://localhost/models'))
  assert.deepEqual((await bare.json()).models.map(row => row.model), ['fixture/a'], 'a sessionless caller still reads the applied listing')
  const list = await h.routes.get('/api/pshermes/hermes/models').fetch(new Request('http://localhost/models?sessionId=left'))
  assert.deepEqual((await list.json()).models.map(row => [row.model, row.name]), [[a.model, undefined], [b.model, b.displayName]])
  const select = await h.routes.get('/api/pshermes/hermes/model').fetch(new Request('http://localhost/model', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'left', model: b.model, provider: b.provider }),
  }))
  assert.equal(select.status, 200, 'a live model is selectable against the session catalog')
})

test('a grouped Hermes model stays selected in the picker and accepts a configured effort', async t => {
  const model = 'fixture/deepseek-v4.1-flash'
  const nativeProvider = 'custom:pshermes-chat'
  const provider = 'custom:pshermes-chat-fixture'
  const catalog = [{ model, provider, nativeProvider, reasoning: { efforts: [{ id: 'high' }] } }]
  const calls = []
  const h = await host({ catalog, saved: [['left', { cwd: '/work', modelRoute: { model, provider: nativeProvider } }]],
    setModel: async (_id, selection) => { calls.push(selection.provider); return { model, provider: selection.provider } },
    setReasoning: async (id, effort, levels) => { calls.push([id, effort, levels]); return { reasoningEffort: effort } },
  })
  t.after(h.disposeAll)
  const post = (path, body) => h.routes.get(`/api/pshermes/hermes/${path}`).fetch(new Request(`http://localhost/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'left', ...body }),
  }))
  const selected = await post('model', { model, provider })
  const effort = await post('reasoning', { reasoningEffort: 'high' })
  assert.equal(selected.status, 200)
  assert.deepEqual(await selected.json(), { selected: { model, provider } })
  assert.equal(effort.status, 200)
  assert.deepEqual(await effort.json(), { reasoningEffort: 'high' })
  assert.deepEqual(calls, [nativeProvider, ['left', 'high', ['high']]])
})

test('a model change reports busy, unconfirmed and unverified harness answers distinctly', async () => {
  const answers = [
    [{ code: 'pshermes/model-confirm', message: 'This model is expensive' }, 409, /expensive/],
    [new Error('Hermes is disposed or busy running a turn'), 409, /busy/],
    [new Error('Hermes turn outcome is unknown; reconciliation required'), 409, /reconciliation/],
    [new Error('Hermes model change was not confirmed'), 503, /keeps its native model/],
  ]
  for (const [failure, status, pattern] of answers) {
    const h = await host({
      saved: [['owned', { cwd: '/work', modelRoute: { model: 'solar', provider: 'nous' } }]],
      catalog: [{ model: 'luna', provider: 'nous', reasoning: { efforts: [{ id: 'high' }] } }],
      setModel: async () => { throw failure },
    })
    const response = await h.routes.get('/api/pshermes/hermes/model').fetch(new Request('http://localhost/api/pshermes/hermes/model', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'owned', model: 'luna', provider: 'nous' }) }))
    assert.equal(response.status, status)
    assert.match((await response.json()).error, pattern)
  }
})

// Exercise installed routes across publication and the real generation-checked hold release.
async function appliedCatalog(t, harness, { failed = false, kind = 'model', concurrentEdit = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-active-catalog-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const configuration = model => ({
    entries: Object.fromEntries(['hermes', 'pi', 'dsh'].map(name => [name,
      [{ id: model, model, provider: 'river', reasoning: { high: 'high' } }]])),
    registry: { providers: {}, defaults: { hermes: model, pi: model, dsh: model }, runtimes: { pi: {} } },
    environments: { hermes: {}, pi: {} },
    writes: [{ file: join(directory, 'dsh.yml'), content: model }],
  })
  const snapshot = createConfigurationSnapshot(configuration('old'))
  const fresh = configuration('new')
  const h = await host({ harness, setModel: async (_id, selection) => selection,
    catalog: snapshot.current.catalogFor(harness), defaultEntry: snapshot.current.defaultEntryFor(harness),
    getCatalog: () => snapshot.activeFor(harness).catalogFor(harness),
    getDefaultEntry: () => snapshot.activeFor(harness).defaultEntryFor(harness),
    holdGate: name => readPending(directory).then(p => admissionHoldMessage(p.holds, name)),
  })
  t.after(h.disposeAll)
  const engine = createApplyEngine({ directory, snapshot, deps: {
    isIdle: async () => true, prepare: async () => fresh, publish: async () => {},
    restartHermesBackend: async () => {
      if (concurrentEdit) for (const name of ['hermes', 'pi']) await setPending(directory, name, kind)
      return { ok: !failed }
    },
  } })
  const models = async () => (await (await h.routes.get(`/api/pshermes/${harness}/models`).fetch()).json()).models.map(e => e.model)
  const apply = async () => {
    for (const name of ['hermes', 'pi', 'dsh']) await setPending(directory, name, kind)
    return engine.requestApply()
  }
  const verify = async () => { if (harness === 'pi') await engine.piSpawnVerified(engine.piGeneration) }
  return { ...h, snapshot, fresh, engine, models, apply, verify, directory }
}

for (const harness of ['hermes', 'pi']) {
  test(`${harness} installed models list adopts only the verified apply without reinstall`, async t => {
    const h = await appliedCatalog(t, harness)
    assert.deepEqual(await h.models(), ['old'])
    await h.apply()
    if (harness === 'pi') assert.deepEqual(await h.models(), ['old'], 'publication alone is not activation')
    await h.verify()
    assert.deepEqual(await h.models(), ['new'])
  })
  test(`${harness} verified new model is selectable and is the new conversation default`, async t => {
    const h = await appliedCatalog(t, harness)
    await h.apply()
    await h.verify()
    assert.equal((await h.post({ model: 'new', provider: 'river' })).status, 201)
    assert.equal(h.mountedOptions.at(-1).modelRoute.model, 'new')
    assert.equal((await h.post()).status, 201)
    assert.deepEqual(h.mountedOptions.at(-1).modelRoute, { model: 'new', provider: 'river', reasoningEffort: 'high' })
  })
  test(`${harness} verified withdrawal removes both listing and selection`, async t => {
    const h = await appliedCatalog(t, harness)
    await h.apply()
    await h.verify()
    assert.equal((await h.post({ model: 'old' })).status, 400)
    assert.deepEqual(await h.models(), ['new'])
    assert.equal(h.mountedOptions.length, 0)
  })
  for (const kind of ['model', 'credential']) test(`${harness} ${kind} hold hides staged entries until its verified clear`, async t => {
    const h = await appliedCatalog(t, harness, { kind, concurrentEdit: true })
    const result = await h.apply()
    assert.equal(result.perRuntime.hermes, 'applied-hold-remains')
    await h.verify()
    assert.deepEqual(await h.models(), ['old'])
    assert.equal((await h.post({ model: 'new' })).status, 400)
    assert.equal((await h.post()).status, 409)
    // Even the internal default route remains on the Active configuration while held.
    await h.service.create()
    assert.equal(h.mountedOptions.at(-1).modelRoute.model, 'old')
    const retry = createApplyEngine({ directory: h.directory, snapshot: h.snapshot, deps: {
      isIdle: async () => true, prepare: async () => h.fresh, publish: async () => {},
      restartHermesBackend: async () => ({ ok: true }),
    } })
    await retry.requestApply()
    if (harness === 'pi') await retry.piSpawnVerified(retry.piGeneration)
    assert.deepEqual(await h.models(), ['new'])
    assert.equal((await h.post({ model: 'new' })).status, 201)
  })
}

test('failed Hermes and Host-bound dsh never expose staged entries', async t => {
  const h = await appliedCatalog(t, 'hermes', { failed: true })
  const result = await h.apply()
  assert.equal(result.perRuntime.hermes, 'failed')
  assert.equal(result.perRuntime.dsh, 'pending-host-restart')
  assert.deepEqual(await h.models(), ['old'])
  assert.equal((await h.post({ model: 'new' })).status, 400)
  for (const harness of ['hermes', 'pi', 'dsh']) {
    assert.equal(h.snapshot.activeFor(harness).defaultEntryFor(harness).model, 'old')
    assert.deepEqual(h.snapshot.activeFor(harness).catalogFor(harness).map(e => e.model), ['old'])
  }
})

test('legacy conversations without registry or holdGate keep the native default and empty catalog', async t => {
  const snapshot = createConfigurationSnapshot(undefined)
  const h = await host({
    getCatalog: () => snapshot.activeFor('hermes').catalogFor('hermes'),
    getDefaultEntry: () => snapshot.activeFor('hermes').defaultEntryFor('hermes'),
  })
  t.after(h.disposeAll)
  assert.deepEqual(await (await h.routes.get('/api/pshermes/hermes/models').fetch()).json(), { models: [] })
  assert.equal((await h.post()).status, 201)
  assert.equal(h.mountedOptions.at(-1).modelRoute, undefined)
  assert.equal((await h.post({ model: 'unconfigured' })).status, 400)
})

for (const harness of ['hermes', 'pi']) test(`${harness} defaultRoute follows verified configuration without reinstall`, async t => {
  const h = await appliedCatalog(t, harness)
  await h.apply()
  await h.verify()
  assert.equal((await h.post()).status, 201)
  assert.deepEqual(h.mountedOptions.at(-1).modelRoute, { model: 'new', provider: 'river', reasoningEffort: 'high' })
})

for (const harness of ['hermes', 'pi']) test(`${harness} model switch resolves the Active catalog, including withdrawals`, async t => {
  const h = await appliedCatalog(t, harness)
  const { sessionId } = await (await h.post()).json()
  const select = model => h.routes.get(`/api/pshermes/${harness}/model`).fetch(new Request(`http://localhost/api/pshermes/${harness}/model`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, model }),
  }))
  assert.equal((await select('new')).status, 400)
  await h.apply()
  if (harness === 'pi') assert.equal((await select('new')).status, 400, 'published but unverified entries remain unavailable')
  await h.verify()
  const selected = await select('new')
  assert.equal(selected.status, 200)
  assert.equal((await selected.json()).selected.model, 'new')
  assert.equal((await select('old')).status, 400)
})
