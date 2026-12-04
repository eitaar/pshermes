import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { readHandle } from '@pshermes/provider/control-file'
import { installDashboardService } from '../src/dashboard-service.js'
import { createFirstRunStore, defaultPiDirectory } from '../src/first-run.js'
import { installLocalProvider } from '../src/local-provider.js'
import { refreshInBackground } from '../src/local-provider-host.js'
import { prepareModelConfiguration } from '../src/model-configuration.js'
import { dashboard, fixture } from '../fixtures/dashboard-auth.mjs'

const freePort = () => new Promise(resolve => {
  const server = createNetServer()
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
})
const planOf = (directory, port, connections = {
  openai: { id: 'openai', baseUrl: 'https://api.openai.com/v1', auth: 'siwc' },
}) => ({ plan: { localDsh: { directory, connections, inferenceKey: 'inference-key-fixture', port } }, external: undefined })

test('a fresh store names the loopback, the signed-in plan and one generated inference key', async t => {
  const f = await fixture(t)
  const port = await freePort()
  const store = await createFirstRunStore({ directory: f.directory, hermesHome: join(f.directory, 'hermes'),
    listModels: async () => ['openai/gpt-5.1-codex', 'openai/gpt-5.1'], pickPort: async () => port })
  assert.equal(store.port, port)
  assert.deepEqual(store.defaults, { pi: 'openai/gpt-5.1-codex', hermes: 'openai/gpt-5.1-codex', dsh: 'openai/gpt-5.1-codex' })
  const registry = parse(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'))
  assert.equal(registry.version, 1)
  assert.deepEqual(registry.providers, {
    pshermes: { baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
    openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' },
  })
  // No model rows: the plan's catalog serves them, so nothing is hand-added.
  assert.deepEqual(registry.models, {})
  assert.deepEqual(registry.runtimes, { pi: { directory: defaultPiDirectory() }, hermes: { directory: join(f.directory, 'hermes') } })
  const secrets = await fs.readFile(join(f.directory, '.env'), 'utf8')
  const key = /^LOCAL_INFERENCE='([\w-]{32})'\n$/.exec(secrets)
  assert.ok(key, `one generated inference key and nothing else: ${secrets.length} bytes`)
  if (process.platform !== 'win32') assert.equal((await fs.stat(join(f.directory, '.env'))).mode & 0o777, 0o600)
  // The created store is exactly what the dashboard's publish has to prepare.
  const prepared = await prepareModelConfiguration(f.directory)
  assert.equal(prepared.localDsh.port, port)
  assert.equal(prepared.localDsh.inferenceKey, key[1])
  assert.deepEqual(Object.keys(prepared.localDsh.connections), ['openai'])
  assert.equal(prepared.localDsh.connections.openai.auth, 'siwc')
})

test('each created store gets its own inference key and refuses to overwrite the first', async t => {
  const one = await fixture(t), two = await fixture(t)
  const keys = []
  for (const f of [one, two]) {
    await createFirstRunStore({ directory: f.directory, hermesHome: join(f.directory, 'hermes'),
      listModels: async () => ['openai/gpt-5.1'], pickPort: freePort })
    keys.push(await fs.readFile(join(f.directory, '.env'), 'utf8'))
  }
  assert.notEqual(keys[0], keys[1])
  const before = [await fs.readFile(join(one.directory, 'models.yml'), 'utf8'), keys[0]]
  await assert.rejects(createFirstRunStore({ directory: one.directory, listModels: async () => ['openai/gpt-5.1'], pickPort: freePort }),
    { code: 'first-run/already-initialized' })
  assert.deepEqual([await fs.readFile(join(one.directory, 'models.yml'), 'utf8'), await fs.readFile(join(one.directory, '.env'), 'utf8')], before)
})

test('a plan that lists no chat model creates nothing at all', async t => {
  const f = await fixture(t)
  await assert.rejects(createFirstRunStore({ directory: f.directory, listModels: async () => [], pickPort: freePort }),
    { code: 'first-run/models-unavailable' })
  await assert.rejects(fs.access(join(f.directory, 'models.yml')), 'no registry is written')
  await assert.rejects(fs.access(join(f.directory, '.env')), 'no key is written')
})

const mount = async (t, { ready = { state: 'uninitialized' }, deps = {}, localProvider } = {}) => {
  const f = await fixture(t)
  const registered = new Map()
  installDashboardService({ effect: setup => setup(), connection: { fetch: { register: route => registered.set(route.path, route) } } },
    { directory: f.directory, ready, localProvider,
      liveLocations: { profilePatch: join(f.directory, 'dsh.yml'), hermesHome: join(f.directory, 'hermes') } },
    { createAuth: f.createAuth, openBrowser: async () => {}, ...deps })
  const request = async (path, input = {}) => {
    const route = registered.get(`${dashboard}${path}`)
    if (route === undefined) return { status: 404, body: undefined }
    const response = await route.fetch(new Request(`http://localhost${dashboard}${path}`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }))
    return { status: response.status, body: await response.json() }
  }
  const overview = async () => (await registered.get(`${dashboard}overview`).fetch(
    new Request(`http://localhost${dashboard}overview`))).json()
  return { ...f, registered, request, overview }
}

test('the dashboard refuses to create a store before its account is stored', async t => {
  const f = await mount(t, { deps: { initialize: async () => assert.fail('a signed-out install must not initialize') } })
  const refused = await f.request('setup/initialize')
  assert.equal(refused.status, 409)
  assert.equal(refused.body.error, 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。')
  await assert.rejects(fs.access(join(f.directory, 'models.yml')))
})

test('a signed-in dashboard creates and then reports the store it cannot create twice', async t => {
  const f = await mount(t, { deps: { initialize: options => createFirstRunStore({ ...options,
    listModels: async () => ['openai/gpt-5.1'], pickPort: freePort }) } })
  await f.login()
  const created = await f.request('setup/initialize')
  assert.deepEqual(created.body, { ok: true, hostRestartRequired: true })
  assert.ok(await fs.stat(join(f.directory, 'models.yml')))
  const again = await f.request('setup/initialize')
  assert.equal(again.status, 409)
  assert.equal(again.body.error, 'A configuration already exists here; reload the dashboard to see it.')
})

test('an empty plan list is refused in the dashboard copy instead of half a store', async t => {
  const f = await mount(t, { deps: { initialize: async () => { throw Object.assign(new Error('first-run/models-unavailable'),
    { code: 'first-run/models-unavailable' }) } } })
  await f.login()
  const refused = await f.request('setup/initialize')
  assert.equal(refused.status, 409)
  assert.equal(refused.body.error, 'The ChatGPT model list is empty or unreachable. Sign in again and retry.')
})

test('an occupied loopback port is reported in the overview rather than thrown', async t => {
  const blocker = createNetServer()
  await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve))
  t.after(() => blocker.close())
  const { port } = blocker.address()
  const f = await fixture(t)
  const failed = await installLocalProvider({ effect: () => {} }, planOf(f.directory, port))
  assert.deepEqual(failed, { state: 'failed', reason: 'port-in-use' })
  // The Host keeps serving the dashboard: the reason is a fact the owner repairs from here.
  const mounted = await mount(t, { ready: { state: 'active' }, localProvider: failed })
  const overview = await mounted.overview()
  assert.deepEqual(overview.localProvider, { state: 'failed', reason: 'port-in-use' })
  assert.equal(overview.ready.state, 'active')
})

test('the Host-served loopback publishes the port the native rows name', async t => {
  const f = await fixture(t)
  const port = await freePort()
  const started = []
  const ctx = { effect: setup => { started.push(setup()) } }
  assert.deepEqual(await installLocalProvider(ctx, planOf(f.directory, port)), { state: 'listening' })
  const handle = await readHandle(f.directory)
  assert.equal(handle.origin, `http://127.0.0.1:${port}`)
  const status = await fetch(`${handle.origin}/admin/status`, { headers: { authorization: `Bearer ${handle.key}` }, redirect: 'error' })
  assert.equal(status.status, 200)
  await started[0]()
})

test('a restart binds the same declared port again', async t => {
  const f = await fixture(t)
  const port = await freePort()
  for (const round of ['first', 'second']) {
    const disposers = []
    const ctx = { effect: setup => { disposers.push(setup()) } }
    assert.deepEqual(await installLocalProvider(ctx, planOf(f.directory, port)), { state: 'listening' }, round)
    assert.equal((await readHandle(f.directory)).origin, `http://127.0.0.1:${port}`, round)
    for (const dispose of disposers) await dispose()
  }
})

// The mount's first catalog read reaches an upstream, and an account whose provider cannot be
// reached would hold the boot that prints the Host's address. It is kicked, never awaited, and it
// carries its own budget so a listener that accepts and never answers cannot leak the read either.
test('the mount kicks the first catalog read with its own budget instead of awaiting it', async () => {
  const budget = []
  const neverAnswers = signal => { budget.push(signal); return new Promise(() => {}) }
  assert.equal(refreshInBackground(neverAnswers, () => assert.fail('a pending read is not a failure')), undefined,
    'the caller is never handed a promise to await')
  assert.equal(budget.length, 1)
  assert.ok(budget[0] instanceof AbortSignal, 'the read carries the budget that bounds it')
  assert.equal(budget[0].aborted, false)
  const failures = []
  refreshInBackground(async () => { throw new Error('unreachable') }, message => failures.push(message))
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(failures, ['Local pshermes model list unavailable'])
})
