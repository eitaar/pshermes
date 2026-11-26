import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer as httpServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.js'
import { createServer } from '../src/server.js'

const inferenceKey = 'fixture-local-inference-only'
const headers = { authorization: `Bearer ${inferenceKey}`, 'content-type': 'application/json' }
async function load(t, doc) {
  const dir = await mkdtemp(join(tmpdir(), 'pshermes-config-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'provider.yml')
  await writeFile(file, JSON.stringify(doc))
  return loadConfig(file)
}

test('invalid inference key, missing upstream key and ambiguous connection IDs refuse startup', async t => {
  await assert.rejects(load(t, { inferenceKey: 'short' }), /inferenceKey/)
  await assert.rejects(load(t, { inferenceKey, connections: { c: { baseUrl: 'https://example.invalid/v1', apiKeyEnv: 'MISSING_PSHERMES_TEST_KEY_8392' } } }), /MISSING_PSHERMES_TEST_KEY_8392/)
  await assert.rejects(load(t, { inferenceKey, connections: { 'a/b': { baseUrl: 'https://api.openai.com/v1', auth: 'siwc' } } }), /connection id/)
  const config = await load(t, { inferenceKey, connections: { c: { baseUrl: 'https://api.openai.com/v1/', auth: 'siwc' } } })
  assert.equal(config.connections.c.baseUrl, 'https://api.openai.com/v1')
})

test('cold conversation uses its qualified choice on the live wire without forwarding caller credentials', async t => {
  const seen = []
  const sse = 'event: response.completed\r\ndata: {}\r\n\r\n'
  const upstream = httpServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    seen.push({ path: req.url, key: req.headers.authorization, cookie: req.headers.cookie, body })
    if (req.url === '/v1/models') { res.end(JSON.stringify({ data: [{ id: 'a', supported_endpoints: ['/v1/responses'] }] })); return }
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(sse)
  })
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening')
  t.after(() => { upstream.closeAllConnections(); return new Promise(resolve => upstream.close(resolve)) })
  const app = createServer({ config: { inferenceKey, connections: { live: { id: 'live', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, auth: 'api-key', apiKey: 'fixture-upstream' } } } })
  for (const path of ['/v1/models', '/v1/responses', '/v1/chat/completions']) {
    const res = await app.request(path, { method: path.endsWith('models') ? 'GET' : 'POST', headers: { authorization: 'Bearer wrong' } })
    assert.equal(res.status, 401)
  }
  assert.deepEqual(seen, [])
  const res = await app.request('/v1/responses', { method: 'POST', headers: { ...headers, cookie: 'private' }, body: JSON.stringify({ model: 'live/a', input: [], stream: true }) })
  assert.equal(res.status, 200); assert.equal(await res.text(), sse)
  assert.deepEqual(seen.map(r => r.path), ['/v1/models', '/v1/responses'])
  assert.ok(seen.every(r => r.key === 'Bearer fixture-upstream' && !r.cookie))
  assert.deepEqual(JSON.parse(seen[1].body), { model: 'a', input: [], stream: true })
})

test('a failed inference returns 502 without exposing transport details or retrying', async () => {
  let posts = 0
  const app = createServer({ config: { inferenceKey, connections: { c: { id: 'c', apiKey: 'fixture-upstream', baseUrl: 'https://c.invalid/v1' } } },
    fetch: async url => {
      if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'a', supported_endpoints: ['/v1/chat/completions'] }] })
      posts++; throw Error('fixture-upstream')
    } })
  const res = await app.request('/v1/chat/completions', { method: 'POST', headers, body: JSON.stringify({ model: 'c/a' }) })
  assert.equal(res.status, 502); assert.ok(!(await res.text()).includes('fixture-upstream')); assert.equal(posts, 1)
})
