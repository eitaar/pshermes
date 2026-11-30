import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from '../src/server.js'
import { createCatalog } from '../src/catalog.js'

const key = 'local-inference-fixture'
const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' }
const openai = 'https://api.openai.com/v1'
const post = (app, model, route = 'responses') => app.request(`/v1/${route}`, {
  method: 'POST', headers, body: JSON.stringify({ model, store: false, stream: true, input: [{ role: 'user', content: 'hi' }] }),
})
const list = async app => (await (await app.request('/v1/models', { headers })).json()).data

function fixture() {
  const state = { account: 'reg-1', posts: [], models: [{ id: 'org/m' }] }
  const plan = { id: 'plan', auth: 'siwc', baseUrl: openai }
  const work = { id: 'work', auth: 'api-key', baseUrl: 'https://work.invalid/v1', apiKey: 'fixture-work-key' }
  const app = createServer({ config: { inferenceKey: key, connections: { plan, work } },
    siwc: { async authorize({ registrationId }) {
      if (registrationId && registrationId !== state.account) throw Object.assign(Error(), { code: 'auth/account-changed' })
      return { registrationId: state.account, accessToken: 'fixture-plan-token' }
    } },
    fetch: async (url, options) => {
      const isPlan = String(url).startsWith(`${openai}/`)
      if (String(url).endsWith('/models')) {
        return isPlan
          ? Response.json({ models: [{ slug: 'org/m', display_name: 'Model', visibility: 'list' }] })
          : Response.json({ data: state.models })
      }
      state.posts.push({ url: String(url), model: JSON.parse(options.body).model, account: state.account })
      return new Response('data: {"type":"response.completed","response":{"status":"completed"}}\n\n',
        { headers: { 'content-type': 'text/event-stream' } })
    } })
  return { app, state }
}

test('SIWC model ids carry the connection, not the registration, and stay put across a re-login', async () => {
  const { app, state } = fixture()
  const before = await list(app)
  assert.deepEqual(before.map(m => m.id).sort(), ['plan/org/m', 'work/org/m'])
  assert.equal(before.find(m => m.id === 'plan/org/m').siwc, true)
  assert.equal(before.find(m => m.id === 'work/org/m').siwc, undefined)
  // A re-login mints a new registration record; the public identity is unchanged.
  state.account = 'reg-2'
  assert.deepEqual((await list(app)).map(m => m.id).sort(), before.map(m => m.id).sort())
})

test('the current snapshot authorizes a stable id, and the upstream sees only its own model slug', async () => {
  const { app, state } = fixture()
  state.account = 'reg-2'
  const response = await post(app, 'plan/org/m')
  assert.equal(response.status, 200)
  assert.deepEqual(state.posts, [{ url: `${openai}/responses`, model: 'org/m', account: 'reg-2' }])
})

test('a legacy id is still accepted while its registration is the live one', async () => {
  const { app, state } = fixture()
  assert.equal((await post(app, 'plan@reg-1/org/m')).status, 200)
  assert.deepEqual(state.posts.map(p => p.model), ['org/m'])
})

test('a legacy id whose registration is stale fails closed without reaching the upstream', async () => {
  const { app, state } = fixture()
  state.account = 'reg-2'
  for (const id of ['plan@reg-1/org/m', 'plan@reg-missing/org/m']) {
    assert.equal((await post(app, id)).status, 404)
    assert.equal((await post(app, id, 'chat/completions')).status, 404)
  }
  assert.deepEqual(state.posts, [], 'a stale registration must not be retried as another route')
})

test('an unregistered connection, an unknown model and a bare name resolve to nothing', async () => {
  const { app, state } = fixture()
  await list(app)
  for (const id of ['missing/org/m', 'plan/other', 'org/m', '/org/m', 'plan/']) {
    assert.equal((await post(app, id)).status, 404, id)
  }
  assert.deepEqual(state.posts, [])
})

test('two connections exposing the same model name stay separate routes', async () => {
  const { app, state } = fixture()
  assert.equal((await post(app, 'work/org/m', 'chat/completions')).status, 200)
  state.account = 'reg-2'
  assert.equal((await post(app, 'plan/org/m')).status, 200)
  assert.deepEqual(state.posts.map(p => p.url), ['https://work.invalid/v1/chat/completions', `${openai}/responses`])
})

test('an API-key connection keeps the id it always had', async () => {
  const { app, state } = fixture()
  state.models = [{ id: 'org/m' }, { id: 'second' }]
  const ids = (await list(app)).map(m => m.id)
  assert.ok(ids.includes('work/org/m') && ids.includes('work/second'))
  assert.equal((await post(app, 'work@reg-1/second', 'chat/completions')).status, 404,
    'an API-key connection has no registration, so a legacy-shaped id names nothing')
})

test('resolution reads the current snapshot rather than trusting the id', async () => {
  let account = 'reg-1'
  let slug = 'org/m'
  const catalog = createCatalog({ connections: { plan: { id: 'plan', auth: 'siwc', baseUrl: openai } },
    siwc: { authorize: async () => ({ registrationId: account, accessToken: 'fixture' }) },
    transport: async () => Response.json({ models: [{ slug, display_name: 'M', visibility: 'list' }] }) })
  await catalog.refresh()
  // Resolution never re-authorizes: it answers from the snapshot that was verified.
  const stored = await catalog.resolve('plan/org/m')
  assert.equal(stored.registrationId, 'reg-1')
  account = 'reg-2'
  await catalog.refresh()
  assert.equal(await catalog.resolve('plan@reg-1/org/m'), undefined)
  const fresh = await catalog.resolve('plan/org/m')
  assert.equal(fresh.registrationId, 'reg-2', 'the authoritative registration comes from the snapshot')
  // A model the new snapshot stopped offering is gone even under its stable id.
  slug = 'org/other'
  await catalog.refresh()
  assert.equal(await catalog.resolve('plan/org/m'), undefined)
})
