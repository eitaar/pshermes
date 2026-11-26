import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.js'
import { createServer } from '../src/server.js'

test('owner can add a persistent live API-key connection without changing YAML or sending inference', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'add-provider-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'provider.yml'), inferenceKey = 'fake-local-inference-key', hostKey = 'fake-admin'
  const yaml = JSON.stringify({ inferenceKey, connections: { plan: { auth:'siwc', baseUrl:'https://api.openai.com/v1' } } })
  await writeFile(file, yaml)
  const config = await loadConfig(file)
  const entry = { id:'work', baseUrl:'https://work.invalid/v1', apiKey:'fake-upstream', reasoningLevels:['low','high'] }
  const seen = []
  const app = createServer({ config, hostKey, fetch: async (url, init) => {
    seen.push(String(url))
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fake-upstream')
    return Response.json({ data:[{id:'a', supported_endpoints:['/v1/chat/completions']}, {id:'unknown'}] })
  } })
  const add = (body, key = hostKey) => app.request('/admin/connections', {method:'POST',headers:{authorization:`Bearer ${key}`,'content-type':'application/json'},body:JSON.stringify(body)})
  assert.equal((await add(entry, inferenceKey)).status,401)
  assert.equal((await add({...entry,id:'../bad'})).status,400)
  assert.equal((await add({...entry,id:'plan'})).status,409)
  assert.equal((await add({...entry,id:'other',reasoningLevels:['ultra','turbo']})).status,400)
  assert.equal((await add({...entry,id:'other2',reasoningLevels:[]})).status,400)
  const added = await add(entry)
  assert.equal(added.status,201)
  assert.deepEqual(await added.json(), {chatModels:2, listingFailed:false})
  assert.equal((await add(entry)).status,409)
  assert.deepEqual(seen,['https://work.invalid/v1/models'])
  assert.equal((await loadConfig(file)).connections.work.apiKey, entry.apiKey)
  assert.equal(await readFile(file,'utf8'), yaml)
  const models = await app.request('/v1/models',{headers:{authorization:`Bearer ${inferenceKey}`}})
  const listed = (await models.json()).data
  assert.deepEqual(listed.map(m => m.id), ['work/a','work/unknown'])
  // An upstream listing that declares no efforts still offers what the owner stated.
  assert.deepEqual(listed.map(m => m.supported_reasoning_levels), [['low','high'],['low','high']])

})
