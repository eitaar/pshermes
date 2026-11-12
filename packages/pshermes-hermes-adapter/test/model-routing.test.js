import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installModelRouting } from '../src/model-routing.js'

function host(modelRoutes = {
  'deepseek-test': { harness: 'dsh', provider: 'native' },
  'solar-test': { harness: 'hermes', provider: 'nous' },
}, failure = false) {
  const routes = new Map()
  const calls = []
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } } },
    effect: setup => setup(),
    workspaceRegistry: { get: id => id === 'work' ? { path: '/work' } : undefined },
    sessionController: {
      async create(request) { calls.push(['create', request]); return { sessionId: request.sessionId } },
      async selectModel(request) {
        calls.push(['select', request])
        if (failure === 'mismatch') return { selected: { model: 'wrong', provider: request.provider } }
        if (failure) throw new Error('secret backend error')
        return { selected: { provider: request.provider, model: request.model, ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}) } }
      },
    },
    sessions: { get: id => ({ id }), flush: async session => { assert.match(session.id, /^session-pshermes-model-/) } },
  }
  installModelRouting(ctx, { modelRoutes, cwd: '/default' }, {
    async createHermes(workspaceId, modelRoute) { calls.push(['hermes', workspaceId, modelRoute]); return { sessionId: 'session-pshermes-model-hermes' } },
    async createPi(workspaceId, modelRoute) { calls.push(['pi', workspaceId, modelRoute]); return { sessionId: 'session-pshermes-pi-new' } },
  })
  return { calls, routes,
    post: (input, contentType = 'application/json') => routes.get('/api/pshermes/sessions').fetch(
      new Request('http://localhost/api/pshermes/sessions', { method: 'POST', headers: { 'content-type': contentType }, body: JSON.stringify(input) })),
  }
}

test('model catalog is the explicit table, not a guessed harness or provider catalog', async () => {
  const h = host()
  const response = await h.routes.get('/api/pshermes/models').fetch(new Request('http://localhost/api/pshermes/models'))
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { models: [
    { model: 'deepseek-test', harness: 'dsh', provider: 'native' },
    { model: 'solar-test', harness: 'hermes', provider: 'nous' },
  ] })
  assert.deepEqual(h.calls, [])
})

test('choosing a mapped model selects its runtime and model before opening a new conversation', async () => {
  const h = host()
  const native = await h.post({ model: 'deepseek-test', workspaceId: 'work' })
  assert.equal(native.status, 201)
  const { sessionId } = await native.json()
  assert.match(sessionId, /^session-pshermes-model-/)
  assert.deepEqual(h.calls, [
    ['create', { sessionId, workspaceId: 'work' }],
    ['select', { sessionId, provider: 'native', model: 'deepseek-test' }],
  ])
  const external = await h.post({ model: 'solar-test', workspaceId: 'work' })
  assert.equal(external.status, 201)
  assert.deepEqual(h.calls.at(-1), ['hermes', 'work', { model: 'solar-test', provider: 'nous' }])
})

test('models sharing River keep one provider while selecting different harnesses', async () => {
  const h = host({
    deepseek: { harness: 'dsh', provider: 'river' },
    glm: { harness: 'pi', provider: 'river', reasoningEfforts: ['off', 'high'] },
  })
  const catalog = await (await h.routes.get('/api/pshermes/models').fetch()).json()
  assert.deepEqual(catalog.models.map(({ model, harness, provider }) => ({ model, harness, provider })), [
    { model: 'deepseek', harness: 'dsh', provider: 'river' },
    { model: 'glm', harness: 'pi', provider: 'river' },
  ])
  assert.equal((await h.post({ model: 'deepseek' })).status, 201)
  assert.equal(h.calls.at(-1)[0], 'select')
  assert.equal(h.calls.at(-1)[1].provider, 'river')
  assert.equal((await h.post({ model: 'glm', reasoningEffort: 'off' })).status, 201)
  assert.deepEqual(h.calls.at(-1), ['pi', undefined, { model: 'glm', provider: 'river', reasoningEffort: 'off' }])
})

test('unmapped models, client-selected harnesses, paths, sessions and invalid workspaces never create anything', async () => {
  const h = host()
  for (const input of [null, [], {}, { model: 'unknown' }, { model: 'solar-test', harness: 'dsh' },
    { model: 'solar-test', sessionId: 'existing' }, { model: 'solar-test', cwd: '/outside' },
    { model: 'solar-test', workspaceId: 'missing' }]) {
    assert.equal((await h.post(input)).status, 400)
  }
  assert.equal((await h.post({ model: 'solar-test' }, 'text/plain')).status, 415)
  assert.deepEqual(h.calls, [])
})

test('reasoning selection reaches each runtime and unsupported Hermes levels are refused', async () => {
  const h = host({
    'deepseek-test': { harness: 'dsh', provider: 'native' },
    'solar-test': { harness: 'hermes', provider: 'nous', reasoningEfforts: ['none', 'low', 'high'] },
  })
  const catalog = await (await h.routes.get('/api/pshermes/models').fetch()).json()
  assert.deepEqual(catalog.models[1].reasoning.efforts.map(level => level.id), ['none', 'low', 'high'])
  assert.equal((await h.post({ model: 'solar-test', reasoningEffort: 'none' })).status, 201)
  assert.deepEqual(h.calls.at(-1), ['hermes', undefined, { model: 'solar-test', provider: 'nous', reasoningEffort: 'none' }])
  assert.equal((await h.post({ model: 'deepseek-test', reasoningEffort: 'high' })).status, 201)
  assert.equal(h.calls.at(-1)[1].reasoningEffort, 'high')
  const before = h.calls.length
  for (const input of [{ model: 'solar-test', reasoningEffort: 'max' }, { model: 'deepseek-test', reasoningEffort: '' },
    { model: 'deepseek-test', reasoningEffort: 7 }]) assert.equal((await h.post(input)).status, 400)
  assert.equal(h.calls.length, before)
})

test('configured Pi routes create Pi-owned conversations and enforce their own thinking vocabulary', async () => {
  const h = host({ glm: { harness: 'pi', provider: 'custom-river-ai', reasoningEfforts: ['off', 'high'] } })
  assert.equal((await h.post({ model: 'glm', reasoningEffort: 'off', workspaceId: 'work' })).status, 201)
  assert.deepEqual(h.calls, [['pi', 'work', { model: 'glm', provider: 'custom-river-ai', reasoningEffort: 'off' }]])
  assert.equal((await h.post({ model: 'glm', reasoningEffort: 'medium' })).status, 400)
  assert.throws(() => host({ glm: { harness: 'pi', provider: 'p', reasoningEfforts: ['none'] } }), /modelRoutes/)
})

test('a failed model selection does not send, retry, open a fallback runtime or expose backend errors', async () => {
  const h = host(undefined, true)
  const response = await h.post({ model: 'deepseek-test' })
  assert.equal(response.status, 503)
  assert.doesNotMatch(JSON.stringify(await response.json()), /secret/)
  assert.deepEqual(h.calls.map(call => call[0]), ['create', 'select'])
})

test('a native model identity mismatch is refused rather than presented as the chosen model', async () => {
  const h = host(undefined, 'mismatch')
  assert.equal((await h.post({ model: 'deepseek-test' })).status, 503)
  assert.deepEqual(h.calls.map(call => call[0]), ['create', 'select'])
})

test('invalid routing tables fail at activation and an absent table offers no implicit default', async () => {
  for (const table of [[], null, { m: 'hermes' }, { m: { harness: 'pi', provider: 'p' } }, { m: { harness: 'dsh' } },
    { m: { harness: 'dsh', provider: 'p', apiKey: 'secret' } },
    { m: { harness: 'hermes', provider: 'p', reasoningEfforts: [] } },
    { m: { harness: 'hermes', provider: 'p', reasoningEfforts: ['high', 'high'] } },
    { m: { harness: 'hermes', provider: 'p', reasoningEfforts: ['show'] } },
    { m: { harness: 'dsh', provider: 'p', reasoningEfforts: ['high'] } }]) {
    assert.throws(() => host(table), /modelRoutes/)
  }
  const h = host({})
  assert.equal((await h.post({ model: 'anything' })).status, 400)
})

test('a model declared on several harnesses offers one route per harness and honours the chosen one', async () => {
  const h = host({
    'gpt-6-sol': [
      { harness: 'hermes', provider: 'custom:openai', reasoningEfforts: ['high', 'low'] },
      { harness: 'pi', provider: 'openai', reasoningEfforts: ['high'] },
    ],
  })
  const catalog = await (await h.routes.get('/api/pshermes/models').fetch()).json()
  assert.deepEqual(catalog.models.map(({ model, harness, provider }) => ({ model, harness, provider })), [
    { model: 'gpt-6-sol', harness: 'hermes', provider: 'custom:openai' },
    { model: 'gpt-6-sol', harness: 'pi', provider: 'openai' },
  ])
  // Without a harness the first declared route is the model-only default.
  assert.equal((await h.post({ model: 'gpt-6-sol' })).status, 201)
  assert.deepEqual(h.calls.at(-1), ['hermes', undefined, { model: 'gpt-6-sol', provider: 'custom:openai' }])
  assert.equal((await h.post({ model: 'gpt-6-sol', harness: 'pi', reasoningEffort: 'high' })).status, 201)
  assert.deepEqual(h.calls.at(-1), ['pi', undefined, { model: 'gpt-6-sol', provider: 'openai', reasoningEffort: 'high' }])
  const refused = await h.post({ model: 'gpt-6-sol', harness: 'dsh' })
  assert.equal(refused.status, 400)
  assert.match((await refused.json()).error, /cannot run the chosen model/)
  // A harness-specific effort that the model does not declare is refused, not coerced.
  assert.equal((await h.post({ model: 'gpt-6-sol', harness: 'pi', reasoningEffort: 'low' })).status, 400)
})
