import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { stringify } from 'yaml'
import { randomBytes } from 'node:crypto'
import { createRuntime } from '../src/runtime.js'
import { installDashboardService } from '../src/dashboard-service.js'
import * as engine from '../src/apply-engine.js'
import { isInheritedPiWorkOnly } from '../src/pi-runtime.js'
import * as pending from '../src/pending-holds.js'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'
import { createConfigurationSnapshot } from '../src/configuration-snapshot.js'
import { installDshAuthentication, installDshHoldGate, installDshManagedKeys } from '../src/dsh-auth.js'
import { readinessOf, orUndefined, referencedChatgptProviders, absoluteDirectoryDefect } from '../src/readiness.js'
import { fixture as dashboardAuth, routeMethods as dashboardRouteMethods } from '../fixtures/dashboard-auth.mjs'
import { queuedMappings } from '../fixtures/queued-mappings.mjs'

// Exercise the complete installed entry with Host services substituted, as in index-apply.test.js.
const source = (await readFile(new URL('../src/index.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const body = source.slice(source.indexOf('export async function apply('), source.indexOf('\n/**\n * The seat'))
  .replace('export async function apply', 'async function apply')
async function start(t, directory, overrides = {}, config = {}) {
  let stream, frozenModels
  const disposers = []
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose?.() })
  const services = { credentials: { resolve: async () => undefined }, agents: { list: () => [], get: () => ({ status: 'running' }) },
    sessions: { get: () => ({ header: { cwd: 'fixture' } }) } }
  const ctx = { get: key => services[key], provide: (key, value) => { services[key] = value },
    on: (_event, callback) => { stream = callback; return () => {} }, effect: setup => disposers.push(setup()), logger: () => ({ warn() {} }) }
  const mappings = queuedMappings({ entries: () => [], views: () => [], rememberView: async () => {} })
  mappings.close = () => {}
  // Installed fixtures model an owner who already signed in; P1-3 classifies a missing sign-in as uninitialized.
  const signedIn = (config, options) => readinessOf(config, { ...options, authStatus: async () => ({ state: 'stored' }) })
  const dependencies = { ...engine, ...pending, isInheritedPiWorkOnly, createConfigurationSnapshot, prepareModelConfiguration,
    readinessOf: signedIn, orUndefined, isAbsolute, referencedChatgptProviders,
    defaultModelRegistryDir: () => assert.fail('only an unset-directory start derives the default'),
    openStartupLock: async () => ({ acquire() {}, release() {} }),
    openHostAdmissions: async () => ({ admit: async () => ({ accessToken: 'fixture' }),
      binding: async () => ({ clientId: 'fixture', subject: 'fixture' }) }),
    hostModule: async () => ({ isAgentLoopRequest: () => true }), openMappings: async () => mappings,
    installDshAuthentication: (ctx, options) => {
      frozenModels = typeof options.models === 'function' ? options.models() : options.models
      installDshAuthentication(ctx, options)
    },
    installDshHoldGate,
    installDshManagedKeys,
    // No real Pi child in this harness: the verification spawn is proved in pi-verification.test.js.
    verifyPiSpawn: async () => false,
    guardDshAdmission: () => () => {}, registerHermesModelRoutes: async () => {},
    shareBackend: () => ({ dispose() {} }), startBackend() {}, discoverBackend() {}, connectGateway() {},
    installDashboardService() {}, installConversations: async () => ({ release() {} }),
    openChangeStore: async () => ({ close() {} }), createPiChanges: () => ({}), createPiDeletion: () => ({}),
    ...overrides }
  await new Function(...Object.keys(dependencies), `${body}; return apply`)(...Object.values(dependencies))(ctx,
    { modelRegistryDir: directory, ...config })
  return { frozenModels, async stream(options = { provider: 'openai', model: frozenModels[0], sessionId: 'session' }) {
    let dispatched = false
    for await (const _ of stream(options, async function* () { dispatched = true })) {}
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
  const plan = await prepareModelConfiguration(directory)
  const snapshot = createConfigurationSnapshot(plan)
  // Setup publishes the first configuration; apply only ever recovers a published one.
  await publishModelConfiguration(plan)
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

test('a local sender is not exposed before checking persisted holds', async t => {
  const f = await fixture(t)
  await writeFile(join(f.directory, '.pshermes-pending.json'), '{')
  let registered = false
  const overrides = {
    prepareModelConfiguration: async directory => ({
      ...await prepareModelConfiguration(directory), localDsh: { directory },
    }),
    installProviderHostRoutes(_ctx, _directory, localDsh) { registered ||= !!localDsh },
  }
  await assert.rejects(start(t, f.directory, overrides, { localProviderDirectory: f.directory }), /pending: invalid JSON/)
  assert.equal(registered, false, 'invalid pending state must refuse before registering the sender')
})

test('index default-directory startup mounts the dashboard without reading or clearing pending state', async t => {
  const defaultDirectory = await mkdtemp(join(tmpdir(), 'pshermes-default-dir-'))
  t.after(() => rm(defaultDirectory, { recursive: true, force: true }))
  const unexpected = () => assert.fail('an unpublished default directory must not touch canonical configuration')
  const services = []
  const missing = await start(t, undefined, { prepareModelConfiguration: unexpected, readPending: unexpected,
    clearPending: unexpected, defaultModelRegistryDir: () => defaultDirectory,
    installDashboardService: (_ctx, deps) => services.push(deps) })
  assert.equal(missing.frozenModels, undefined)
  assert.equal(services.length, 1)
  assert.equal(services[0].directory, defaultDirectory)
  assert.deepEqual(services[0].ready, { state: 'uninitialized' })
  // The first publication resolves the installed dsh/Pi schemas from the Host's own entry.
  assert.equal(services[0].dshEntry, process.argv[1])
})

// Setup's live seam branch is reachable only through a dep on installDashboardService's THIRD
// argument, and the uninitialized mount installs no managed keys, so a seam apply there could not
// verify a provider key that lives only in the central .env. Wiring it is a policy decision, not an
// accident: fail here rather than in a half-written profile.
test('index uninitialized startup mounts the dashboard without the first-publication live seam', async t => {
  const defaultDirectory = await mkdtemp(join(tmpdir(), 'pshermes-seam-mount-'))
  t.after(() => rm(defaultDirectory, { recursive: true, force: true }))
  const injected = []
  await start(t, undefined, { defaultModelRegistryDir: () => defaultDirectory,
    installDashboardService: (_ctx, _deps, options) => injected.push(options) })
  assert.equal(injected.length, 1, 'the uninitialized mount installs the dashboard once')
  assert.equal(injected[0]?.firstPublishLiveApply, undefined,
    'the uninitialized mount must not enable the live seam until key resolution on that mount is decided')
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

for (const failure of ['installation', 'clear']) test(`index dsh startup fails closed on ${failure}`, async t => {
  const f = await fixture(t)
  const overrides = {}
  if (failure === 'installation') overrides.installConversations = async () => { throw new Error('installation failed') }
  if (failure === 'clear') overrides.clearPending = async () => { throw new Error('clear failed') }
  await assert.rejects(start(t, f.directory, overrides), {
    installation: /installation failed/, clear: /clear failed|could not clear dsh activation/,
  }[failure])
  assert.equal((await pending.readPending(f.directory)).holds.dsh, 'model')
})

// A drifted native file and an unreadable registry used to throw. Drift now mounts as Active
// for inspection while its persisted hold refuses work; an unreadable registry is Uninitialized.
test('index dsh startup holds admissions on native drift instead of failing to start', async t => {
  const f = await fixture(t)
  await writeFile(f.dsh, (await readFile(f.dsh, 'utf8')).replace('model: sol', 'model: other'))
  const services = []
  const host = await start(t, f.directory, { installDashboardService: (_ctx, deps) => services.push(deps) })
  assert.deepEqual(services.map(deps => deps.ready), [{ state: 'stale' }])
  const { holds } = await pending.readPending(f.directory)
  // The fixture's staged publish already holds dsh at the stronger kind; drift only raises the rest.
  assert.deepEqual(holds, { pi: 'startup-drift', hermes: 'startup-drift', dsh: 'model' })
  await assert.rejects(host.stream(), { code: 'auth/pending-hold' })
})

// A hold refuses streams, not credential resolution. A mixed mount mid-drift therefore still answers
// whatever dsh asks, so the unadopted projection must not be reachable from the override.
test('index dsh startup withholds the managed-key projection from a stale mixed mount', async t => {
  // chatgpt + api-key in one plan: the chatgpt branch mounts the combined override.
  const f = await fixture(t, registry => {
    registry.models.basic.provider = 'river'
    registry.defaults = { pi: 'basic', hermes: 'basic', dsh: 'sol' }
  })
  await writeFile(f.dsh, (await readFile(f.dsh, 'utf8')).replace('model: sol', 'model: other'))
  const services = []
  const installed = []
  const host = await start(t, f.directory, {
    installDashboardService: (_ctx, deps) => services.push(deps),
    installDshAuthentication: (ctx, options) => {
      installed.push(options.environments)
      installDshAuthentication(ctx, options)
    },
  })
  assert.deepEqual(services.map(deps => deps.ready), [{ state: 'stale' }])
  assert.equal(installed.length, 1, 'the chatgpt branch still mounts for a stale mixed plan')
  assert.equal(installed[0], undefined, 'a stale mount must not hand the override an unadopted projection')
  assert.equal(host.frozenModels, undefined)
})

// An install with no managed credential has no authority hook, so its holds need a listener of their own.
test('index dsh startup installs the managed-key override for an active API-key-only mount', async t => {
  // The reviewer's scenario: this dsh was started with its own environment, so KEY exists only in
  // pshermes' central .env. Nothing in the native chain can answer it.
  const f = await fixture(t, registry => {
    delete registry.providers.openai
    registry.models = { basic: registry.models.basic }
    registry.defaults = { pi: 'basic', hermes: 'basic', dsh: 'basic' }
  })
  const resolutions = []
  const host = await start(t, f.directory, {
    installDshAuthentication: () => assert.fail('an API-key-only install must not mount managed authentication'),
    installDshManagedKeys: (ctx, options) => {
      resolutions.push(options.environments)
      installDshManagedKeys(ctx, options)
    },
  })
  assert.equal(resolutions.length, 1, 'an active api-key route installs exactly one override')
  const projected = resolutions[0]()
  assert.equal(projected.KEY, 'fixture', 'the override answers from the plan-derived central .env map')
  assert.equal(host.frozenModels, undefined, 'no managed authentication is mounted')
})

test('index dsh startup refuses API-key-only turns while a hold stands', async t => {
  const f = await fixture(t, registry => {
    delete registry.providers.openai
    registry.models = { basic: registry.models.basic }
    registry.defaults = { pi: 'basic', hermes: 'basic', dsh: 'basic' }
  })
  await writeFile(f.dsh, (await readFile(f.dsh, 'utf8')).replace('id: basic', 'id: other'))
  const services = []
  const host = await start(t, f.directory, { installDashboardService: (_ctx, deps) => services.push(deps),
    installDshAuthentication: () => assert.fail('an API-key-only install must not mount managed authentication'),
    // A stale mount is mid-drift: its hold refuses every turn, so no credential override installs.
    installDshManagedKeys: () => assert.fail('a stale mount must not install the managed-key override') })
  assert.deepEqual(services.map(deps => deps.ready), [{ state: 'stale' }])
  assert.deepEqual((await pending.readPending(f.directory)).holds,
    { pi: 'startup-drift', hermes: 'startup-drift', dsh: 'model' })
  // The refusal is the hold, not a missing credential: next must never be reached.
  await assert.rejects(host.stream({ provider: 'river', model: 'basic', sessionId: 'session' }), { code: 'auth/pending-hold' })
})

test('index dsh startup lets the owner sign in from an uninitialized dashboard', async t => {
  // A fresh install: no models.yml anywhere, so this Host mounts the dashboard only.
  const f = await dashboardAuth(t)
  const routes = new Map()
  let opened
  await start(t, f.directory, {
    installDashboardService(ctx, options) {
      ctx.connection = { fetch: { register(route) { routes.set(route.path.split('/dashboard/')[1], route.fetch) } } }
      installDashboardService(ctx, options, { createAuth: f.createAuth, openBrowser: url => { opened = url } })
    },
    // The dashboard's own routes open the store they need; an uninitialized Host has no consumer
    // for an admissions object, so nothing may be opened for it at mount time.
    openHostAdmissions: () => assert.fail('an uninitialized Host has no admission consumer yet'),
    installDshAuthentication: () => assert.fail('an uninitialized Host must not mount dsh authentication'),
    installDshManagedKeys: () => assert.fail('an uninitialized Host must not install the managed-key override'),
    registerHermesModelRoutes: async () => assert.fail('an uninitialized Host must not register model routes'),
    installConversations: async () => assert.fail('an uninitialized Host must not mount conversations'),
  })
  const post = (route, body) => routes.get(route)(new Request('http://localhost', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  assert.deepEqual([...routes.keys()].sort(), [...Object.keys(dashboardRouteMethods), 'setup/publish'].sort(),
    'an uninitialized mount offers the first publication on top of the owner routes')
  // The fresh store reports signed-out and holds no registration before the sign-in.
  assert.deepEqual((await f.auth.status()).registrations, [])
  const response = await post('auth/login', { consent: true })
  assert.equal(response.status, 200)
  // The route validated the provider's authorization URL and handed exactly that one to the browser.
  assert.equal(opened, f.authorization)
  const after = await f.auth.status()
  assert.equal(after.state, 'stored')
  assert.equal(after.registrations.length, 1, 'fix-27/28 acceptance: one sign-in is one registration')
  assert.equal(after.active, after.registrations[0].id)
  // The SIWC authorization check still refuses an untrusted URL and changes no registration.
  f.provider.login = async ({ onAuthorization }) => onAuthorization('https://other.invalid/private')
  opened = undefined
  const refused = await post('auth/login', { consent: true })
  assert.equal(refused.status, 500)
  assert.deepEqual(await refused.json(), { error: 'Authentication operation failed. Please try again.' })
  assert.equal(opened, undefined, 'an untrusted URL never reaches the browser')
  assert.equal((await f.auth.status()).registrations.length, 1)
})

test('index dsh startup shows an unreadable registry as uninitialized', async t => {  const f = await fixture(t)
  await rm(join(f.directory, 'models.yml'))
  const services = []
  const host = await start(t, f.directory, { installDashboardService: (_ctx, deps) => services.push(deps),
    installDshAuthentication: () => assert.fail('uninitialized startup must not mount dsh authentication'),
    installDshManagedKeys: () => assert.fail('uninitialized startup must not install the managed-key override'),
    registerHermesModelRoutes: async () => assert.fail('uninitialized startup must not register model routes') })
  assert.equal(host.frozenModels, undefined)
  assert.deepEqual(services.map(deps => deps.ready), [{ state: 'uninitialized' }])
  // Mounting the dashboard must not disturb the hold an earlier apply left behind.
  assert.equal((await pending.readPending(f.directory)).holds.dsh, 'model')
})

test('index dsh startup sends a signed-out chatgpt install to the dashboard', async t => {
  const f = await fixture(t)
  // A full byte match is not readiness while the account its route names is signed out.
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  const services = []
  const host = await start(t, f.directory, {
    readinessOf: (config, options) => readinessOf(config, { ...options, authStatus: async () => ({ state: 'signed-out' }) }),
    installDashboardService: (_ctx, deps) => services.push(deps),
    installDshAuthentication: () => assert.fail('a signed-out install must not mount managed authentication'),
    registerHermesModelRoutes: async () => assert.fail('a signed-out install must not register model routes') })
  assert.equal(host.frozenModels, undefined)
  assert.deepEqual(services.map(deps => deps.ready), [{ state: 'uninitialized' }])
})

test('a dsh listener registered mid-mount reads no lease yet instead of a dead binding', async t => {
  const f = await fixture(t)
  // The managed listener registers before the engine exists. Its closure must see `undefined` and
  // fall through to the persisted hold; a `let` initialized later would throw instead. That a stream
  // arriving in this window is then refused, rather than dispatched unleased, is proved on the real
  // listeners in test/dsh-auth.test.js: the gate here only reports the not-yet-ready getter.
  const atRegistration = []
  let services
  await start(t, f.directory, {
    installDshAuthentication: async (ctx, options) => {
      const { holdGate } = options
      atRegistration.push({ engine: options.applyEngine(), hold: await holdGate('dsh') })
      installDshAuthentication(ctx, options)
    },
    installDashboardService: (_ctx, deps) => { services = deps.applyEngine },
  })
  assert.equal(atRegistration.length, 1)
  assert.equal(atRegistration[0].engine, undefined, 'no lease exists while the mount is still wiring')
  // The gate answered from persisted state rather than throwing on the not-yet-assigned binding.
  assert.deepEqual(atRegistration[0].hold, { kind: 'model', message: 'モデル構成の適用待ちです' })
  assert.equal(typeof services.requestApply, 'function', 'the same getter resolves the mounted engine')
})

test('installed apply lease is shared by Hermes, Pi and dsh admissions, never legacy mounts', async t => {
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
    // dsh shares the same lease: a stream admitted mid-apply would answer from the slice being replaced.
    assert.match((await dshGate('dsh')).message, /wait for the apply to finish/i)
  } finally { await apply }
  const defaultDirectory = await mkdtemp(join(tmpdir(), 'pshermes-default-dir-'))
  t.after(() => rm(defaultDirectory, { recursive: true, force: true }))
  await start(t, undefined, { ...options, defaultModelRegistryDir: () => defaultDirectory })
  // An unpublished default directory adds the dashboard and nothing else: no apply engine, no harness.
  assert.equal(services.length, 2)
  assert.equal(services[1], undefined)
  assert.equal(mounts.length, 2)
  assert.equal(captures.length, 2)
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

// R2-6: an empty value names nothing, so it must resolve to the documented default before the lock.
test('index startup resolves an empty registry directory to the default before locking', async t => {
  const defaultDirectory = await mkdtemp(join(tmpdir(), 'pshermes-empty-env-'))
  t.after(() => rm(defaultDirectory, { recursive: true, force: true }))
  const previous = process.env.PSHERMES_MODEL_CONFIG_DIR
  process.env.PSHERMES_MODEL_CONFIG_DIR = ''
  t.after(() => { if (previous === undefined) delete process.env.PSHERMES_MODEL_CONFIG_DIR
    else process.env.PSHERMES_MODEL_CONFIG_DIR = previous })
  const locked = []
  const services = []
  await start(t, undefined, { defaultModelRegistryDir: () => defaultDirectory,
    openStartupLock: async directory => { locked.push(directory); return { acquire() {}, release() {} } },
    installDashboardService: (_ctx, deps) => services.push(deps) })
  assert.deepEqual(locked, [defaultDirectory], 'the default is what gets locked, never the empty string')
  assert.deepEqual(services.map(deps => deps.ready), [{ state: 'uninitialized' }])
  assert.equal(services[0].directory, defaultDirectory)
})

// A relative candidate names a different directory per working directory: classification, no state.
test('index startup never locks a relative registry directory and still shows the defect', async t => {
  const registered = []
  // The real service, so this proves the mounted route set and not just the `ready` value it receives.
  const ctx = { effect: fn => fn(), connection: { fetch: { register: route => registered.push(route.path) } } }
  let received
  const ready = await start(t, './relative-config', {
    openStartupLock: () => assert.fail('a relative directory must not acquire state'),
    installDashboardService: (context, deps) => {
      received = deps
      return installDashboardService({ ...context, ...ctx }, { ...deps, applyEngine: undefined })
    } })
  assert.equal(ready.frozenModels, undefined, 'no inference is exposed for an unclassifiable directory')
  assert.deepEqual(received.ready, { state: 'validation', defect: absoluteDirectoryDefect })
  assert.equal(received.directory, './relative-config')
  assert.deepEqual(registered, ['/api/pshermes/dashboard/overview'], 'only the diagnostic overview is mounted')
})

// R2-5: an enabled-but-unreferenced chatgpt provider must not open admissions before the dashboard.
test('index startup mounts an unreferenced chatgpt provider without opening admissions', async t => {
  const f = await fixture(t, registry => {
    delete registry.models.sol
    registry.defaults = { pi: 'basic', hermes: 'basic', dsh: 'basic' }
  })
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  const services = []
  const host = await start(t, f.directory, {
    // Signed out: the old gate opened admissions here and threw before the dashboard could mount.
    readinessOf: (config, options) => readinessOf(config, { ...options, authStatus: async () => ({ state: 'signed-out' }) }),
    openHostAdmissions: () => assert.fail('an unreferenced provider needs no authority'),
    installDashboardService: (_ctx, deps) => services.push(deps) })
  assert.equal(host.frozenModels, undefined)
  // It IS applied — the provider is merely unreferenced, so the install is active, not uninitialized.
  assert.deepEqual(services.map(deps => deps.ready), [{ state: 'active' }])
})
