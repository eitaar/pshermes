import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { createCentralAuth } from '../src/central-auth.js'
import { openHostOwnership } from '../src/host-ownership.js'

async function fixture(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-request-authority-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const identities = new Map([[process.pid, { pid: process.pid, started: 'launcher', bootId: 'boot-1' }],
    [100000201, { pid: 100000201, started: 'host', bootId: 'boot-1' }]])
  const open = processId => openHostOwnership({ directory }, { processId, inspectProcess: async pid => identities.get(pid) ?? null })
  const launcher = await open(process.pid)
  await launcher.commission(async () => true)
  const nonce = await launcher.reserve('startup')
  const guard = await open(100000201)
  await guard.claimHost(nonce)
  let now = 1700000000000
  let refreshes = 0
  const tokens = (accessToken, refreshToken, expiresAt) => ({ accessToken, refreshToken, expiresAt,
    idToken: 'fixture-verified-id-token', scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null })
  const provider = {
    login: async () => ({ clientId: 'fixture-issued-client', issuer: 'https://auth.openai.com', subject: 'fixture-subject', email: '',
      tokens: tokens('fixture-access-old', 'fixture-refresh-old', now + 600000) }),
    refresh: async () => { refreshes++; return tokens('fixture-access-renewed', 'fixture-refresh-renewed', now + 3600000) },
  }
  const auth = await createCentralAuth({ directory: join(directory, 'auth'), provider, now: () => now, bootId: async () => 'boot-1' })
  const status = await auth.login({ expectedGeneration: (await auth.status()).generation })
  const binding = { generation: status.generation, registrationId: status.active }
  await guard.bindAuthentication(nonce, binding)
  return { auth, guard, nonce, binding, launcher, identities, provider,
    advance() { now += 400000 }, refreshes: () => refreshes, now: () => now }
}

test('input admission returns only the account binding and leaves no dispatched provider request', async t => {
  const { createCredentialAuthority } = await import('../src/central-request.js')
  const f = await fixture(t)
  const authority = createCredentialAuthority(f)
  assert.deepEqual(await authority.preflight(), f.binding)
  assert.equal(f.refreshes(), 0)
  await f.guard.sealHost(f.nonce)
  await f.guard.confirmShutdown(f.nonce)
})

for (const failure of ['refresh', 'replacement', 'cancelled']) test(`input admission refuses ${failure} before native mutation without leaving a provider request`, async t => {
  const { createCredentialAuthority } = await import('../src/central-request.js')
  const f = await fixture(t)
  const authority = createCredentialAuthority(f)
  let signal
  if (failure === 'refresh') {
    f.advance()
    f.provider.refresh = async () => { throw new Error('must-not-leak-fixture-refresh-old') }
  } else if (failure === 'replacement') {
    await f.auth.login({ registrationId: f.binding.registrationId, expectedGeneration: f.binding.generation })
  } else signal = AbortSignal.abort()
  let mutations = 0
  const admit = async () => { await authority.preflight({ signal }); mutations++ }
  await assert.rejects(admit(), error => {
    assert(!String(error).includes('must-not-leak'))
    return failure === 'cancelled' ? error.name === 'AbortError'
      : error.code === (failure === 'refresh' ? 'auth/refresh-uncertain' : 'auth/adoption-required')
  })
  assert.equal(mutations, 0)
  await f.guard.sealHost(f.nonce)
  await f.guard.confirmShutdown(f.nonce)
  if (failure === 'refresh') assert.equal((await f.auth.status()).state, 'reauth-required')
})

for (const outcome of ['completed', 'truncated', 'failed', 'http401', 'http429', 'quota-sse', 'http500', 'transport-lost', 'refresh-refused', 'background', 'wrong-route']) test(`managed provider ${outcome} preserves native request boundaries and metadata does not refresh`, {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 180000,
}, async t => {
  const { createCredentialAuthority } = await import('../src/central-request.js')
  const { createManagedSiwcProvider } = await import('../src/siwc-node-provider.js')
  const f = await fixture(t)
  const authority = createCredentialAuthority(f)
  const root = dirname(dirname(dirname(process.env.PSHERMES_PI_CLI)))
  const aiRoot = join(dirname(root), 'pi-ai/dist')
  const { lazyStream, normalizeContext } = await import(pathToFileURL(join(aiRoot, 'index.js')))
  const { openaiProvider } = await import(pathToFileURL(join(aiRoot, 'providers/openai.js')))
  const { ModelRuntime } = await import(pathToFileURL(join(root, 'dist/core/model-runtime.js')))
  const forbid = async () => { assert.fail('native credential mutation') }
  const runtime = await ModelRuntime.create({ credentials: { read: async () => undefined, list: async () => [], modify: forbid, delete: forbid },
    modelsPath: null, allowModelNetwork: false })
  const model = runtime.getModel('openai', 'gpt-6.1-sol')
  const requests = []
  let foreground = true
  let failedRefreshes = 0
  const provider = createManagedSiwcProvider({ base: openaiProvider(), lazyStream, authority, authorize: () => foreground,
    fetch: async (url, options) => {
      const headers = new Headers(options.headers)
      const body = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(options.body).toString() : options.body)
      assert.equal(String(url), 'https://api.openai.com/v1/responses')
      assert.equal(options.redirect, 'error')
      assert.equal(headers.get('authorization'), 'Bearer ' + (requests.length ? 'fixture-access-renewed' : 'fixture-access-old'))
      assert.equal(headers.get('x-api-key'), null)
      assert.equal(headers.get('openai-project'), null)
      assert.equal(body.model, 'gpt-6.1-sol')
      assert.equal(body.reasoning.effort, 'high')
      assert.equal(body.stream, true)
      assert.equal(body.store, false)
      for (const field of ['previous_response_id', 'max_output_tokens', 'temperature', 'metadata', 'prompt_cache_retention']) assert(!Object.hasOwn(body, field))
      requests.push(body)
      if (requests.length === 2 && outcome === 'transport-lost') throw new Error('private transport diagnostic fixture-access-renewed')
      if (requests.length === 2 && outcome === 'http500') return new Response('private provider diagnostic fixture-access-renewed', { status: 500 })
      if (requests.length === 2 && outcome === 'http429') return Response.json({ error: {
        code: 'subscription_sharing_usage_limit_exceeded', message: 'private quota diagnostic fixture-access-renewed' } }, { status: 429 })
      if (requests.length === 2 && outcome === 'quota-sse') return new Response('event: error\ndata: ' + JSON.stringify({
        type: 'error', code: 'subscription_sharing_usage_limit_exceeded', message: 'private quota diagnostic fixture-access-renewed', param: null, sequence_number: 0,
      }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
      if (requests.length === 2 && outcome === 'http401') return new Response('{"error":{"message":"fixture rejected fixture-access-renewed","type":"authentication_error"}}',
        { status: 401, headers: { 'content-type': 'application/json' } })
      const item = { type: 'message', id: 'msg_' + requests.length, role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: 'fixture reply ' + requests.length, annotations: [] }] }
      const response = { id: 'resp_' + requests.length, object: 'response', model: model.id, status: 'completed', output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
      const events = [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        { type: 'response.output_item.added', output_index: 0, item }, { type: 'response.output_item.done', output_index: 0, item }]
      if (requests.length !== 2 || outcome !== 'truncated') events.push(requests.length === 2 && outcome === 'failed'
        ? { type: 'response.failed', response: { ...response, status: 'failed', error: { code: 'usage_limit', message: 'fixture limit' } } }
        : { type: 'response.completed', response })
      return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } })
    } })
  const messages = [{ role: 'user', content: 'first input', timestamp: 1 }]
  const options = { reasoning: 'high', maxTokens: 256, temperature: 0.5, cacheRetention: 'long',
    headers: { authorization: 'Bearer forbidden-api-key', 'x-api-key': 'forbidden-api-key', 'openai-project': 'foreign-project' } }
  assert.throws(() => provider.classify(), { code: 'auth/central-only' })
  assert.throws(() => provider.auth.oauth.login(), { code: 'auth/central-only' })
  const first = await provider.streamSimple(model, normalizeContext({ systemPrompt: 'Offline contract.', messages }), options).result()
  assert.equal(first.stopReason, 'stop', first.errorMessage)
  f.advance()
  assert.equal((await provider.auth.apiKey.check({})).type, 'oauth')
  assert.equal(f.refreshes(), 0)
  messages.push(first, { role: 'user', content: 'second input', timestamp: 2 })
  if (outcome === 'refresh-refused') f.provider.refresh = async () => { failedRefreshes++; throw new Error('fixture failure') }
  if (outcome === 'background') foreground = false
  const selected = outcome === 'wrong-route' ? { ...model, baseUrl: 'https://unqualified.invalid/v1' } : model
  const context = normalizeContext({ systemPrompt: 'Offline contract.', messages })
  const second = await provider.streamSimple(selected, context, options).result()
  assert.equal(second.stopReason, outcome === 'completed' ? 'stop' : 'error', second.errorMessage)
  const uncertain = ['truncated', 'quota-sse', 'http500', 'transport-lost'].includes(outcome)
  if (['http401', 'http429', 'quota-sse', 'http500', 'transport-lost'].includes(outcome)) {
    assert.equal(second.errorMessage, 'Managed ChatGPT request failed')
    assert.equal(JSON.stringify(second).includes('fixture-access-renewed'), false, 'provider errors must not expose the access token')
    const peer = createCredentialAuthority(f)
    await peer.preflight()
    if (outcome === 'http429') assert.deepEqual(second.pshermesRequestFailure, { phase: 'http', httpStatus: 429, terminalSeen: true })
    // The raw observer sees this code before the pinned SDK swallows the named SSE error; it does not infer settlement.
    if (outcome === 'quota-sse') assert.deepEqual(second.pshermesRequestFailure, { phase: 'stream', httpStatus: 200,
      terminalSeen: false, providerCode: 'subscription_sharing_usage_limit_exceeded' })
  }
  const refusedBeforeDispatch = ['refresh-refused', 'background', 'wrong-route'].includes(outcome)
  assert.equal(f.refreshes(), refusedBeforeDispatch ? 0 : 1)
  assert.equal(requests.length, refusedBeforeDispatch ? 1 : 2)
  if (!refusedBeforeDispatch) assert.deepEqual(requests[1].input.filter(item => ['user', 'assistant'].includes(item.role)).map(item =>
    [item.role, typeof item.content === 'string' ? item.content : item.content.map(part => part.text).join('')]),
  [['user', 'first input'], ['assistant', 'fixture reply 1'], ['user', 'second input']])
  if (refusedBeforeDispatch) {
    // A refusal happens before dispatch, so no request reaches the network.
    const count = requests.length
    const retry = await provider.streamSimple(selected, context, options).result()
    assert.equal(retry.stopReason, 'error')
    assert.equal(requests.length, count)
    if (outcome === 'refresh-refused') assert.equal(failedRefreshes, 1)
  } else if (uncertain) {
    // The outcome is unknown, but the operator may choose to send again; pshermes
    // neither replays on its own nor fences the account afterwards.
    const retry = await provider.streamSimple(selected, context, options).result()
    assert.equal(retry.stopReason, 'stop')
  }
  await f.guard.sealHost(f.nonce)
  await f.guard.confirmShutdown(f.nonce)
})

test('the credential authority renews once and hands out access-only credentials', async t => {
  const { createCredentialAuthority } = await import('../src/central-request.js')
  const f = await fixture(t)
  const authority = createCredentialAuthority(f)
  f.advance()
  const [first, second] = await Promise.all([authority.admit(), authority.admit()])
  assert.equal(f.refreshes(), 1)
  for (const credential of [first, second]) {
    assert.deepEqual(Object.keys(credential).sort(), ['accessToken', 'epoch', 'expiresAt', 'generation', 'registrationId'])
    assert.equal(credential.accessToken, 'fixture-access-renewed')
    assert.equal(credential.epoch, 1)
    assert.equal(credential.expiresAt, f.now() + 3600000)
    assert.equal(credential.generation, f.binding.generation)
    assert.equal(credential.registrationId, f.binding.registrationId)
  }
  await f.guard.sealHost(f.nonce)
  await f.guard.confirmShutdown(f.nonce)
  f.identities.delete(100000201)
  await f.launcher.release(f.nonce, { requireShutdown: true })
})
