import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from '../src/server.js'

const key = 'local-inference-fixture'
const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' }
const post = (app, model, route = 'responses') => app.request(`/v1/${route}`, {
  method: 'POST', headers, body: JSON.stringify({ model, store: false, stream: true, input: [{ role: 'user', content: 'hi' }] }),
})
const list = async app => (await (await app.request('/v1/models', { headers })).json()).data.map(m => m.id)
const row = id => ({ id, supported_endpoints: ['/v1/responses', '/v1/chat/completions'] })

function fixture() {
  const state = { models: [row('org/m'), { id: 'unknown-purpose' }], failure: null, account: 'reg1', posts: [] }
  const plan = { id: 'plan', auth: 'siwc', baseUrl: 'https://api.openai.com/v1' }
  const api = { id: 'work', auth: 'api-key', baseUrl: 'https://work.invalid/v1', apiKey: 'fixture-work-key' }
  const config = { inferenceKey: key, connections: { plan, work: api } }
  const app = createServer({ config, siwc: { async authorize({ registrationId }) {
    if (registrationId && registrationId !== state.account) throw Object.assign(Error(), { code: 'auth/account-changed' })
    return { registrationId: state.account, accessToken: 'fixture-plan-token' }
  } }, fetch: async (url, options) => {
    const isPlan = String(url).startsWith(`${plan.baseUrl}/`)
    const auth = new Headers(options.headers).get('authorization')
    assert.equal(auth, `Bearer ${isPlan ? 'fixture-plan-token' : api.apiKey}`)
    assert.equal(options.redirect, 'error')
    if (String(url).endsWith('/models')) {
      if (!isPlan && state.failure === 'timeout') throw Error('listing unavailable')
      if (!isPlan && state.failure === 'expired') return new Response(null, { status: 401 })
      return Response.json(isPlan ? { models: [{ slug: 'org/m', display_name: 'Model', visibility: 'list' }] } : { data: state.models })
    }
    state.posts.push({ url: String(url), model: JSON.parse(options.body).model, auth })
    return new Response('data: {"type":"response.completed","response":{"status":"completed"}}\n\n', { headers: { 'content-type': 'text/event-stream' } })
  } })
  return { app, state }
}

test('two offerings with the same upstream ID keep separate billing routes on both protocols', async () => {
  const { app, state } = fixture()
  assert.deepEqual((await list(app)).sort(), ['plan/org/m', 'work/org/m', 'work/unknown-purpose'])
  assert.equal((await post(app, 'org/m')).status, 404)
  assert.equal((await post(app, 'work/unknown-purpose')).status, 400)
  for (const [id, path] of [['work/unknown-purpose', 'chat/completions'], ['plan/org/m', 'responses']]) {
    const response = await post(app, id, path)
    assert.equal(response.status, 200)
    assert.match(await response.text(), /response.completed/)
  }
  assert.deepEqual(state.posts, [
    { url: 'https://work.invalid/v1/chat/completions', model: 'unknown-purpose', auth: 'Bearer fixture-work-key' },
    { url: 'https://api.openai.com/v1/responses', model: 'org/m', auth: 'Bearer fixture-plan-token' },
  ])
})

test('listing timeout retains the last choice; removal or auth expiry stops only that connection', async () => {
  const { app, state } = fixture()
  await list(app)
  state.models.push(row('new-model'))
  assert.ok((await list(app)).includes('work/new-model'))
  state.failure = 'timeout'
  assert.ok((await list(app)).includes('work/new-model'))
  assert.equal((await post(app, 'work/new-model')).status, 200)
  state.failure = null; state.models = [row('org/m')]
  assert.ok(!(await list(app)).includes('work/new-model'))
  assert.equal((await post(app, 'work/new-model')).status, 404)
  state.failure = 'expired'
  assert.deepEqual(await list(app), ['plan/org/m'])
  assert.equal((await post(app, 'work/org/m')).status, 404)
  assert.equal(state.posts.length, 1)
})

test('account switch cannot rebind a previously issued SIWC offering, including before the next listing', async () => {
  const { app, state } = fixture()
  await list(app)
  state.account = 'reg2'
  // The stored snapshot still names the old registration, so the relay refuses it rather than
  // authorizing a request against an account that has since changed.
  assert.equal((await post(app, 'plan/org/m')).status, 409)
  assert.ok((await list(app)).includes('plan/org/m'))
  // After the listing, an id minted under the old registration names nothing at all.
  assert.equal((await post(app, 'plan@reg1/org/m')).status, 404)
  assert.equal((await post(app, 'plan/org/m')).status, 200)
  assert.deepEqual(state.posts.map(post => post.model), ['org/m'])
})
