import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { stringify } from 'yaml'
import { installDashboardService } from '../src/dashboard-service.js'
import * as engine from '../src/apply-engine.js'
import { isInheritedPiWorkOnly } from '../src/pi-runtime.js'
import { dshSeedDelayMs, grouped } from '../src/index.js'
import { localPickerEntry, siwcName } from '@pshermes/provider/local-model-capabilities'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'
import { dshDefaultRoute, repairProfilePatch, seedDshDefault } from '../src/dsh-default.js'
import { createConfigurationSnapshot } from '../src/configuration-snapshot.js'
import { installDshManagedKeys } from '../src/dsh-auth.js'
import { readinessOf, orUndefined, referencedChatgptProviders, absoluteDirectoryDefect } from '../src/readiness.js'
import { queuedMappings } from '../fixtures/queued-mappings.mjs'

// Exercise the complete installed entry with Host services substituted, as in index-apply.test.js.
const source = (await readFile(new URL('../src/index.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const body = source.slice(source.indexOf('export async function apply('), source.indexOf('\n/**\n * The seat'))
  .replace('export async function apply', 'async function apply')
async function start(t, directory, overrides = {}, config = {}, services = {}) {
  let stream
  const disposers = []
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose?.() })
  const host = { credentials: { resolve: async () => undefined }, agents: { list: () => [], get: () => ({ status: 'running' }) },
    sessions: { get: () => ({ header: { cwd: 'fixture' } }) }, ...services }
  const ctx = { get: key => host[key], provide: (key, value) => { host[key] = value },
    on: (_event, callback) => { stream = callback; return () => {} }, effect: setup => disposers.push(setup()), logger: () => ({ warn() {} }) }
  const mappings = queuedMappings({ entries: () => [], views: () => [], rememberView: async () => {} })
  mappings.close = () => {}
  // Installed fixtures model an owner who already signed in; P1-3 classifies a missing sign-in as uninitialized.
  const signedIn = (config, options) => readinessOf(config, { ...options, authStatus: async () => ({ state: 'stored' }) })
  const dependencies = { ...engine, isInheritedPiWorkOnly, createConfigurationSnapshot, prepareModelConfiguration,
    dshDefaultRoute, repairProfilePatch, seedDshDefault, dshSeedDelayMs,
    localNativeProvider: value => value === 'hermes' ? 'custom:pshermes' : 'pshermes', CHAT_ROW: '-chat', grouped, localPickerEntry, siwcName,
    allowedEfforts: () => ['off'],
    createPiRuntime: () => ({ dispose() {}, start: async () => {} }),
    readinessOf: signedIn, orUndefined, isAbsolute, referencedChatgptProviders,
    defaultModelRegistryDir: () => assert.fail('only an unset-directory start derives the default'),
    openStartupLock: async () => ({ acquire() {}, release() {} }),
    hostModule: async () => ({ isAgentLoopRequest: () => true }), openMappings: async () => mappings, createHermesLocalModels: () => ({ read: async () => undefined }),
    installDshManagedKeys,
    // The loopback route is reachable as soon as the registry declares it; its HTTP surface has its
    // own tests, so the installed-startup harness only has to let the mount continue.
    installProviderHostRoutes() {},
    // The Host-served loopback has its own tests; this harness only has to let the mount continue.
    installLocalProvider: async () => ({ state: 'listening' }),
    registerHermesModelRoutes: async () => {},
    shareBackend: () => ({ dispose() {} }), startBackend() {}, discoverBackend() {}, connectGateway() {},
    installDashboardService() {}, installConversations: async () => ({ release() {} }),
    openChangeStore: async () => ({ close() {} }), createPiChanges: () => ({}),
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
      example: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'KEY' },
      openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' } },
    models: { basic: { provider: 'example', model: 'basic', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } },
      sol: { provider: 'openai', model: 'sol', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
    defaults: { pi: 'basic', hermes: 'basic', dsh: 'sol' },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } } }
  configure?.(registry)
  const save = () => writeFile(join(directory, 'models.yml'), stringify(registry))
  await save()
  await writeFile(join(directory, '.env'), 'KEY=fixture\nLOCAL_INFERENCE=local-inference-key\n', { mode: 0o600 })
  await writeFile(dsh, ['- id: llm-pi-ai', '  config: { providers: {} }', '- id: pshermes-hermes-adapter', '  config:',
    `    localProviderDirectory: ${JSON.stringify(directory)}`, ''].join('\n'))
  const plan = await prepareModelConfiguration(directory)
  const snapshot = createConfigurationSnapshot(plan)
  // Setup publishes the first configuration; apply only ever recovers a published one.
  await publishModelConfiguration(plan)
  const applyEngine = engine.createApplyEngine({ directory, snapshot, deps: { isIdle: async () => true,
    restartHermesBackend: async () => ({ ok: true }) } })
  assert.equal((await applyEngine.requestApply()).ok, true)
  return { directory, registry, save, dsh, applyEngine }
}

// A drifted native file records no hold any more: readiness reports it and the Host still mounts.
test('index dsh startup seeds the dsh default once through the configuration editor', async t => {
  const f = await fixture(t)
  const edits = []
  const configEditor = {
    configuration: () => [{ entry: { options: { id: 'agent-default-model' } },
      inherited: { provider: 'deepseek-official', model: 'deepseek-flash' }, override: {} }],
    edit: async (_entry, change) => { edits.push(change({}, {})) },
  }
  await start(t, f.directory, {}, {}, { configEditor })
  // The seed waits for the mount to finish: dsh's editor answers only once the profile settled.
  assert.deepEqual(edits, [], 'the mount does not wait for the editor')
  await new Promise(resolve => setTimeout(resolve, dshSeedDelayMs + 300))
  // The registry's dsh default is a declared ChatGPT model, so it lands in the one plan group.
  assert.deepEqual(edits, [{ provider: 'pshermes', model: 'sol' }])
})

// Measured on dsh 0.2.2-rc.5: the editor's own edit waits for the profile to settle, so a mount that
// awaited it bound its port and never printed the address. A dead seed must not do that again.
test('index dsh startup mounts even when the default-model seed never answers', async t => {
  const f = await fixture(t)
  const asked = []
  const dashboards = []
  const outcome = await Promise.race([
    start(t, f.directory, { seedDshDefault: options => { asked.push(options); return new Promise(() => {}) },
      installDashboardService: (_ctx, input) => dashboards.push(input) }).then(() => 'mounted'),
    new Promise(resolve => setTimeout(() => resolve('blocked'), 4000)),
  ])
  assert.equal(outcome, 'mounted', 'the mount waited for dsh to accept its default model')
  // The dashboard is what the owner repairs from, so it exists whatever the seed is doing.
  assert.equal(dashboards.length, 1)
  await new Promise(resolve => setTimeout(resolve, dshSeedDelayMs + 300))
  assert.equal(asked.length, 1, 'the seed is still asked for, once, after the mount')
  assert.deepEqual(asked[0].route, { provider: 'pshermes', model: 'sol' })
})

test('an install whose adapter row names no local provider directory still mounts', async t => {
  const f = await fixture(t)
  const routes = []
  const dashboards = []
  // The shipped bundle row carries no config, and pshermes no longer writes one into it.
  await start(t, f.directory, { installProviderHostRoutes: (_ctx, directory) => routes.push(directory),
    installDashboardService: (_ctx, input) => dashboards.push(input) }, { localProviderDirectory: undefined })
  assert.deepEqual(routes, [f.directory], 'the registry directory is the loopback this Host serves')
  // The dashboard offers provider additions from that same resolved directory, not the absent setting.
  assert.equal(dashboards[0].localProviderDirectory, f.directory)
})

test('index dsh startup mounts a drifted configuration for inspection instead of failing', async t => {
  const f = await fixture(t)
  // dsh's patch is no longer a target, so the drift that still means something is a Pi file.
  const piModels = join(f.directory, 'pi', 'models.json')
  await writeFile(piModels, `${await readFile(piModels, 'utf8')} `)
  const services = []
  await start(t, f.directory, { installDashboardService: (_ctx, deps) => services.push(deps) })
  assert.deepEqual(services.map(deps => deps.ready), [{ state: 'stale' }])
})

// A persisted route from before the loopback cutover names the provider its model was declared
// on; the harness could not start with it, so the mount repairs the route instead of trusting it.
for (const [harness, expected] of [['pi', 'pshermes'], ['hermes', 'custom:pshermes']]) {
  test(`installed ${harness} view starts on the loopback row even when its stored route names the upstream`, async t => {
    const { directory } = await fixture(t)
    const mounts = {}
    await start(t, directory, {
      openMappings: async () => ({ entries: () => [], views: () => [], close() {} }),
      installConversations: async (_ctx, _config, deps) => {
        await deps.mount({ sessionId: 'view', modelRoute: { model: 'basic', provider: 'example' } })
        return { release() {} }
      },
      mountAgent: async (_ctx, options, deps) => { mounts[deps.label ?? 'Hermes'] = options; return {} },
    })
    const label = harness === 'pi' ? 'Pi' : 'Hermes'
    assert.equal(mounts[label].modelRoute.provider, expected)
    assert.equal(mounts[label].modelRoute.model, 'basic')
  })
}

// A view that already runs on one of this install's own rows keeps it: rewriting the Chat
// Completions companion to the Responses row makes Hermes reject the resumed session.
test('installed hermes view keeps the local companion row its model actually speaks', async t => {
  const { directory } = await fixture(t)
  const mounts = {}
  await start(t, directory, {
    openMappings: async () => ({ entries: () => [], views: () => [], close() {} }),
    installConversations: async (_ctx, _config, deps) => {
      await deps.mount({ sessionId: 'view', modelRoute: { model: 'chat', provider: 'custom:pshermes-chat' } })
      return { release() {} }
    },
    mountAgent: async (_ctx, options, deps) => { mounts[deps.label ?? 'Hermes'] = options; return {} },
  })
  assert.equal(mounts.Hermes.modelRoute.provider, 'custom:pshermes-chat')
  assert.equal(mounts.Hermes.modelRoute.model, 'chat')
})

// A fresh Host has no verified listing, so the row decision has to ask for one instead of guessing
// that every API-key model is a Chat Completions model.
test('a new Hermes view asks the catalog for the row before falling back', async t => {
  const { directory } = await fixture(t)
  const asked = []
  let routes
  await start(t, directory, {
    openMappings: async () => ({ entries: () => [], views: () => [], close() {} }),
    createHermesLocalModels: () => ({ read: async refresh => {
      asked.push(refresh)
      return refresh ? [{ id: 'work/responses-only', endpoints: ['/v1/responses'] }] : undefined
    } }),
    installConversations: async (_ctx, _config, deps) => {
      if (deps.nativeProviderFor && !routes) routes = [await deps.nativeProviderFor('work/responses-only')]
      return { release() {} }
    },
  })
  assert.deepEqual(asked[0], true, 'the first answer comes from a refresh')
  assert.deepEqual(routes, ['custom:pshermes'], 'a Responses-only model keeps the published row')
})

// Hermes speaks one protocol per provider row, so the row follows the model's advertised
// endpoints: an API-key model that only offers Responses must not be sent to the Chat row.
test('the hermes picker picks the provider row each live model actually speaks', async t => {
  const { directory } = await fixture(t)
  const calls = []
  await start(t, directory, {
    openMappings: async () => ({ entries: () => [], views: () => [], close() {} }),
    createHermesLocalModels: () => ({ read: async () => [
      { id: 'work/responses-only', endpoints: ['/v1/responses'] },
      { id: 'work/chat-only', endpoints: ['/v1/chat/completions'] },
    ] }),
    // The Hermes install runs first; the Pi closure needs a session service this harness omits.
    installConversations: async (_ctx, _config, deps) => { if (!calls.length) calls.push(await deps.getSessionCatalog('view', true)); return { release() {} } },
  })
  const native = model => calls[0].find(entry => entry.model === model)?.nativeProvider
  assert.equal(native('work/responses-only'), 'custom:pshermes')
  assert.equal(native('work/chat-only'), 'custom:pshermes-chat')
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