import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('a fresh CLI publishes a private Host handle; only fixed dsh management operations use it', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pshermes-host-test-'))
  const file = join(dir, 'local.yml')
  await writeFile(file, JSON.stringify({ inferenceKey: 'fixture-inference-key-only', connections: {
    upstream: { baseUrl: 'http://127.0.0.1:1/v1', apiKeyEnv: 'LOCAL_FIXTURE_KEY' },
  } }))
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), file], {
    env: { SystemRoot: process.env.SystemRoot, LOCAL_FIXTURE_KEY: 'upstream-dummy' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exit = once(child, 'exit')
  t.after(async () => { child.kill(); await exit; await rm(dir, { recursive: true, force: true }) })
  const lines = createInterface({ input: child.stdout })
  const [line] = await Promise.race([once(lines, 'line'), exit.then(() => { throw Error('CLI exited before ready') })])
  const state = JSON.parse(await readFile(join(dir, '.pshermes-provider-host.json'), 'utf8'))
  assert.ok(!line.includes(state.key))
  const { installProviderHostRoutes } = await import('@pshermes/hermes-adapter/provider-host')
  const routes = new Map()
  installProviderHostRoutes({ effect: mount => mount(), connection: { fetch: { register(route) { routes.set(route.path, route) } } } }, dir)
  const request = path => new Request(`http://localhost/api/pshermes/provider/${path}`)
  assert.deepEqual([...routes.keys()].sort(), ['/api/pshermes/provider/connections', '/api/pshermes/provider/refresh', '/api/pshermes/provider/status'])
  const status = await routes.get('/api/pshermes/provider/status').fetch(request('status'))
  assert.equal(status.status, 200)
  assert.ok(!(await status.text()).includes(state.key))
  const { readLocalModels } = await import('@pshermes/hermes-adapter/provider-host')
  assert.ok(typeof readLocalModels === 'function', 'the Host can read /v1/models without using its management credential')
  const listing = await readLocalModels(dir, 'fixture-inference-key-only', AbortSignal.timeout(2000))
  assert.equal(listing.baseURL, `http://127.0.0.1:${state.port}/v1`)
  assert.deepEqual(listing.data, [])
  await assert.rejects(readLocalModels(dir, state.key, AbortSignal.timeout(2000)), /unavailable/i)
  const add = routes.get('/api/pshermes/provider/connections')
  const result = await add.fetch(new Request(request('connections'), { method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({id:'new',baseUrl:'http://127.0.0.1:1/v1',apiKey:'fixture-new'}) }))
  assert.equal(result.status,201)
  assert.deepEqual(await result.json(), {chatModels:0, listingFailed:true})
  const refresh = routes.get('/api/pshermes/provider/refresh')
  assert.equal((await refresh.fetch(new Request(request('refresh'), { method: 'POST', body: 'not JSON' }))).status, 415)
  assert.equal((await refresh.fetch(new Request(request('refresh'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))).status, 200)
})
