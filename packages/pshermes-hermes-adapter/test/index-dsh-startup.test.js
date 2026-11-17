import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { randomBytes } from 'node:crypto'
import { createRuntime } from '../src/runtime.js'
import { installDashboardService } from '../src/dashboard-service.js'
import * as engine from '../src/apply-engine.js'
import { isInheritedPiWorkOnly } from '../src/pi-runtime.js'
import * as pending from '../src/pending-holds.js'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'
import { createConfigurationSnapshot } from '../src/configuration-snapshot.js'
import { installDshAuthentication } from '../src/dsh-auth.js'
import { queuedMappings } from '../fixtures/queued-mappings.mjs'

// Exercise the complete installed entry with Host services substituted, as in index-apply.test.js.
const source = (await readFile(new URL('../src/index.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const body = source.slice(source.indexOf('export async function apply('), source.indexOf('\n/**\n * The seat'))
  .replace('export async function apply', 'async function apply')
async function start(t, directory, overrides = {}) {
  let stream, frozenModels
  const disposers = []
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose?.() })
  const services = { credentials: { resolve: async () => undefined }, agents: { list: () => [], get: () => ({ status: 'running' }) },
    sessions: { get: () => ({ header: { cwd: 'fixture' } }) } }
  const ctx = { get: key => services[key], provide: (key, value) => { services[key] = value },
    on: (_event, callback) => { stream = callback; return () => {} }, effect: setup => disposers.push(setup()), logger: () => ({ warn() {} }) }
  const mappings = queuedMappings({ entries: () => [], views: () => [], rememberView: async () => {} })
  mappings.close = () => {}
  const dependencies = { ...engine, ...pending, isInheritedPiWorkOnly, createConfigurationSnapshot, prepareModelConfiguration,
    openStartupLock: async () => ({ acquire() {}, release() {} }),
    openHostAdmissions: async () => ({ admit: async () => ({ accessToken: 'fixture' }),
      binding: async () => ({ clientId: 'fixture', subject: 'fixture' }) }),
    hostModule: async () => ({ isAgentLoopRequest: () => true }), openMappings: async () => mappings,
    installDshAuthentication: (ctx, options) => { frozenModels = options.models; installDshAuthentication(ctx, options) },
    guardDshAdmission: () => () => {}, registerHermesModelRoutes: async () => {},
    shareBackend: () => ({ dispose() {} }), startBackend() {}, discoverBackend() {}, connectGateway() {},
    installDashboardService() {}, installConversations: async () => ({ release() {} }),
    openChangeStore: async () => ({ close() {} }), createPiChanges: () => ({}), createPiDeletion: () => ({}),
    ...overrides }
  await new Function(...Object.keys(dependencies), `${body}; return apply`)(...Object.values(dependencies))(ctx,
    directory === undefined ? {} : { modelRegistryDir: directory })
  return { frozenModels, async stream() {
    let dispatched = false
    for await (const _ of stream({ provider: 'openai', model: frozenModels[0], sessionId: 'session' }, async function* () { dispatched = true })) {}
    return dispatched
  } }
}
async function fixture(t, configure) {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-dsh-startup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pi = join(directory, 'pi'), hermes = join(directory, 'hermes'), dsh = join(directory, 'dsh.yml')
  await mkdir(pi); await mkdir(hermes)
  const registry = { version: 1,
    providers: { river: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'KEY' },
      openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' } },
    models: { basic: { provider: 'river', model: 'basic', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } },
      sol: { provider: 'openai', model: 'sol', exclude: ['pi', 'hermes'], capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
    defaults: { pi: 'basic', hermes: 'basic', dsh: 'sol' },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } } }
  configure?.(registry)
  const save = () => writeFile(join(directory, 'models.yml'), stringify(registry))
  await save()
  await writeFile(join(directory, '.env'), 'KEY=fixture\n', { mode: 0o600 })
  await writeFile(dsh, '- id: llm-pi-ai\n  config: { providers: {} }\n- id: pshermes-hermes-adapter\n  config: {}\n')
  await pending.setPending(directory, 'dsh', 'model')
  const snapshot = createConfigurationSnapshot(await prepareModelConfiguration(directory))
  const applyEngine = engine.createApplyEngine({ directory, snapshot, deps: { isIdle: async () => true,
    restartHermesBackend: async () => ({ ok: true }) } })
  assert.equal((await applyEngine.requestApply()).ok, true)
  return { directory, registry, save, dsh, applyEngine }
}

test('index dsh startup clears the staged hold after installation and managed streams resume', async t => {
  const f = await fixture(t)
  assert.ok((await pending.readPending(f.directory)).dshActivation, 'apply persists its dsh activation evidence')
  let installations = 0
  const host = await start(t, f.directory, { installConversations: async () => {
    installations++
    assert.equal((await pending.readPending(f.directory)).holds.dsh, 'model', 'hold remains throughout installation')
    return {}
  } })
  assert.equal(installations, 2)
  assert.deepEqual(host.frozenModels, ['sol'])
  assert.equal(Object.isFrozen(host.frozenModels), true)
  const after = await pending.readPending(f.directory)
  assert.equal(after.holds.dsh, 'none')
  assert.equal(after.dshActivation, undefined, 'activation evidence is consumed atomically with the clear')
  assert.equal(await host.stream(), true)
})

for (const timing of ['before startup', 'during installation']) test(`index dsh startup preserves a newer identical-projection hold ${timing}`, async t => {
  const f = await fixture(t)
  const staged = (await pending.readPending(f.directory)).dshActivation
  assert.ok(staged, 'generation must be associated with publication, not sampled at restart')
  if (timing === 'before startup') await pending.setPending(f.directory, 'dsh', 'credential')
  let edited = false
  const host = await start(t, f.directory, { installConversations: async () => {
    if (timing === 'during installation' && !edited) { edited = true; await pending.setPending(f.directory, 'dsh', 'credential') }
    return {}
  } })
  const after = await pending.readPending(f.directory)
  assert.equal(after.generations.dsh, staged.generation + 1)
  assert.equal(after.holds.dsh, 'model')
  assert.deepEqual(after.dshActivation, staged)
  await assert.rejects(host.stream(), { code: 'auth/pending-hold' })
})

test('index dsh startup does not clear a different configuration republished while Host was down', async t => {
  const f = await fixture(t)
  const staged = (await pending.readPending(f.directory)).dshActivation
  assert.ok(staged, 'apply records the identity before a subsequent startup can republish')
  f.registry.models.sol.model = 'different'
  await f.save()
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  const host = await start(t, f.directory)
  assert.deepEqual(host.frozenModels, ['different'])
  assert.equal((await pending.readPending(f.directory)).holds.dsh, 'model')
  assert.deepEqual((await pending.readPending(f.directory)).dshActivation, staged)
  await assert.rejects(host.stream(), { code: 'auth/pending-hold' })
})

test('index dsh startup refuses corrupt pending state before exposing managed services', async t => {
  const f = await fixture(t)
  await writeFile(join(f.directory, '.pshermes-pending.json'), '{')
  await assert.rejects(start(t, f.directory, { installDashboardService: () => assert.fail('must not expose services') }), /pending: invalid JSON/)
})

test('index legacy startup does not read or clear pending state', async t => {
  const unexpected = () => assert.fail('legacy startup must not touch canonical configuration')
  await start(t, undefined, { prepareModelConfiguration: unexpected, readPending: unexpected, clearPending: unexpected })
})

test('index dsh startup preserves old pending files without activation evidence', async t => {
  const f = await fixture(t)
  const state = await pending.readPending(f.directory)
  delete state.dshActivation
  await writeFile(join(f.directory, '.pshermes-pending.json'), JSON.stringify(state))
  const host = await start(t, f.directory)
  assert.equal((await pending.readPending(f.directory)).holds.dsh, 'model')
  await assert.rejects(host.stream(), { code: 'auth/pending-hold' })
})

for (const failure of ['preflight mismatch', 'unreadable registry', 'installation', 'clear']) test(`index dsh startup fails closed on ${failure}`, async t => {
  const f = await fixture(t)
  const overrides = {}
  if (failure === 'preflight mismatch') await writeFile(f.dsh, (await readFile(f.dsh, 'utf8')).replace('model: sol', 'model: other'))
  if (failure === 'unreadable registry') await rm(join(f.directory, 'models.yml'))
  if (failure === 'installation') overrides.installConversations = async () => { throw new Error('installation failed') }
  if (failure === 'clear') overrides.clearPending = async () => { throw new Error('clear failed') }
  await assert.rejects(start(t, f.directory, overrides), {
    'preflight mismatch': /native files differ/, 'unreadable registry': /registry: cannot read/,
    installation: /installation failed/, clear: /clear failed|could not clear dsh activation/,
  }[failure])
  assert.equal((await pending.readPending(f.directory)).holds.dsh, 'model')
})

test('installed apply lease is shared by Hermes and Pi admissions, never dsh or legacy mounts', async t => {
  const f = await fixture(t)
  const services = [], mounts = [], captures = []
  let dshGate
  const options = {
    installDshAuthentication: (_ctx, deps) => { dshGate = deps.holdGate },
    installDashboardService: (_ctx, deps) => services.push(deps.applyEngine),
    installConversations: async (_ctx, _config, deps) => { captures.push(deps); await deps.mount({ sessionId: 'view' }); return {} },
    mountAgent: async (_ctx, _options, deps) => { mounts.push(deps); return {} }, createPiRuntime() {}, allowedEfforts: () => [],
  }
  await start(t, f.directory, options)
  const [managed] = services
  const apply = managed.requestApply()
  try {
    for (const [i, name] of ['hermes', 'pi'].entries()) {
      assert.equal(mounts[i].applyEngine, managed)
      assert.match((await captures[i].holdGate(name)).message, /wait for the apply to finish/i)
    }
    assert.equal(await dshGate('dsh'), undefined)
  } finally { await apply }
  await start(t, undefined, options)
  assert.equal(services.length, 1)
  for (const deps of [...mounts.slice(2), ...captures.slice(2)]) {
    assert.equal(deps.holdGate, undefined)
    assert.equal(deps.applyEngine, undefined)
  }
})


for (const harness of ['pi', 'hermes']) for (const inherited of [false, true]) {
  test(`installed ${harness} pending row ${inherited ? 'before' : 'after'} startup snapshot`, async t => {
    const { directory } = await fixture(t)
    const rows = new Map(), raise = () => rows.set('view', { storedId: 'native', pending: true })
    if (inherited) raise()
    const mounts = {}
    let managed, prepares = 0, publishes = 0
    await start(t, directory, {
      openMappings: async (_ctx, name = 'hermes') => ({ entries: () => name === harness ? [...rows] : [], views: () => [], close() {} }),
      installConversations: async (_ctx, _config, deps) => { await deps.mount({ sessionId: 'view' }); return {} },
      mountAgent: async (_ctx, _options, deps) => { mounts[deps.label ?? 'Hermes'] = deps; return {} },
      createPiRuntime() {}, allowedEfforts: () => [],
      createApplyEngine: ({ directory, deps }) => engine.createApplyEngine({ directory, snapshot: { swap() {}, activate() {} },
        deps: { ...deps, prepare: () => { prepares++; return { environments: { hermes: {} }, writes: [] } },
          publish: () => { publishes++ }, restartHermesBackend: () => ({ ok: true }) } }),
      installDashboardService: (_ctx, deps) => { managed = deps.applyEngine },
    })
    if (!inherited) raise()
    const result = await managed.requestApply()
    assert.deepEqual([prepares, publishes], inherited ? [1, 1] : [0, 0])
    assert.equal(result.ok, inherited)
    assert.equal(rows.get('view').pending, true, 'apply never clears the conversation')
    assert.equal(mounts.Pi.inheritedPending.has('view'), inherited && harness === 'pi')
    assert.equal(mounts.Hermes.inheritedPending.has('view'), inherited && harness === 'hermes')
  })
}

for (const atInstall of [false, true]) test(`installed Hermes admission for ${atInstall ? 'startup-managed' : 'first live-managed'} route`, async t => {
  let provider, model
  const f = await fixture(t, registry => {
    registry.defaults.dsh = 'basic'
    provider = registry.providers.openai
    model = registry.models.sol
    model.exclude = ['pi', 'dsh']
    if (!atInstall) { delete registry.providers.openai; delete registry.models.sol }
  })
  let signedIn = atInstall, preflights = 0, conversations, saved
  const routes = new Map(), requests = []
  const status = () => ({ state: signedIn ? 'stored' : 'missing', registrations: [] })
  await start(t, f.directory, {
    randomBytes, allowedEfforts: () => [],
    installDashboardService(ctx, options) {
      ctx.connection = { fetch: { register(route) { routes.set(route.path.split('/dashboard/')[1], route.fetch) } } }
      installDashboardService(ctx, options, { createAuth: async () => ({ status, login() { signedIn = true; return status() } }) })
    },
    openHostAdmissions: async () => {
      assert.equal(signedIn, true)
      return { binding: async () => ({ clientId: 'fixture', subject: 'fixture' }), preflight: async () => { preflights++ } }
    },
    shareBackend: () => ({ restart: async () => ({}), start: async () => ({ stop() {} }), dispose() {} }),
    connectGateway: async () => ({ close() {}, advertiseServerRequests: async () => {}, onEvent() {}, onServerRequest() {},
      request: async (method, params) => {
        requests.push(method)
        if (method === 'session.create') return { session_id: 'native', stored_session_id: 'stored', info: params }
        if (method === 'session.history') return { messages: [] }
        if (method === 'slash.exec') return { output: 'ok' }
        assert.fail('Unexpected native request')
      } }),
    installConversations: async (_ctx, _config, deps) => { if (!deps.harness) conversations = deps; return {} },
    mountAgent: (ctx, options, deps) => createRuntime({ ...ctx, sessions: ctx.get('sessions'),
      sessionQuery: { readSession: async () => ({ events: [] }) } }, options,
    { ...deps, mappings: queuedMappings({ get: () => saved, put: (_id, row) => { saved = row } }) }, () => {}),
  })
  if (!atInstall) {
    assert.equal(conversations.getCatalog().some(entry => entry.model === 'sol'), false)
    const post = (route, body) => routes.get(route)(new Request('http://localhost', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    assert.equal((await post('auth/login', { consent: true })).status, 200)
    assert.equal(signedIn, true)
    f.registry.providers.openai = provider
    f.registry.models.sol = model
    await f.save()
    await pending.setPending(f.directory, 'hermes', 'model')
    assert.equal((await (await post('apply', {})).json()).perRuntime.hermes, 'applied')
  }
  const route = conversations.getCatalog().find(entry => entry.model === 'sol')
  assert.ok(route)
  const runtime = await conversations.mount({ sessionId: 'view', modelRoute: route })
  t.after(() => runtime.dispose())
  if (atInstall) {
    assert.equal(await runtime.runCommand('status', ''), 'ok')
    assert.equal(preflights, 1)
    assert.deepEqual(saved.accountIdentity, { clientId: 'fixture', subject: 'fixture' })
  } else {
    await assert.rejects(runtime.submit({ content: [{ type: 'text', text: 'hello' }] }), {
      message: 'Managed Hermes admission is unavailable; restart the Host before continuing', notDispatched: true })
    assert.deepEqual(requests, [])
    assert.equal(saved, undefined)
  }
})
