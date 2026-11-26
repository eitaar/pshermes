import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { stringify } from 'yaml'
import { installDashboardService } from '../src/dashboard-service.js'
import * as engine from '../src/apply-engine.js'
import { isInheritedPiWorkOnly } from '../src/pi-runtime.js'
import * as pending from '../src/pending-holds.js'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'
import { createConfigurationSnapshot } from '../src/configuration-snapshot.js'
import { installDshHoldGate, installDshManagedKeys } from '../src/dsh-auth.js'
import { readinessOf, orUndefined, referencedChatgptProviders, absoluteDirectoryDefect } from '../src/readiness.js'
import { fixture as dashboardAuth, routeMethods as dashboardRouteMethods } from '../fixtures/dashboard-auth.mjs'
import { queuedMappings } from '../fixtures/queued-mappings.mjs'

// Exercise the complete installed entry with Host services substituted, as in index-apply.test.js.
const source = (await readFile(new URL('../src/index.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const body = source.slice(source.indexOf('export async function apply('), source.indexOf('\n/**\n * The seat'))
  .replace('export async function apply', 'async function apply')
async function start(t, directory, overrides = {}, config = {}) {
  let stream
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
    hostModule: async () => ({ isAgentLoopRequest: () => true }), openMappings: async () => mappings, createHermesLocalModels: () => ({ read: async () => undefined }),
    installDshHoldGate,
    installDshManagedKeys,
    // The loopback route is reachable as soon as the registry declares it; its HTTP surface has its
    // own tests, so the installed-startup harness only has to let the mount continue.
    installProviderHostRoutes() {},
    // No real Pi child in this harness: the verification spawn is proved in pi-verification.test.js.
    verifyPiSpawn: async () => false,
    registerHermesModelRoutes: async () => {},
    shareBackend: () => ({ dispose() {} }), startBackend() {}, discoverBackend() {}, connectGateway() {},
    installDashboardService() {}, installConversations: async () => ({ release() {} }),
    openChangeStore: async () => ({ close() {} }), createPiChanges: () => ({}), createPiDeletion: () => ({}),
    ...overrides }
  await new Function(...Object.keys(dependencies), `${body}; return apply`)(...Object.values(dependencies))(ctx,
    { modelRegistryDir: directory, localProviderDirectory: directory, ...config })
  return { async stream(options = { provider: 'pshermes', model: 'basic', sessionId: 'session' }) {
    let dispatched = false
    for await (const chunk of stream(options, async function* () { yield 'sent' })) {
      dispatched = chunk === 'sent'
    }
    return dispatched
  } }
}
async function fixture(t, configure) {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-dsh-startup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pi = join(directory, 'pi'), hermes = join(directory, 'hermes'), dsh = join(directory, 'dsh.yml')
  await mkdir(pi); await mkdir(hermes)
  const registry = { version: 1,
    providers: {
      pshermes: { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
      river: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'KEY' },
      openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' } },
    models: { basic: { provider: 'river', model: 'basic', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } },
      sol: { provider: 'openai', model: 'sol', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
    defaults: { pi: 'basic', hermes: 'basic', dsh: 'sol' },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } } }
  configure?.(registry)
  const save = () => writeFile(join(directory, 'models.yml'), stringify(registry))
  await save()
  await writeFile(join(directory, '.env'), 'KEY=fixture\nLOCAL_INFERENCE=local-inference-key\n', { mode: 0o600 })
  await writeFile(dsh, ['- id: llm-pi-ai', '  config: { providers: {} }', '- id: pshermes-hermes-adapter', '  config:',
    `    localProviderDirectory: ${JSON.stringify(directory)}`, ''].join('\n'))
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
  // A republish that leaves dsh's own bytes identical needs no restart: renaming a model's wire id is
  // a catalog fact. Only a republished *different default* changes the profile the Host must adopt.
  f.registry.defaults.dsh = 'basic'
  await f.save()
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  const host = await start(t, f.directory)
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
  await start(t, undefined, { prepareModelConfiguration: unexpected, readPending: unexpected,
    clearPending: unexpected, defaultModelRegistryDir: () => defaultDirectory,
    installDashboardService: (_ctx, deps) => services.push(deps) })
  assert.equal(services.length, 1)
  assert.equal(services[0].directory, defaultDirectory)
  assert.deepEqual(services[0].ready, { state: 'uninitialized' })
  // The first publication resolves the installed dsh/Pi schemas from the Host's own entry.
  assert.equal(services[0].dshEntry, process.argv[1])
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
// An install with no managed credential has no authority hook, so its holds need a listener of their own.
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
  await start(t, './relative-config', {
    openStartupLock: () => assert.fail('a relative directory must not acquire state'),
    installDashboardService: (context, deps) => {
      received = deps
      return installDashboardService({ ...context, ...ctx }, { ...deps, applyEngine: undefined })
    } })
  assert.deepEqual(received.ready, { state: 'validation', defect: absoluteDirectoryDefect })
  assert.equal(received.directory, './relative-config')
  assert.deepEqual(registered, ['/api/pshermes/dashboard/overview'], 'only the diagnostic overview is mounted')
})

// R2-5: an enabled-but-unreferenced chatgpt provider must not open admissions before the dashboard.