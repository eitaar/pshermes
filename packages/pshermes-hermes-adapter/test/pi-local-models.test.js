import assert from 'node:assert/strict'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { piChildArgs } from '../src/pi-rpc.js'
import { createConfigurationSnapshot } from '../src/configuration-snapshot.js'
import * as localModels from '@pshermes/provider/local-model-capabilities'

test('the catalog channel applies and clears the Host’s declared capabilities', async t => {
  const server = createServer((_request, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ data: [{ id: 'con/b', supported_endpoints: ['/v1/chat/completions'] },
        { id: 'con/c', supported_endpoints: ['/v1/chat/completions'] }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
  const originalOn = process.on, originalSend = process.send
  let listener
  process.on = function (name, fn) {
    if (name === 'message') { listener = fn; return process }
    return originalOn.call(process, name, fn)
  }
  process.send = (_message, done) => done?.()
  t.after(() => {
    process.on = originalOn
    if (originalSend === undefined) delete process.send
    else process.send = originalSend
  })
  let refresh
  const events = {}
  const pi = { on: (name, fn) => { events[name] = fn }, registerProvider: (_name, config) => { refresh = config.refreshModels } }
  const install = (await import(pathToFileURL(resolve(new URL('.', import.meta.url).pathname.slice(1), '../src/pi-local-models.js')).href)).default
  await install(pi)
  // 'con/b' is the published default: it always has a bootstrap row, so the declaration has to
  // overlay that row instead of standing in for it.
  await events.session_start({}, { modelRegistry: { getProvider: () => ({ baseUrl, getModels: () => [{ id: 'con/b', contextWindow: 64000 }] }),
    refresh: async () => ({}), getAvailable: () => [] } })
  t.after(() => events.session_shutdown?.())
  assert.ok(listener, 'the extension has to answer the catalog channel')
  const prepared = { registry: { providers: {}, runtimes: { pi: {} } }, environments: {}, entries: { pi: [
    { model: 'con/b', capabilities: { input: ['text', 'image'], contextWindow: 200000, maxTokens: 8192 } },
    { model: 'con/c', capabilities: { contextWindow: 32000 } },
  ] } }
  const snapshot = createConfigurationSnapshot(prepared)
  const readCatalog = async id => {
    // JSON IPC omits undefined keys; the child must receive an explicit empty map to clear overrides.
    await listener(JSON.parse(JSON.stringify({ type: 'pshermes/pi-models', id, refresh: false,
      capabilities: snapshot.current.capabilitiesFor('pi') })))
    return refresh({ allowNetwork: true, baseUrl, credential: { type: 'api_key', key: 'k' }, signal: AbortSignal.timeout(2000) })
  }
  const models = await readCatalog('one')
  const declared = models.find(model => model.id === 'con/b')
  assert.deepEqual(declared.input, ['text', 'image'], 'the default keeps its declared modalities')
  assert.equal(declared.contextWindow, 200000)
  assert.equal(declared.maxTokens, 8192)
  assert.equal(models.find(model => model.id === 'con/c').contextWindow, 32000, 'a model with no row still reads its declaration')

  snapshot.swap({ ...prepared, entries: { pi: [] } })
  const cleared = await readCatalog('two')
  assert.equal(cleared.find(model => model.id === 'con/b').contextWindow, 64000)
  assert.equal(cleared.find(model => model.id === 'con/c').contextWindow, 128000)
})

test('the catalog channel reports the plan flag a catalog-only install relies on', async t => {
  const planModel = 'plan/org/m'
  const server = createServer((_request, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ data: [
        { id: planModel, siwc: true, supported_endpoints: ['/v1/responses'], supported_reasoning_levels: ['high'] },
        { id: 'work/alpha', supported_endpoints: ['/v1/chat/completions'] }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
  const originalOn = process.on, originalSend = process.send
  let listener
  const sent = []
  process.on = function (name, fn) {
    if (name === 'message') { listener = fn; return process }
    return originalOn.call(process, name, fn)
  }
  process.send = (message, done) => { sent.push(message); done?.() }
  // Only a forked child answers the channel, so the test has to claim that state.
  Object.defineProperty(process, 'connected', { value: true, configurable: true })
  t.after(() => {
    process.on = originalOn
    if (originalSend === undefined) delete process.send
    else process.send = originalSend
    delete process.connected
  })
  let refresh
  const events = {}
  const pi = { on: (name, fn) => { events[name] = fn }, registerProvider: (_name, config) => { refresh = config.refreshModels } }
  const install = (await import(pathToFileURL(resolve(new URL('.', import.meta.url).pathname.slice(1), '../src/pi-local-models.js')).href)).default
  await install(pi)
  await events.session_start({}, { modelRegistry: { getProvider: () => ({ baseUrl, getModels: () => [] }),
    refresh: async () => ({}),
    getAvailable: () => [{ id: planModel, provider: 'pshermes', reasoning: true, thinkingLevelMap: { off: null, high: 'high' } },
      { id: 'alpha', provider: 'pshermes' }] } })
  t.after(() => events.session_shutdown?.())
  await refresh({ allowNetwork: true, baseUrl, credential: { type: 'api_key', key: 'fixture-inference-key' }, signal: AbortSignal.timeout(2000) })
  listener({ type: 'pshermes/pi-models', id: 'two', refresh: false, capabilities: null })
  await new Promise(done => setTimeout(done, 20))
  // Grouping reads the flag off the row: a bare id would land the plan model in the connection group.
  assert.deepEqual(sent.at(-1).models, [{ id: planModel, levels: ['high'], siwc: true }, 'alpha'])
})

test('a declaration overrides only modalities and valid token limits, not the live protocol or reasoning', () => {
  assert.equal(typeof localModels.declaredCapabilities, 'function')
  const { declaredCapabilities } = localModels
  assert.deepEqual(declaredCapabilities({ input: ['text', 'image'], contextWindow: 200000, maxTokens: 8192, api: 'other', reasoning: true }),
    { input: ['text', 'image'], contextWindow: 200000, maxTokens: 8192 })
  assert.deepEqual(declaredCapabilities({ input: ['text'], maxTokens: '8192' }), { input: ['text'] })
  assert.deepEqual(declaredCapabilities(), {})
})

test('opted-in Pi refresh keeps exact protocols and only retains verified models across temporary listing failures', async t => {
  const args = localModels => piChildArgs({ cli: 'pi', sessionId: 'id', modelRoute: { provider: 'pshermes', model: 'con/a' }, localModels })
  const extension = args(true).find(path => path.endsWith('pi-local-models.js'))
  assert.ok(extension, 'the opted-in child must actually load the discovery hook')
  assert.ok(!args(false).includes(extension))
  const a = { id: 'con/a', api: 'openai-completions', reasoning: true, contextWindow: 32000 }
  const listed = (id, ...endpoints) => ({ id, supported_endpoints: endpoints })
  let data = [listed('con/a', '/v1/responses', '/v1/chat/completions'), listed('con/b', '/v1/responses'), listed('con/unknown')]
  let status = 200, requests = 0
  const server = createServer((req, res) => {
    requests++
    assert.equal(req.url, '/v1/models')
    assert.equal(req.headers.authorization, 'Bearer fixture-inference-key')
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ data }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
  let refresh
  const events = {}
  const pi = { on: (name, fn) => { events[name] = fn }, registerProvider: (name, config) => {
    assert.equal(name, 'pshermes'); refresh = config.refreshModels
  } }
  const install = (await import(pathToFileURL(extension))).default
  await install(pi)
  await events.session_start({}, { modelRegistry: { getProvider: () => ({ baseUrl, getModels: () => [a] }) } })
  t.after(() => events.session_shutdown?.())
  const read = (allowNetwork = true, url = baseUrl) => refresh({ allowNetwork, baseUrl: url,
    credential: { type: 'api_key', key: 'fixture-inference-key' }, signal: AbortSignal.timeout(2000) })
  const live = await read()
  assert.deepEqual(live.map(m => [m.id, m.api]), [['con/a', 'openai-completions'], ['con/b', 'openai-responses']])
  assert.equal(live[0].contextWindow, 32000)
  assert.equal(live[1].reasoning, false)
  assert.deepEqual(await read(false), live)
  assert.equal(requests, 1, 'offline recomposition must not fetch')
  status = 503
  assert.deepEqual(await read(), live)
  status = 200; data = [data[0]]
  assert.deepEqual((await read()).map(m => m.id), ['con/a'])
  status = 401
  assert.deepEqual(await read(), [])
  assert.deepEqual(await read(false), [])
  status = 200
  assert.deepEqual(await read(true, 'https://not-local.invalid/v1'), [])
  assert.equal(requests, 4)
  const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  data = [{ ...listed('con/flash', '/v1/chat/completions'), supported_reasoning_levels: levels }]
  const [flash] = await read()
  assert.equal(flash.reasoning, true)
  assert.deepEqual(flash.thinkingLevelMap, { off: null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' })
  data = [{...listed('plan@r/a', '/v1/responses'), supported_reasoning_levels: ['low','high','max']}]
  const [plan] = await read()
  assert.equal(plan.id, 'plan@r/a')
  assert.equal(plan.name, 'openai/a')
  assert.equal(plan.reasoning, true)
  assert.deepEqual(plan.thinkingLevelMap, { off:null, minimal:null, low:'low', medium:null, high:'high', xhigh:null, max:'max' })
  await t.test('native Pi Responses serializes the qualified ID and selected effort, not the display name', { skip: !process.env.PSHERMES_PI_CLI }, async () => {
    // pi-ai is a sibling package of the installed CLI, not a child of it.
    const dist = [resolve(process.env.PSHERMES_PI_CLI, '../../../pi-ai/dist'), resolve(process.env.PSHERMES_PI_CLI, '../../../../pi-ai/dist')]
      .find(candidate => existsSync(resolve(candidate, 'api/openai-responses.js')))
    assert.ok(dist, 'the installed pi-ai must sit beside the CLI')
    const { streamSimple } = await import(pathToFileURL(resolve(dist, 'api/openai-responses.js')))
    const { normalizeContext } = await import(pathToFileURL(resolve(dist, 'index.js')))
    const requests = []
    const context = normalizeContext({ messages: [{ role: 'user', content: 'offline', timestamp: 1 }] })
    for (const reasoning of ['low', 'high', 'max']) {
      const result = await streamSimple({ ...plan, provider: 'pshermes' }, context, { reasoning, maxTokens: 256, apiKey: 'fixture-key', maxRetries: 0,
        fetch: async (url, init) => {
          assert.equal(String(url), baseUrl + '/responses')
          const body = JSON.parse(init.body)
          assert.equal(Object.hasOwn(body, 'max_output_tokens'), false, 'SIWC rejects max_output_tokens')
          const { model, reasoning } = body
          requests.push([model, reasoning?.effort])
          return new Response('data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":1,"output_tokens":1}}}\n\n', { headers: { 'content-type': 'text/event-stream' } })
        } }).result()
      assert.equal(result.stopReason, 'stop', result.errorMessage)
    }
    assert.deepEqual(requests, [['plan@r/a','low'], ['plan@r/a','high'], ['plan@r/a','max']])
  })
})
