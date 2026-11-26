import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCentralAuth } from '@pshermes/hermes-adapter/central-auth'
import { createSiwcBridge } from '../src/siwc-bridge.js'
import { loadConfig } from '../src/config.js'
import { createServer } from '../src/server.js'

const openai = 'https://api.openai.com/v1'
const inferenceKey = 'fixture-inference-key-only'
const hostKey = 'h'.repeat(43)
const listing = () => Response.json({ models: [{ slug: 'm', display_name: 'Model', visibility: 'list' }] })
const validInput = { model: 'plan@r/m', stream: true, store: false, input: [] }
const sse = value => new Response(value, { headers: { 'content-type': 'text/event-stream' } })
const event = type => `event: ${type}\ndata: ${JSON.stringify({ type })}\n\n`
async function setup(t, baseUrl = openai) {
  const root = await mkdtemp(join(tmpdir(), 'pshermes-siwc-provider-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'config.yml')
  await writeFile(file, JSON.stringify({ inferenceKey, connections: { plan: { auth: 'siwc', baseUrl } } }))
  return loadConfig(file)
}
function post(app, path, body) {
  return app.request(`/v1/${path}`, { method: 'POST', headers: { authorization: `Bearer ${inferenceKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

test('SIWC offers only recognized reasoning levels on the qualified model', async t => {
  const config = await setup(t)
  const app = createServer({ config, siwc: { authorize: async () => ({ accessToken: 'fixture-access', registrationId: 'r' }) },
    fetch: async () => Response.json({models:[{slug:'m', display_name:'M', visibility:'list',
      supported_reasoning_levels:[{effort:'high'}, {effort:'fixture-access'}, {effort:'max'}]}]}) })
  const { data } = await (await app.request('/v1/models', { headers:{authorization:'Bearer '+inferenceKey} })).json()
  assert.equal(data[0].id,'plan@r/m')
  assert.deepEqual(data[0].supported_reasoning_levels,['high','max'])
})

test('SIWC configuration refuses any other credential destination', async t => {
  for (const url of ['https://example.invalid/v1', 'http://api.openai.com/v1', `${openai}?override=x`, `${openai}/other`]) {
    await assert.rejects(setup(t, url), { code: 'pshermes/config-invalid' })
  }
})

test('bridge reopens the adjacent disposable central store and fences admission to its registration', async t => {
  const config = await setup(t)
  const directory = join(config.file, '..', '.pshermes-auth')
  const bridge = createSiwcBridge(config)
  const before = await bridge.publicStatus()
  assert.equal(before.state, 'signed-out')
  const auth = await createCentralAuth({ directory, provider: { login: async () => ({ clientId: 'oaiapp_dummy',
    subject: 'fixture-user', issuer: 'https://auth.openai.com', tokens: { accessToken: 'fixture-access',
      idToken: 'fixture-id', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 3600000,
      scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }) } })
  const signed = await auth.login({ expectedGeneration: before.generation })
  assert.deepEqual(await bridge.authorize({ registrationId: signed.active }), { accessToken: 'fixture-access', registrationId: signed.active })
  await assert.rejects(bridge.authorize({ registrationId: 'different-registration' }), { code: 'auth/account-changed' })
})

test('SIWC refuses incompatible requests before admission and never redirects the bearer', async t => {
  const config = await setup(t)
  let admitted = 0
  const calls = []
  const app = createServer({ config, hostKey, siwc: { authorize: async () => { admitted++; return { accessToken: 'fixture-access', registrationId: 'r' } } },
    fetch: async (url, options) => { if (String(url).endsWith('/models')) return listing(); calls.push([url, options]); return sse(event('response.completed')) } })
  await app.request('/v1/models', { headers: { authorization: `Bearer ${inferenceKey}` } })
  admitted = 0
  for (const [path, body] of [['chat/completions', validInput], ['responses', { ...validInput, store: true }], ['responses', { ...validInput, stream: false }]]) {
    assert.equal((await post(app, path, body)).status, 400)
  }
  assert.equal(admitted, 0)
  assert.equal(calls.length, 0)
  assert.equal((await post(app, 'responses', validInput)).status, 200)
  assert.equal(String(calls[0][0]), `${openai}/responses`)
  assert.equal(calls[0][1].redirect, 'error')
  assert.equal(new Headers(calls[0][1].headers).get('authorization'), 'Bearer fixture-access')
})

test('SIWC carries native Hermes functions in developer additional_tools without changing history', async t => {
  const config = await setup(t)
  let wire
  const app = createServer({ config, siwc: { authorize: async () => ({ accessToken: 'fixture-access', registrationId: 'r' }) },
    fetch: async (url, options) => {
      if (String(url).endsWith('/models')) return listing()
      wire = JSON.parse(options.body)
      return sse(event('response.completed'))
    } })
  const tools = [{ type: 'function', name: 'tool_call', parameters: { type: 'object' } }]
  const input = [{ role: 'user', content: 'test' }, { type: 'function_call_output', call_id: 'tick', output: 'done' }]
  const expected = { ...validInput, model: 'm', input: [{ type: 'additional_tools', role: 'developer', tools }, ...input] }
  for (const body of [{ ...validInput, tools, input }, { ...expected, model: validInput.model }]) {
    assert.equal((await post(app, 'responses', body)).status, 200)
    assert.deepEqual(wire, expected)
  }
})

test('SIWC validates headerless events and still rejects an explicit non-SSE type', async t => {
  const config = await setup(t)
  let response
  const app = createServer({ config, siwc: { authorize: async () => ({ accessToken: 'fixture-access', registrationId: 'r' }) },
    fetch: async url => String(url).endsWith('/models') ? listing() : response })
  const events = event('response.created') + event('response.completed')
  response = new Response(new TextEncoder().encode(events))
  const ok = await post(app, 'responses', validInput)
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('content-type'), 'text/event-stream')
  assert.equal(await ok.text(), events)
  response = new Response(new TextEncoder().encode(event('response.created')))
  await assert.rejects((await post(app, 'responses', validInput)).text(), /Unverified SIWC response/)
  response = new Response(events, { headers: { 'content-type': 'text/html' } })
  assert.equal((await post(app, 'responses', validInput)).status, 502)
})

test('SIWC does not settle truncated SSE or forward raw credential errors', async t => {
  const config = await setup(t)
  let response
  const app = createServer({ config, siwc: { authorize: async () => ({ accessToken: 'fixture-access', registrationId: 'r' }) }, fetch: async url => String(url).endsWith('/models') ? listing() : response })
  for (const tail of ['', 'data: [DONE]\n\n']) {
    response = sse(event('response.created') + tail)
    const result = await post(app, 'responses', validInput)
    await assert.rejects(result.text())
  }
  response = sse(event('response.created') + event('response.completed'))
  assert.equal(await (await post(app, 'responses', validInput)).text(), event('response.created') + event('response.completed'))
  response = new Response('Bearer fixture-access', { status: 403 })
  const denied = await post(app, 'responses', validInput)
  assert.equal(denied.status, 403)
  assert.ok(!(await denied.text()).includes('fixture-access'))
})
