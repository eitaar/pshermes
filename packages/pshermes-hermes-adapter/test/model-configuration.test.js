import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, readdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { parse, parseDocument, stringify } from 'yaml'
import { prepareModelConfiguration, publishModelConfiguration, environment, dshSettingsSections, hasNonVolatileDshDrift } from '../src/model-configuration.js'
import { validateRegistry } from '../src/model-registry.js'
import { readinessOf } from '../src/readiness.js'
import { validateNativeConfiguration } from '../src/native-model-validation.js'
import { apply as managedDefault } from '../src/managed-default.js'
import { apply } from '../src/index.js'
import { startPi } from '../src/pi-rpc.js'
import { randomUUID } from 'node:crypto'
import * as defaultBridge from '../src/managed-default-bridge.js'
import * as defaultService from '../src/managed-default.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pshermes-models-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'central')
  const pi = join(root, 'pi')
  const hermes = join(root, 'hermes')
  const dsh = join(root, 'dsh', 'profiles', 'test', 'cordis.patch.yml')
  await Promise.all([directory, pi, hermes, join(root, 'dsh', 'profiles', 'test')].map(path => mkdir(path, { recursive: true })))
  const registry = {
    version: 1,
    providers: { river: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'RIVER_API_KEY' } },
    models: { 'river/basic': { provider: 'river', model: 'basic', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
    defaults: { pi: 'river/basic', hermes: 'river/basic', dsh: 'river/basic' },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } },
  }
  const save = () => writeFile(join(directory, 'models.yml'), stringify(registry))
  await save()
  await writeFile(join(directory, '.env'), 'RIVER_API_KEY=canonical-test-secret\nUNRELATED=central-only\n', { mode: 0o600 })
  await writeFile(dsh, '# unrelated comment\n- id: llm-pi-ai\n  config:\n    providers:\n      local:\n        api: openai-completions\n        baseURL: http://localhost:1234/v1\n        models: [{id: local-model}]\n- id: pshermes-hermes-adapter\n  config:\n    sessionId: session-test\n    customSetting: preserve\n- id: tools\n  config: {keep: true}\n')
  await writeFile(join(pi, 'models.json'), '{ // native JSONC\n "providers": {"local": {"baseUrl": "http://localhost:1234/v1", "api": "openai-completions", "models": [{"id": "local-model"}]}},\n}\n')
  await writeFile(join(pi, 'settings.json'), '{"extensions":["keep"], "defaultModel":"old"}')
  await writeFile(join(hermes, 'config.yaml'), '# keep tools\ntools: {keep: true}\nmodel: {default: old, context_length: 12345}\nproviders:\n  local: {api: "http://localhost:1234/v1", models: {local-model: {}}}\n')
  await writeFile(join(pi, '.env'), '# keep comment\nUNMANAGED=pi-only\nRIVER_API_KEY=old-key\n', { mode: 0o600 })
  await writeFile(join(hermes, '.env'), 'UNMANAGED=hermes-only\n', { mode: 0o600 })
  return { root, directory, registry, pi, hermes, dsh, save,
    env: { DSH_HOME: join(root, 'dsh'), HERMES_HOME: hermes },
  }
}
const output = (plan, suffix) => plan.writes.find(write => write.file.endsWith(suffix)).content

test('complete preflight prepares valid native files without publishing or leaking secrets into configuration', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  const pi = JSON.parse(output(plan, 'models.json'))
  assert.equal(pi.providers.river.apiKey, '$RIVER_API_KEY')
  assert.equal(pi.providers.river.models[0].id, 'basic')
  assert.equal(pi.providers.river.models[0].contextWindow, 64000)
  assert.equal(pi.providers.river.models[0].reasoning, false)
  assert.deepEqual(pi.providers.local, { baseUrl: 'http://localhost:1234/v1', api: 'openai-completions', models: [{ id: 'local-model' }] })
  const settings = JSON.parse(output(plan, 'settings.json'))
  assert.deepEqual(settings.extensions, ['keep'])
  assert.equal(settings.defaultProvider, 'river')
  const hermes = parse(output(plan, 'config.yaml'))
  assert.equal(hermes.providers.river.key_env, 'RIVER_API_KEY')
  assert.equal(hermes.model.provider, 'custom:river')
  assert.equal(hermes.model.context_length, 64000)
  assert.deepEqual(hermes.tools, { keep: true })
  const dsh = parse(output(plan, 'cordis.patch.yml'))
  assert.equal(dsh.find(row => row.id === 'pshermes-hermes-adapter').config.customSetting, 'preserve')
  assert.equal(dsh.find(row => row.id === 'llm-pi-ai').config.providers.river.apiKeyEnv, 'RIVER_API_KEY')
  for (const id of ['pshermes-managed-default-bridge', 'pshermes-managed-default']) {
    assert(dsh.some(patch => patch.insert?.some(entry => entry.id === id)), 'new native plugins require insert patches')
  }
  assert.match(output(plan, 'cordis.patch.yml'), /unrelated comment/)
  for (const write of plan.writes.filter(write => !write.file.endsWith('.env'))) assert.doesNotMatch(write.content, /canonical-test-secret|old-key/)
  assert.equal(environment(output(plan, join('pi', '.env')), 'test').UNMANAGED, 'pi-only')
  assert.equal(plan.environments.pi.RIVER_API_KEY, 'canonical-test-secret')
  assert.equal(plan.environments.pi.UNRELATED, undefined)
  assert.equal((await readFile(join(f.pi, '.env'), 'utf8')).includes('old-key'), true)
})

test('central ChatGPT configuration projects Pi without an API key or fabricated OAuth grant', async t => {
  const f = await fixture(t)
  f.registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  f.registry.models['openai/sol'] = { provider: 'openai', model: 'gpt-6.1-sol', exclude: ['hermes'],
    capabilities: { input: ['text'], contextWindow: 500000, maxTokens: 128000, reasoning: ['high'] },
    native: { pi: { reasoning: { high: 'high' } }, dsh: { reasoning: { high: 'high' } } } }
  f.registry.defaults.pi = 'openai/sol'
  await f.save()
  const plan = await prepareModelConfiguration(f.directory)
  const provider = JSON.parse(output(plan, 'models.json')).providers.openai
  assert.equal(provider.api, 'openai-responses')
  const dshProvider = parse(output(plan, 'cordis.patch.yml')).find(row => row.id === 'llm-pi-ai').config.providers.openai
  assert.equal(dshProvider.apiKeyEnv, 'PSHERMES_CHATGPT_ACCESS')
  assert.deepEqual(dshProvider.retryPolicy, { mode: 'normal', maxRetries: 0 })
  assert.equal(Object.hasOwn(provider, 'apiKey'), false)
  assert.equal(JSON.parse(output(plan, 'settings.json')).defaultProvider, 'openai')
  assert.deepEqual(plan.environments.pi, { RIVER_API_KEY: 'canonical-test-secret' })
  assert(plan.writes.every(write => !/\$undefined|undefined=|refreshToken|accessToken/.test(write.content)))
  // A chatgpt-referencing install is not ready to mount until its account is stored, so it never
  // reaches a first publication from the dashboard either.
  assert.equal((await readinessOf({ modelRegistryDir: f.directory }, { env: {} })).state, 'uninitialized')
  await publishModelConfiguration(plan)
  assert((await prepareModelConfiguration(f.directory)).writes.every(write => write.before === write.content))
  for (const patch of [
    { apiKeyEnv: 'RIVER_API_KEY' }, { auth: 'unknown' }, { api: 'openai-completions' },
    { baseUrl: 'https://foreign.invalid/v1' }, { native: { pi: 'alias' } },
  ]) {
    const invalid = structuredClone(f.registry)
    Object.assign(invalid.providers.openai, patch)
    assert.throws(() => validateRegistry(invalid, { RIVER_API_KEY: 'fixture' }), /Model configuration:/)
  }
})

test('a chatgpt-referencing install without a stored account is uninitialized, never active', async t => {
  const { createCentralAuth } = await import('../src/central-auth.js')
  const { openAuthStore } = await import('../src/central-auth-store.js')
  const f = await fixture(t)
  f.registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  // Only a referenced provider needs an account: registration alone routes nothing.
  f.registry.models['openai/sol'] = { provider: 'openai', model: 'gpt-6.1-sol', exclude: ['pi', 'hermes'],
    capabilities: { input: ['text'], contextWindow: 500000, maxTokens: 128000, reasoning: [] } }
  await f.save()
  const directory = join(f.directory, '.pshermes-auth')
  const nativeFiles = [f.dsh, join(f.pi, 'models.json'), join(f.hermes, 'config.yaml')]
  const nativeBefore = await Promise.all(nativeFiles.map(path => readFile(path, 'utf8')))
  // What this proves: an install that references a ChatGPT provider and has no stored account is
  // classified uninitialized, never active or stale, and classification writes no native file.
  // It does NOT prove classification avoids opening the store: the default authStatus path calls
  // createCentralAuth, which initializes a fresh store. The absence check below therefore runs
  // BEFORE any classification, and the non-stored states are injected via authStatus.
  await assert.rejects(stat(directory), { code: 'ENOENT' })
  const auth = await createCentralAuth({ directory, provider: {
    login: async () => ({ clientId: 'fixture-client', issuer: 'https://auth.openai.com', subject: 'fixture', email: '',
      tokens: { accessToken: 'dummy-access', refreshToken: 'dummy-refresh', idToken: 'dummy-id',
        expiresAt: 1, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }),
    refresh: async () => { throw new Error('classification must not refresh') },
  } })
  const refuse = async state => {
    assert.equal((await readinessOf({ modelRegistryDir: f.directory }, { env: {}, authStatus: async () => ({ state }) })).state,
      'uninitialized')
    assert.deepEqual(await Promise.all(nativeFiles.map(path => readFile(path, 'utf8'))), nativeBefore)
  }
  await refuse('signed-out')
  await auth.login({ expectedGeneration: (await auth.status()).generation })
  const before = await readFile(join(directory, 'state.json'), 'utf8')
  // A stored account with nothing published yet is drift to publish, so classification reads that
  // store: a stored account is not silently treated as an unpublished install.
  assert.equal((await readinessOf({ modelRegistryDir: f.directory }, { env: {} })).state, 'stale')
  assert.equal(await readFile(join(directory, 'state.json'), 'utf8'), before, 'classification does not publish')
  const store = await openAuthStore(directory)
  await store.transaction(tx => tx.commit({ ...tx.state, registrations: { ...tx.state.registrations,
    [tx.state.active]: { ...tx.state.registrations[tx.state.active], attempt: { kind: 'refresh', id: 'uncertain' } } } }))
  await refuse('reauth-required')
})

test('ChatGPT Hermes becomes a native key_cmd provider without touching the native default', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  const originalHome = await readFile(join(f.hermes, 'config.yaml'), 'utf8')
  f.registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  f.registry.models['openai/sol'] = { provider: 'openai', model: 'gpt-6.1-sol', exclude: ['pi', 'dsh'],
    capabilities: { input: ['text'], contextWindow: 500000, maxTokens: 128000, reasoning: ['high'] },
    native: { hermes: { reasoning: { high: 'high' } } } }
  f.registry.models['openai/astra'] = { ...structuredClone(f.registry.models['openai/sol']), model: 'gpt-6-astra' }
  f.registry.models['openai/astra'].capabilities.contextWindow = 400000
  f.registry.defaults.hermes = 'openai/astra'
  await f.save()
  const plan = await prepareModelConfiguration(f.directory)
  const content = output(plan, 'config.yaml')
  const config = parse(content)
  // The managed route is an ordinary provider row: hermes mints the credential via key_cmd.
  assert.ok(Object.keys(config.providers).includes('openai'))
  assert.equal(config.providers.openai.base_url, 'https://api.openai.com/v1')
  assert.equal(config.providers.openai.api_mode, 'codex_responses')
  assert.match(config.providers.openai.key_cmd, /hermes-auth-helper/)
  assert.equal(config.providers.openai.key_env, '')
  assert.equal(config.providers.openai.api_key, '')
  assert.deepEqual(Object.keys(config.providers.openai.models), ['gpt-6.1-sol', 'gpt-6-astra'])
  // The user's own default provider stays theirs; a managed session pins its model instead.
  assert.equal(config.model.provider, 'custom:river')
  assert.equal(config.model.default, 'basic')
  assert(!content.includes('canonical-test-secret'))
  assert.notEqual(content, originalHome)
  await publishModelConfiguration(plan)
  const changed = (await prepareModelConfiguration(f.directory)).writes.filter(write => write.before !== write.content)
  for (const write of changed) assert.equal(write.content, write.before, write.file)
  assert.deepEqual(changed.map(write => write.file), [])
})

test('publication is idempotent, records only owned fields, and preserves unrelated native model metadata', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  const piFile = join(f.pi, 'models.json')
  const native = JSON.parse(await readFile(piFile, 'utf8'))
  native.providers.river.models[0].headers = { 'X-Unmanaged': 'keep' }
  native.providers.river.models.push({ id: 'unmanaged', name: 'Keep' })
  await writeFile(piFile, JSON.stringify(native))
  const plan = await prepareModelConfiguration(f.directory)
  await publishModelConfiguration(plan)
  const next = await prepareModelConfiguration(f.directory)
  assert.equal(next.writes.every(write => write.before === write.content), true)
  const projected = JSON.parse(output(next, 'models.json'))
  assert.deepEqual(projected.providers.river.models[0].headers, { 'X-Unmanaged': 'keep' })
  assert.equal(projected.providers.river.models[1].id, 'unmanaged')
  const manifest = output(next, '.pshermes-model-ownership.json')
  assert.doesNotMatch(manifest, /canonical-test-secret|old-key/)
  if (process.platform !== 'win32') for (const write of next.writes) assert.equal((await stat(write.file)).mode & 0o777, 0o600)
})

test('withdrawal removes prior managed fields and scoped secrets, not unmanaged native models', async t => {
  const f = await fixture(t)
  f.registry.models['river/extra'] = { ...structuredClone(f.registry.models['river/basic']), model: 'extra', exclude: ['hermes'] }
  await f.save()
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  delete f.registry.models['river/extra']
  await f.save()
  const plan = await prepareModelConfiguration(f.directory)
  assert.deepEqual(JSON.parse(output(plan, 'models.json')).providers.river.models.map(model => model.id), ['basic'])
  assert.equal(parse(output(plan, 'config.yaml')).providers.local.models['local-model'] !== undefined, true)
})

for (const harness of ['pi', 'hermes', 'dsh']) for (const withdrawal of ['remove', 'exclude']) {
  test(`${harness} ${withdrawal} with unowned model metadata refuses before publication until explicitly migrated`, async t => {
    const f = await fixture(t)
    f.registry.models['river/extra'] = { ...structuredClone(f.registry.models['river/basic']), model: 'extra' }
    await f.save()
    const initial = await prepareModelConfiguration(f.directory)
    await publishModelConfiguration(initial)
    const file = harness === 'pi' ? join(f.pi, 'models.json') : harness === 'hermes' ? join(f.hermes, 'config.yaml') : f.dsh
    const native = harness === 'pi' ? JSON.parse(await readFile(file, 'utf8')) : parse(await readFile(file, 'utf8'))
    const provider = harness === 'dsh' ? native.find(row => row.id === 'llm-pi-ai').config.providers.river : native.providers.river
    const model = harness === 'hermes' ? provider.models.extra : provider.models.find(model => model.id === 'extra')
    model.headers = { 'X-Unmanaged': 'private-metadata-do-not-log' }
    const saveNative = () => writeFile(file, harness === 'pi' ? JSON.stringify(native) + '\n' : stringify(native))
    await saveNative()
    const originals = await Promise.all(initial.writes.map(async ({ file }) => [file, await readFile(file, 'utf8')]))
    if (withdrawal === 'remove') {
      delete f.registry.models['river/extra']
    } else {
      f.registry.models['river/extra'].exclude = [harness]
    }
    await f.save()
    // Preparation is the gate: a withdrawn model with unmanaged metadata never yields a publishable
    // plan, so nothing is written and the diagnostic carries no owner data.
    await assert.rejects(prepareModelConfiguration(f.directory), error =>
      error.message.includes(`native.${harness}`) && /withdrawn model retains unmanaged fields; explicitly migrate/.test(error.message)
      && !error.message.includes('private-metadata-do-not-log'))
    for (const [file, before] of originals) assert.equal(await readFile(file, 'utf8'), before)
    // The operator, not preflight, migrates these values before explicitly retrying.
    delete model.headers
    await saveNative()
    const repaired = await prepareModelConfiguration(f.directory)
    if (process.env.PSHERMES_DSH_ENTRY) await validateNativeConfiguration(repaired, process.env.PSHERMES_DSH_ENTRY)
    const pi = JSON.parse(output(repaired, 'models.json'))
    const hermes = parse(output(repaired, 'config.yaml'))
    const dsh = parse(output(repaired, 'cordis.patch.yml')).find(row => row.id === 'llm-pi-ai').config
    if (withdrawal === 'remove' || harness === 'pi') assert(!pi.providers.river.models.some(model => model.id === 'extra'))
    if (withdrawal === 'remove' || harness === 'hermes') assert.equal(hermes.providers.river.models.extra, undefined)
    if (withdrawal === 'remove' || harness === 'dsh') assert(!dsh.providers.river.models.some(model => model.id === 'extra'))
    await publishModelConfiguration(repaired)
    assert((await prepareModelConfiguration(f.directory)).writes.every(write => write.before === write.content))
  })
}

test('one provider projects both models to every harness independently of their routes', async t => {
  const f = await fixture(t)
  f.registry.models['river/extra'] = { ...structuredClone(f.registry.models['river/basic']), model: 'extra' }
  f.registry.defaults.dsh = 'river/extra'
  await f.save()
  const first = await prepareModelConfiguration(f.directory)
  for (const harness of ['pi', 'hermes', 'dsh']) {
    assert.deepEqual(first.entries[harness].map(entry => [entry.providerId, entry.provider, entry.model]),
      ['basic', 'extra'].map(model => ['river', harness === 'hermes' ? 'custom:river' : 'river', model]))
    assert.deepEqual(first.environments[harness], { RIVER_API_KEY: 'canonical-test-secret' })
  }
  for (const provider of [
    JSON.parse(output(first, 'models.json')).providers.river,
    parse(output(first, 'config.yaml')).providers.river,
    parse(output(first, 'cordis.patch.yml')).find(row => row.id === 'llm-pi-ai').config.providers.river,
  ]) assert.deepEqual(Array.isArray(provider.models) ? provider.models.map(model => model.id) : Object.keys(provider.models), ['basic', 'extra'])
  await f.save()
  const swapped = await prepareModelConfiguration(f.directory)
  assert.deepEqual(swapped.entries, first.entries)
  assert.deepEqual(swapped.environments, first.environments)
  for (const suffix of ['models.json', 'settings.json', 'config.yaml']) assert.equal(output(swapped, suffix), output(first, suffix))
  const dsh = parse(output(swapped, 'cordis.patch.yml'))
  assert.deepEqual(dsh.find(row => row.id === 'llm-pi-ai'), parse(output(first, 'cordis.patch.yml')).find(row => row.id === 'llm-pi-ai'))
})

test('a loopback local provider also projects the Chat Completions row Hermes needs', async t => {
  const f = await fixture(t)
  f.registry.providers.pshermes = { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' }
  f.registry.models.local = { ...structuredClone(f.registry.models['river/basic']), provider: 'pshermes', model: 'work/a' }
  await f.save()
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=canonical-test-secret\nLOCAL_INFERENCE=fixture-local-key\n', { mode: 0o600 })
  const providers = parse(output(await prepareModelConfiguration(f.directory), 'config.yaml')).providers
  assert.ok(providers['pshermes-chat'])
  assert.equal(providers.pshermes.api_mode, 'codex_responses')
  // The connection's Chat Completions models cannot ride the Responses-only default row.
  assert.deepEqual({ ...providers['pshermes-chat'], models: undefined },
    { name: 'pshermes-chat', api: 'http://127.0.0.1:43210/v1', base_url: 'http://127.0.0.1:43210/v1',
      transport: 'chat_completions', api_mode: 'chat_completions', key_env: 'LOCAL_INFERENCE',
      api_key: '', key_cmd: '', enabled: true, discover_models: false, models: undefined })
  assert.equal(providers['river-chat'], undefined)
})

test('the stopped-Host cutover withdraws only the owned pshermes row, never its default or other harnesses', async t => {
  const f = await fixture(t)
  f.registry.providers.pshermes = { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' }
  f.registry.models.local = { ...structuredClone(f.registry.models['river/basic']), provider: 'pshermes', model: 'work/a' }
  f.registry.defaults.dsh = 'local'
  await f.save()
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=canonical-test-secret\nLOCAL_INFERENCE=fixture-local-key\n', { mode: 0o600 })
  const original = await prepareModelConfiguration(f.directory)
  await publishModelConfiguration(original)
  const doc = parseDocument(await readFile(f.dsh, 'utf8'))
  const adapter = doc.contents.items.find(row => row.get('id') === 'pshermes-hermes-adapter')
  adapter.setIn(['config', 'localProviderDirectory'], f.directory)
  await writeFile(f.dsh, doc.toString())
  const cutover = await prepareModelConfiguration(f.directory)
  const projected = parse(output(cutover, 'cordis.patch.yml')).find(row => row.id === 'llm-pi-ai').config.providers
  assert.deepEqual(Object.keys(projected).sort(), ['local', 'river'])
  assert.deepEqual(Object.keys(dshSettingsSections(cutover).providers), ['river'])
  assert.deepEqual(dshSettingsSections(cutover).default, { provider: 'pshermes', model: 'work/a' })
  for (const suffix of ['models.json', 'settings.json', 'config.yaml']) assert.equal(output(cutover, suffix), output(original, suffix))
  const stock = doc.contents.items.find(row => row.get('id') === 'llm-pi-ai')
  stock.setIn(['config', 'providers', 'pshermes', 'timeoutMs'], 9000)
  await writeFile(f.dsh, doc.toString())
  await assert.rejects(prepareModelConfiguration(f.directory), /unmanaged/)
  stock.deleteIn(['config', 'providers', 'pshermes', 'timeoutMs'])
  await writeFile(f.dsh, doc.toString())
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  assert.ok((await prepareModelConfiguration(f.directory)).writes.every(w => w.before === w.content))
})

test('dshSettingsSections yields the volatile provider and default namespaces from the plan', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  f.registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  f.registry.models['openai/sol'] = { provider: 'openai', model: 'sol', exclude: ['hermes'],
    capabilities: { input: ['text'], contextWindow: 500000, maxTokens: 128000, reasoning: ['high'] },
    native: { pi: { reasoning: { high: 'high' } }, dsh: { reasoning: { high: 'high' } } } }
  f.registry.defaults.dsh = 'openai/sol'
  await f.save()
  const plan = await prepareModelConfiguration(f.directory)
  const sections = dshSettingsSections(plan)
  assert.deepEqual(Object.keys(sections.providers), ['river', 'openai'])
  assert.deepEqual(sections.providers.river.models.map(model => model.id), ['basic'])
  assert.deepEqual(sections.providers.openai.models.map(model => model.id), ['sol'])
  // Each namespace is the plan's own projection of the managed rows, not a second projection.
  const projected = parse(output(plan, 'cordis.patch.yml')).find(row => row.id === 'llm-pi-ai').config.providers
  for (const provider of ['river', 'openai']) assert.deepEqual(sections.providers[provider], projected[provider])
  assert.deepEqual(sections.default, { provider: 'openai', model: 'sol' })
})

test('dshSettingsSections replaces the whole providers namespace', async t => {
  const f = await fixture(t)
  // The owner hand-added a provider the registry does not know, and a field inside a managed one;
  // raw preflight keeps both, so the namespace Apply writes back has to be the managed set alone.
  await writeFile(f.dsh, '# unrelated comment\n- id: llm-pi-ai\n  config:\n    providers:\n      ghost:\n        api: openai-completions\n        baseURL: http://localhost:9999/v1\n        models: [{id: ghost-model}]\n      river:\n        timeoutMs: 5000\n- id: pshermes-hermes-adapter\n  config:\n    sessionId: session-test\n')
  const plan = await prepareModelConfiguration(f.directory)
  const projected = parse(output(plan, 'cordis.patch.yml')).find(row => row.id === 'llm-pi-ai').config.providers
  assert.deepEqual(Object.keys(projected), ['ghost', 'river'])
  assert.equal(projected.river.timeoutMs, 5000)
  const sections = dshSettingsSections(plan)
  assert.deepEqual(Object.keys(sections.providers), ['river'])
  assert.equal(Object.hasOwn(sections.providers.river, 'timeoutMs'), false)
})

test('dshSettingsSections reports no default when the default row carries no config', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  const withoutConfig = editedDsh(plan, document => dshRow(document, 'agent-default-model').delete('config'))
  // configOf would fill an empty object, so an absent config must be detected on the node itself.
  assert.equal(dshSettingsSections(withoutConfig).default, undefined)
  assert.deepEqual(Object.keys(dshSettingsSections(plan).providers), ['river'])
})

test('dshSettingsSections reports no providers when the row has no providers mapping', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  // An absent config or an absent providers key is a namespace the caller must fall back on; a
  // present but empty providers mapping is still the namespace the plan projects.
  const withoutProviders = editedDsh(plan, document => dshRow(document, 'llm-pi-ai').get('config', true).delete('providers'))
  assert.equal(dshSettingsSections(withoutProviders).providers, undefined)
  const withoutConfig = editedDsh(plan, document => dshRow(document, 'llm-pi-ai').delete('config'))
  assert.equal(dshSettingsSections(withoutConfig).providers, undefined)
  const emptyProviders = editedDsh(plan, document => dshRow(document, 'llm-pi-ai').set('config', document.createNode({ providers: {} })))
  assert.deepEqual(Object.keys(dshSettingsSections(emptyProviders).providers), ['river'])
})

test('dshSettingsSections keeps a managed model named toString as an ordinary entry', async t => {
  const f = await fixture(t)
  f.registry.models['river/toString'] = { ...structuredClone(f.registry.models['river/basic']), model: 'toString' }
  await f.save()
  const plan = await prepareModelConfiguration(f.directory)
  // A prototype key in the descent path must create an own field, never reach Object.prototype.
  const sections = dshSettingsSections(plan)
  assert.deepEqual(sections.providers.river.models.map(model => model.id), ['basic', 'toString'])
  assert.equal(sections.providers.river.models[1].name, 'toString')
  assert.equal(typeof Object.prototype.toString, 'function')
  assert.equal(Object.hasOwn(Object.prototype.toString, 'id'), false)
})

const dshWrite = plan => plan.writes.find(write => write.file === plan.targets.dsh)
const dshRow = (document, id) => {
  const matches = []
  const visit = items => {
    for (const item of items ?? []) {
      if (item?.get?.('id') === id) matches.push(item)
      visit(item?.get?.('insert', true)?.items)
    }
  }
  visit(document.contents.items)
  return matches[0]
}
function editedDsh(plan, edit) {
  const document = parseDocument(dshWrite(plan).content)
  edit(document)
  const write = dshWrite(plan)
  return { ...plan, writes: plan.writes.map(candidate => candidate === write ? { ...candidate, content: document.toString() } : candidate) }
}
function editedDshBefore(plan, edit) {
  const document = parseDocument(dshWrite(plan).before, { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }] })
  edit(document)
  const write = dshWrite(plan)
  return { ...plan, writes: plan.writes.map(candidate => candidate === write ? { ...candidate, before: document.toString() } : candidate) }
}

test('hasNonVolatileDshDrift is false after a pure settings-seam write and true on row-level drift', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  f.registry.providers.second = { baseUrl: 'https://second.invalid/v1', api: 'openai-completions', apiKeyEnv: 'SECOND_KEY' }
  f.registry.models['second/other'] = { ...structuredClone(f.registry.models['river/basic']), provider: 'second', model: 'other' }
  f.registry.defaults.dsh = 'second/other'
  await f.save()
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=canonical-test-secret\nSECOND_KEY=second-secret\n', { mode: 0o600 })
  const plan = await prepareModelConfiguration(f.directory)
  assert.notEqual(dshWrite(plan).content, dshWrite(plan).before)
  // (a) the plan changes only providers and the default: nothing a live settings write cannot carry.
  assert.equal(hasNonVolatileDshDrift(plan), false)
  // A row-level edit in the after bytes is drift even when the volatile rows stayed equivalent.
  const disabledAdapter = editedDsh(plan, document => dshRow(document, 'pshermes-hermes-adapter').set('disabled', document.createNode(true)))
  assert.equal(hasNonVolatileDshDrift(disabledAdapter), true)
  const withoutBridge = editedDsh(plan, document => {
    document.contents.items = document.contents.items.filter(item =>
      !item?.get?.('insert', true)?.items?.some(entry => entry?.get?.('id') === 'pshermes-managed-default'))
  })
  assert.equal(hasNonVolatileDshDrift(withoutBridge), true)
  // A tag is part of the row: the projected literal and an equal-text !!js expression differ.
  const taggedName = editedDshBefore(plan, document => {
    const node = document.createNode('@pshermes/hermes-adapter/managed-default')
    node.tag = 'tag:yaml.org,2002:js'
    dshRow(document, 'pshermes-managed-default').set('name', node)
  })
  assert.match(dshWrite(taggedName).before, /!!js/)
  assert.doesNotMatch(dshWrite(taggedName).content, /!!js/)
  assert.equal(hasNonVolatileDshDrift(taggedName), true)
})

test('hasNonVolatileDshDrift reports drift when the dsh write has no before', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  const withoutProfile = { ...plan, writes: plan.writes.map(write => write.file === plan.targets.dsh ? { ...write, before: undefined } : write) }
  assert.equal(hasNonVolatileDshDrift(withoutProfile), true)
})

test('exact provider reasoning maps omit unmapped efforts instead of inventing a common scale', async t => {
  const f = await fixture(t)
  f.registry.models['river/basic'].capabilities.reasoning = ['low', 'high', 'provider-max']
  f.registry.models['river/basic'].native = { pi: { reasoning: { low: 'low', high: 'provider-max' } },
    dsh: { reasoning: { high: 'provider-max' } }, hermes: { reasoning: { low: 'low', high: 'high' } } }
  await f.save()
  const plan = await prepareModelConfiguration(f.directory)
  const pi = JSON.parse(output(plan, 'models.json')).providers.river.models[0]
  assert.equal(pi.thinkingLevelMap.high, 'provider-max')
  assert.equal(pi.thinkingLevelMap.medium, null)
  assert.equal(pi.thinkingLevelMap.max, null)
  assert.equal(JSON.parse(output(plan, 'settings.json')).defaultThinkingLevel, 'low')
  assert.deepEqual(parse(output(plan, 'cordis.patch.yml')).find(row => row.id === 'llm-pi-ai').config.providers.river.models[0].reasoningEfforts, { high: 'provider-max' })
})

const badEdits = [
  ['unknown field', registry => { registry.providers.river.apiKey = 'do-not-log' }],
  ['unknown provider', registry => { registry.models['river/basic'].provider = 'missing' }],
  ['missing model ID', registry => { registry.models['river/basic'].model = '' }],
  ['unknown protocol', registry => { registry.providers.river.api = 'invented' }],
  ['reserved environment reference', registry => { registry.providers.river.apiKeyEnv = 'NODE_OPTIONS' }],
  ['URL userinfo', registry => { registry.providers.river.baseUrl = 'https://user:do-not-log@host.invalid' }],
  ['ineligible default', registry => { registry.models['river/basic'].exclude = ['hermes'] }],
  ['unknown default', registry => { registry.defaults.dsh = 'absent' }],
  ['disabled default', registry => { registry.providers.river.enabled = false }],
  ['route exclusion', registry => { registry.models['river/basic'].exclude = ['pi']; registry.defaults.pi = 'absent' }],
  ['unsupported alias', registry => { registry.models['river/basic'].native = { pi: { model: 'not-the-wire-model' } } }],
  ['reasoning approximation', registry => { registry.models['river/basic'].native = { pi: { reasoning: { high: 'guessed' } } } }],
  ['unsupported Hermes translation', registry => { registry.models['river/basic'].capabilities.reasoning = ['provider-max']; registry.models['river/basic'].native = { hermes: { reasoning: { high: 'provider-max' } } } }],
  ['collision', registry => { registry.models['river/duplicate'] = structuredClone(registry.models['river/basic']) }],
  ['unsafe identity', registry => { registry.models['river/basic'].model = '__proto__' }],
]
for (const [name, change] of badEdits) test(`${name} refuses initialization before publication`, async t => {
  const f = await fixture(t)
  const original = await readFile(f.dsh, 'utf8')
  change(f.registry); await f.save()
  await assert.rejects(prepareModelConfiguration(f.directory), /Model configuration:/)
  assert.equal(await readFile(f.dsh, 'utf8'), original)
  await assert.rejects(readFile(join(f.directory, '.pshermes-model-ownership.json')), { code: 'ENOENT' })
})

test('empty Pi reasoning maps fail before publication even when the model-first route uses dsh', async t => {
  const f = await fixture(t)
  f.registry.models['river/basic'].native = { pi: { reasoning: {} } }
  await f.save()
  const original = await readFile(f.dsh, 'utf8')
  await assert.rejects(prepareModelConfiguration(f.directory), /Pi requires at least one representable reasoning effort/)
  assert.equal(await readFile(f.dsh, 'utf8'), original)
  await assert.rejects(readFile(join(f.directory, '.pshermes-model-ownership.json')), { code: 'ENOENT' })
  // An excluded Pi projection needs no usable Pi effort; its replacement default does.
  f.registry.models['river/basic'].exclude = ['pi']
  f.registry.models['river/pi-default'] = { ...structuredClone(f.registry.models['river/basic']), model: 'pi-default', exclude: [], native: {} }
  f.registry.defaults.pi = 'river/pi-default'
  await f.save()
  assert.equal((await prepareModelConfiguration(f.directory)).entries.pi.length, 1)
})

test('missing/empty adjacent keys reject despite matching shell credentials; disabled providers need no key', async t => {
  const f = await fixture(t)
  const before = process.env.RIVER_API_KEY
  process.env.RIVER_API_KEY = 'shell-key-must-not-help'
  t.after(() => { if (before === undefined) delete process.env.RIVER_API_KEY; else process.env.RIVER_API_KEY = before })
  for (const source of ['RIVER_API_KEY=\n', '# absent\n']) {
    await writeFile(join(f.directory, '.env'), source)
    await assert.rejects(prepareModelConfiguration(f.directory), /missing or empty required credential/)
  }
  f.registry.providers.disabled = { ...f.registry.providers.river, enabled: false, apiKeyEnv: 'NOT_PRESENT' }
  await f.save()
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=key')
  assert.equal((await prepareModelConfiguration(f.directory)).environments.pi.NOT_PRESENT, undefined)
})

test('malformed YAML/dotenv and native files are redacted and never replaced with cached configuration', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  for (const [file, content] of [[join(f.directory, 'models.yml'), 'providers: [do-not-log-secret'],
    [join(f.directory, 'models.yml'), 'version: 1\nversion: 2\n'],
    [f.dsh, '- id: pshermes-hermes-adapter\n  disabled: !!js true\n  config: {sessionId: session-test}\n'],
    [join(f.directory, '.env'), 'RIVER_API_KEY=do-not-log-secret\nRIVER_API_KEY=second'],
    [join(f.pi, 'models.json'), '{do-not-log-secret']]) {
    const original = await readFile(file, 'utf8')
    await writeFile(file, content)
    await assert.rejects(prepareModelConfiguration(f.directory), error => error.message.startsWith('Model configuration:') && !error.message.includes('do-not-log-secret'))
    await writeFile(file, original)
  }
})

test('distribution is independent of routing; exclusions scope credentials to eligible runtimes', async t => {
  const f = await fixture(t)
  f.registry.providers.second = { ...f.registry.providers.river, apiKeyEnv: 'SECOND_KEY' }
  f.registry.models['second/other'] = { ...structuredClone(f.registry.models['river/basic']), provider: 'second', model: 'other', exclude: ['pi'] }
  await f.save()
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=key\nSECOND_KEY=second-key\n')
  const plan = await prepareModelConfiguration(f.directory)
  assert.equal(plan.entries.hermes.some(entry => entry.id === 'river/basic'), true)
  assert.equal(plan.entries.dsh.some(entry => entry.id === 'river/basic'), true)
  assert.equal(plan.environments.pi.SECOND_KEY, undefined)
  assert.equal(plan.environments.hermes.SECOND_KEY, 'second-key')
  assert.equal(JSON.parse(output(plan, 'models.json')).providers.second, undefined)
})

test('an excluded or disabled provider never reaches any generated environment file', async t => {
  const f = await fixture(t)
  f.registry.providers.second = { ...f.registry.providers.river, apiKeyEnv: 'SECOND_KEY' }
  f.registry.providers.disabled = { ...f.registry.providers.river, apiKeyEnv: 'DISABLED_KEY', enabled: false }
  f.registry.models['second/other'] = { ...structuredClone(f.registry.models['river/basic']), provider: 'second', model: 'other', exclude: ['dsh', 'pi'] }
  await f.save()
  await writeFile(join(f.directory, '.env'), ['RIVER_API_KEY=canonical-test-secret', 'SECOND_KEY=second-canonical-secret', 'DISABLED_KEY=disabled-secret', ''].join(String.fromCharCode(10)), { mode: 0o600 })
  const plan = await prepareModelConfiguration(f.directory)
  // Hermes is the only harness routing a second/other model, so it alone receives that key.
  assert.equal(plan.environments.hermes.SECOND_KEY, 'second-canonical-secret')
  assert.equal(plan.environments.pi.SECOND_KEY, undefined)
  assert.equal(plan.environments.dsh.SECOND_KEY, undefined)
  assert.equal(plan.environments.hermes.DISABLED_KEY, undefined)
  for (const harness of ['pi', 'dsh', 'hermes']) assert.equal(plan.environments[harness].DISABLED_KEY, undefined)
  // A shared reference stays available to every harness that routes a model through it.
  f.registry.providers.river.apiKeyEnv = 'SECOND_KEY'
  await f.save()
  const shared = await prepareModelConfiguration(f.directory)
  for (const harness of ['pi', 'hermes', 'dsh']) assert.equal(shared.environments[harness].SECOND_KEY, 'second-canonical-secret')
  assert.deepEqual(shared.environments.pi, { SECOND_KEY: 'second-canonical-secret' })
})

// The launcher's scoped child environment died with the CLI: the plugin supplies the same two
// buckets to its own children, and that scoping is pinned in configuration-snapshot.test.js
// (`unsetEnv` names every managed key; each harness's environment carries only its own).
// The CLI's "a configuration that cannot prepare never starts the Host" contract is now the
// setup route's precondition, pinned in dashboard-service.test.js
// ('dashboard setup publish reports a preparable defect without writing anything').

test('publication refuses stale inputs and failed staging; never leaves temporary credentials', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=changed')
  await assert.rejects(publishModelConfiguration(plan), /Host not started/)
  const next = await prepareModelConfiguration(f.directory)
  const original = await readFile(f.dsh, 'utf8')
  const blocked = join(f.root, 'regular-file')
  await writeFile(blocked, 'not a directory')
  next.writes.push({ file: join(blocked, 'cannot-write'), before: undefined, content: 'secret' })
  await assert.rejects(publishModelConfiguration(next), /Host not started/)
  assert.equal(await readFile(f.dsh, 'utf8'), original)
  assert.equal((await readdir(f.pi)).some(file => file.endsWith('.tmp')), false)
})

test('managed defaults keep native session selection but never persist picker changes', async () => {
  let saves = 0
  let service
  const ctx = { pshermesManagedDefault: { currentSelection: () => ({ provider: 'river', model: 'basic' }), saveSelection: () => { saves++ } },
    provide: (key, value) => { assert.equal(key, 'agentDefaultModel'); service = value } }
  managedDefault(ctx)
  assert.deepEqual(service.currentSelection(), { provider: 'river', model: 'basic' })
  await service.saveSelection({ provider: 'different', model: 'different' })
  assert.equal(saves, 0)
})

test('adapter reports a central defect through the dashboard and registers no managed service', async t => {
  const f = await fixture(t)
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=')
  // A defective registry is a state the dashboard reports, not a start-up throw: nothing
  // inference-facing registers, no harness storage opens, and the sanitized defect reaches the owner.
  const routes = new Map(), services = []
  const ctx = { get: () => undefined, provide: (key, value) => services.push([key, value]), effect: setup => { setup() },
    connection: { fetch: { register: route => routes.set(route.path, route) } }, logger: () => ({ warn() {} }) }
  const nativeFiles = () => Promise.all([join(f.pi, 'models.json'), join(f.pi, 'settings.json'), join(f.hermes, 'config.yaml'), f.dsh]
    .map(path => readFile(path, 'utf8')))
  const before = await nativeFiles()
  await apply(ctx, { sessionId: 'test', modelRegistryDir: f.directory })
  assert.ok(routes.size > 0, 'the dashboard is the only surface a defective configuration exposes')
  for (const path of routes.keys()) assert.ok(path.startsWith('/api/pshermes/dashboard/'), path)
  assert.deepEqual(services, [], 'no managed service may register from a defective configuration')
  const body = await (await routes.get('/api/pshermes/dashboard/overview').fetch(
    new Request('http://localhost/api/pshermes/dashboard/overview'))).json()
  assert.deepEqual(body.ready.state, 'validation')
  assert.match(body.ready.defect, /missing or empty/)
  assert.deepEqual(await nativeFiles(), before)
})

// The plan object legitimately carries secrets: its `environments` maps are exactly what the
// launcher used to inject, and the `.env` writes are the one place a secret belongs. What must
// never carry an inline secret is a native CONFIG file, which is the artefact publication emits.
test('published native configuration references secrets by name and never inlines them', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  const nativeConfigs = [output(plan, 'cordis.patch.yml'), output(plan, 'models.json'), output(plan, 'config.yaml')]
  for (const content of nativeConfigs) {
    assert.doesNotMatch(content, /canonical-test-secret/, 'a native config file must reference the key, not embed it')
    assert.match(content, /RIVER_API_KEY/, 'the reference the runtime resolves at admission time')
  }
  // The scoped environment and its .env projection are where the value is supposed to live.
  assert.deepEqual(plan.environments.dsh, { RIVER_API_KEY: 'canonical-test-secret' })
  assert.match(output(plan, join('generated', 'dsh.env')), /RIVER_API_KEY='?canonical-test-secret'?/)
  await assert.rejects(readFile(join(f.directory, '.pshermes-model-ownership.json')), { code: 'ENOENT' })
})

test('native Pi and dsh schemas accept generated configuration without inference', { skip: !process.env.PSHERMES_DSH_ENTRY }, async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  // The dashboard's first-publish precondition, run on exactly this plan; it reads, never writes.
  await validateNativeConfiguration(plan, process.env.PSHERMES_DSH_ENTRY)
  await assert.rejects(readFile(join(f.directory, '.pshermes-model-ownership.json')), { code: 'ENOENT' })
})

test('installed dsh composition contains both default services, including repair of old update-only rows', {
  skip: !process.env.PSHERMES_DSH_ENTRY, timeout: 60000,
}, async t => {
  const f = await fixture(t)
  await writeFile(f.dsh, await readFile(f.dsh, 'utf8') + '- id: pshermes-managed-default-bridge\n  name: "@pshermes/hermes-adapter/managed-default-bridge"\n- id: pshermes-managed-default\n  name: "@pshermes/hermes-adapter/managed-default"\n')
  const profile = dirname(f.dsh)
  await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'dsh-profile-test', private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@pshermes/hermes-adapter'] } } }))
  await mkdir(join(profile, 'node_modules/@pshermes'), { recursive: true })
  await symlink(join(dirname(dirname(process.env.PSHERMES_DSH_ENTRY)), 'node_modules/@deepseek-ai'), join(profile, 'node_modules/@deepseek-ai'), 'junction')
  await symlink(fileURLToPath(new URL('../', import.meta.url)), join(profile, 'node_modules/@pshermes/hermes-adapter'), 'junction')
  const plan = await prepareModelConfiguration(f.directory)
  await writeFile(f.dsh, output(plan, 'cordis.patch.yml'))
  const dump = spawnSync(process.execPath, [process.env.PSHERMES_DSH_ENTRY, '--profile', 'test', '--dump-config'], {
    env: { ...process.env, ...f.env }, encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024,
  })
  assert.equal(dump.status, 0, dump.stderr)
  const entries = parse(dump.stdout, { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }] })
  for (const id of ['pshermes-managed-default-bridge', 'pshermes-managed-default']) assert.equal(entries.filter(entry => entry.id === id).length, 1)
})

test('native override precedence cannot hide canonical provider settings or credentials', async t => {
  const f = await fixture(t)
  await writeFile(join(f.hermes, 'config.yaml'), stringify({ providers: { river: {
    base_url: 'https://stale.invalid', api_mode: 'wrong', name: 'wrong', api_key: 'old-key', key_cmd: 'old-command',
  } } }))
  const plan = await prepareModelConfiguration(f.directory)
  const provider = parse(output(plan, 'config.yaml')).providers.river
  assert.equal(provider.base_url, f.registry.providers.river.baseUrl)
  assert.equal(provider.api_mode, 'chat_completions')
  assert.equal(provider.name, 'river')
  assert.equal(provider.api_key, '')
  assert.equal(provider.key_cmd, '')
  await writeFile(join(f.pi, 'auth.json'), '{"river":{"type":"api_key","key":"do-not-log-secret"}}', { mode: 0o600 })
  await assert.rejects(prepareModelConfiguration(f.directory), error => /stored credentials override/.test(error.message) && !error.message.includes('do-not-log-secret'))
})

test('native dsh stored refs and scoped auth records cannot override the canonical adjacent key', async t => {
  const f = await fixture(t)
  const credentialFile = join(f.root, 'dsh', '.credentials.yaml')
  for (const stored of [{ version: 1, refs: { RIVER_API_KEY: 'do-not-log-secret' } },
    { version: 1, records: { 'llm-pi-ai/river': { kind: 'api-key', key: 'do-not-log-secret' } } }]) {
    await writeFile(credentialFile, stringify(stored), { mode: 0o600 })
    await assert.rejects(prepareModelConfiguration(f.directory), error => /stored references\/records/.test(error.message) && !error.message.includes('do-not-log-secret'))
  }
  await writeFile(credentialFile, stringify({ version: 1, refs: { UNMANAGED: 'preserve' } }))
  await prepareModelConfiguration(f.directory)
  assert.match(await readFile(credentialFile, 'utf8'), /UNMANAGED: preserve/)
})

test('managed metadata wins native modelOverrides without dropping unrelated fields', async t => {
  const f = await fixture(t)
  await writeFile(join(f.pi, 'models.json'), JSON.stringify({ providers: { river: {
    modelOverrides: { basic: { contextWindow: 1, reasoning: true, headers: { 'X-Unmanaged': 'keep' } } },
  } } }))
  const plan = await prepareModelConfiguration(f.directory)
  const provider = JSON.parse(output(plan, 'models.json')).providers.river
  assert.equal(provider.models[0].contextWindow, 64000)
  assert.deepEqual(provider.modelOverrides.basic, { headers: { 'X-Unmanaged': 'keep' } })
  await writeFile(join(f.pi, 'models.json'), JSON.stringify({ providers: { river: { headers: { Authorization: 'do-not-log-secret' } } } }))
  await assert.rejects(prepareModelConfiguration(f.directory), /authentication headers shadow canonical/)
})

test('native YAML expressions and comments survive updates in managed rows', async t => {
  const f = await fixture(t)
  await writeFile(f.dsh, '- id: llm-pi-ai\n  config:\n    providers:\n      river:\n        api: !!js openai-completions\n        timeoutMs: !!js "ctx.get(\'timeout\')"\n        models:\n          - id: basic\n            headers: {X-Extra: !!js "ctx.get(\'header\')"}\n- id: pshermes-hermes-adapter\n  config:\n    sessionId: session-test\n    cwd: !!js "ctx.get(\'cwd\')"\n- id: agent-default-model\n  config:\n    provider: !!js river\n    model: !!js basic\n')
  const plan = await prepareModelConfiguration(f.directory)
  const native = output(plan, 'cordis.patch.yml')
  assert.equal((native.match(/!!js/g) ?? []).length, 3)
  assert.match(native, /ctx.get\('timeout'\)/)
  await publishModelConfiguration(plan)
  assert.equal((await prepareModelConfiguration(f.directory)).writes.every(write => write.content === write.before), true)
})

test('real Pi loads the projected model/default and scoped credential environment without inference', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 60000,
}, async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  await publishModelConfiguration(plan)
  const pi = await startPi({ cwd: f.root, sessionId: randomUUID(), modelRoute: { provider: 'river', model: 'basic' },
    agentDir: f.pi, environment: plan.environments.pi, cliPath: process.env.PSHERMES_PI_CLI })
  try {
    const state = await pi.request('get_state')
    assert.equal(state.model.id, 'basic')
    assert.equal(state.model.provider, 'river')
    assert.equal(state.thinkingLevel, 'off')
    assert.equal(state.isStreaming, false)
  } finally { await pi.closeAndWait() }
})

test('installed Cordis resolves the isolated native default through the root read-only service', {
  skip: !process.env.PSHERMES_DSH_ENTRY,
}, async () => {
  const require = createRequire(process.env.PSHERMES_DSH_ENTRY)
  const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')))
  const ctx = new Context()
  const realm = ctx.isolate('agentDefaultModel')
  let saves = 0
  const original = realm.plugin({ name: 'fixture-native-default', apply(scoped) {
    scoped.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'river', model: 'basic' }), async saveSelection() { saves++ } })
  } })
  await original.await()
  const bridge = realm.plugin(defaultBridge)
  await bridge.await()
  const service = ctx.plugin(defaultService)
  await service.await()
  try {
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'river', model: 'basic' })
    await ctx.agentDefaultModel.saveSelection({ provider: 'other', model: 'other' })
    assert.equal(saves, 0)
    assert.equal(realm.agentDefaultModel === ctx.agentDefaultModel, false)
  } finally { await service.dispose(); await bridge.dispose(); await original.dispose() }
})

test('Hermes native provider normalizer accepts generated custom namespace and API-key reference without inference', {
  skip: !process.env.PSHERMES_HERMES_PYTHON || !process.env.PSHERMES_HERMES_SOURCE,
}, async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  const script = `import sys, json\nfrom hermes_cli.config_providers import providers_dict_to_custom_providers\nconfig = json.load(sys.stdin)\nproviders = providers_dict_to_custom_providers(config['providers'])\np = next(p for p in providers if p['provider_key'] == 'river')\nassert p['base_url'] == 'https://provider.invalid/v1'\nassert p['api_mode'] == 'chat_completions'\nassert p['key_env'] == 'RIVER_API_KEY'\nassert 'api_key' not in p and 'key_cmd' not in p\nassert p['models']['basic']['context_length'] == 64000\nassert config['model']['provider'] == 'custom:river'\n`
  const result = spawnSync(process.env.PSHERMES_HERMES_PYTHON, ['-c', script], {
    input: JSON.stringify(parse(await readFile(join(f.hermes, 'config.yaml'), 'utf8'))),
    env: { ...process.env, HERMES_HOME: f.hermes, PYTHONPATH: process.env.PSHERMES_HERMES_SOURCE }, encoding: 'utf8', timeout: 30000,
  })
  assert.equal(result.status, 0, result.stderr)
})

test('pure validation does not mutate a caller registry', async t => {
  const f = await fixture(t)
  const original = structuredClone(f.registry)
  validateRegistry(f.registry, { RIVER_API_KEY: 'key' })
  assert.deepEqual(f.registry, original)
})

test('Hermes is given the shared skill root dsh and Pi already read', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  const config = parse(output(plan, 'config.yaml'))
  // Hermes only reads HERMES_HOME/skills, so a skill that lives in the shared root is invisible
  // to its own /name resolution unless the root is declared as an external directory.
  assert.deepEqual(config.skills?.external_dirs, ['~/.agents/skills'])
})

test('a Hermes external skill directory the owner already declared is kept', async t => {
  const f = await fixture(t)
  await writeFile(join(f.hermes, 'config.yaml'), [
    '# keep tools', 'tools: {keep: true}', 'skills:', '  external_dirs:', '    - ~/my-skills', ''].join('\n'))
  const plan = await prepareModelConfiguration(f.directory)
  const config = parse(output(plan, 'config.yaml'))
  assert.deepEqual(config.skills.external_dirs, ['~/.agents/skills', '~/my-skills'])
})

test('a loopback install may declare no models and serve its defaults from the live catalog', async t => {
  const f = await fixture(t)
  f.registry.providers.pshermes = { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' }
  // The whole point of the local route: models are catalog data, not registry entries.
  f.registry.providers = { pshermes: f.registry.providers.pshermes }
  f.registry.models = {}
  f.registry.defaults = { pi: 'work/a', hermes: 'work/a', dsh: 'work/a' }
  await f.save()
  await writeFile(join(f.directory, '.env'), 'LOCAL_INFERENCE=fixture-local-key\n', { mode: 0o600 })
  const document = parseDocument(await readFile(f.dsh, 'utf8'))
  document.contents.items.find(row => row.get('id') === 'pshermes-hermes-adapter')
    .setIn(['config', 'localProviderDirectory'], f.directory)
  await writeFile(f.dsh, document.toString())

  const plan = await prepareModelConfiguration(f.directory)

  // Pi: one provider row pointing at the loopback, its default naming a catalog model.
  const pi = JSON.parse(output(plan, 'models.json'))
  assert.equal(pi.providers.pshermes.baseUrl, 'http://127.0.0.1:43210/v1')
  assert.equal(pi.providers.pshermes.apiKey, '$LOCAL_INFERENCE')
  const settings = JSON.parse(output(plan, 'settings.json'))
  assert.equal(settings.defaultProvider, 'pshermes')
  assert.equal(settings.defaultModel, 'work/a')

  // Hermes: the Responses row plus the Chat Completions companion, no key_cmd to the Host.
  const hermes = parse(output(plan, 'config.yaml'))
  assert.equal(hermes.model.provider, 'custom:pshermes')
  assert.equal(hermes.model.default, 'work/a')
  assert.equal(hermes.providers.pshermes.key_cmd, '')
  assert.equal(hermes.providers['pshermes-chat'].key_cmd, '')

  // dsh is the exception: registerLocalSender serves its models through a registered adapter, so
  // no loopback provider row is written and a previously projected one is withdrawn.
  const dsh = parse(output(plan, 'cordis.patch.yml'))
  const providers = dsh.find(row => row.id === 'llm-pi-ai').config.providers ?? {}
  assert.deepEqual(Object.keys(providers).filter(id => id.startsWith('pshermes')), [])
  assert.deepEqual(dsh.find(row => row.id === 'agent-default-model').config,
    { provider: 'pshermes', model: 'work/a' })

  // The route is recognised without a single projected pshermes model entry.
  assert.equal(plan.localDsh?.directory, f.directory)
  assert.equal(plan.localDsh?.inferenceKey, 'fixture-local-key')
  assert.deepEqual(plan.entries.pi, [])
  assert.deepEqual(plan.entries.dsh.filter(entry => entry.provider === 'pshermes'), [])
  assert.equal(environment(output(plan, join('pi', '.env')), 'test').LOCAL_INFERENCE, 'fixture-local-key')
})

test('a harness with no declared model needs a loopback provider to serve its default', async t => {
  const f = await fixture(t)
  f.registry.models = {}
  f.registry.defaults = { pi: 'work/a', hermes: 'work/a', dsh: 'work/a' }
  await f.save()
  await assert.rejects(prepareModelConfiguration(f.directory),
    /defaults\.pi: no declared model and no pshermes loopback provider/)
})

test('a declared default must still be one of that harness\'s models when models are declared', async t => {
  const f = await fixture(t)
  f.registry.defaults.pi = 'river/absent'
  await f.save()
  await assert.rejects(prepareModelConfiguration(f.directory), /defaults\.pi: default must reference an enabled eligible model/)
})
