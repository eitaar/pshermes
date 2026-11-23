import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { piChildArgs } from '../src/pi-rpc.js'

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
})
