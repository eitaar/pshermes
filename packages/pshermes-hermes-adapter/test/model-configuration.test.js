import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, readdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { parse, stringify } from 'yaml'
import { prepareModelConfiguration, publishModelConfiguration, environment } from '../src/model-configuration.js'
import { validateRegistry } from '../src/model-registry.js'
import { runStartup } from '../src/startup.js'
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
    modelRoutes: { basic: { harness: 'pi', provider: 'river', reasoningEfforts: ['off'] } },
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
    options: { directory, dshEntry: fileURLToPath(new URL('../src/startup.js', import.meta.url)), profile: 'test', stopped: true },
    deps: { env: { DSH_HOME: join(root, 'dsh'), HERMES_HOME: hermes }, validate: async () => {}, discover: async () => undefined },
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
  f.registry.modelRoutes['gpt-6.1-sol'] = { harness: 'pi', provider: 'openai', reasoningEfforts: ['high'] }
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
  let published = false
  // ChatGPT configuration without a stored grant refuses before publication.
  await assert.rejects(runStartup({ ...f.options, stopped: true }, { ...f.deps, publish: async () => { published = true }, launch: async () => ({}) }), /auth\//)
  assert.equal(published, false)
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

test('ChatGPT preflight reads existing grants without initialization, refresh or publication', { timeout: 180000 }, async t => {
  const { createCentralAuth } = await import('../src/central-auth.js')
  const { openAuthStore } = await import('../src/central-auth-store.js')
  const f = await fixture(t)
  f.registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  await f.save()
  const directory = join(f.directory, '.pshermes-auth')
  const nativeBefore = await Promise.all([f.dsh, join(f.pi, 'models.json'), join(f.hermes, 'config.yaml')].map(path => readFile(path, 'utf8')))
  let published = 0, launched = 0
  const deps = { ...f.deps, publish: async () => { published++ }, launch: async () => { launched++; return {} } }
  const check = () => runStartup({ ...f.options, check: true }, deps)
  await assert.rejects(check(), /auth\//)
  await assert.rejects(stat(directory), { code: 'ENOENT' })
  const auth = await createCentralAuth({ directory, provider: {
    login: async () => ({ clientId: 'fixture-client', issuer: 'https://auth.openai.com', subject: 'fixture', email: '',
      tokens: { accessToken: 'dummy-access', refreshToken: 'dummy-refresh', idToken: 'dummy-id',
        expiresAt: 1, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }),
    refresh: async () => { throw new Error('preflight must not refresh') },
  } })
  const refuse = async () => {
    await assert.rejects(check(), /auth\//)
    await assert.rejects(runStartup({ ...f.options, stopped: true }, deps), /auth\//)
    assert.equal(published + launched, 0)
    assert.deepEqual(await Promise.all([f.dsh, join(f.pi, 'models.json'), join(f.hermes, 'config.yaml')].map(path => readFile(path, 'utf8'))), nativeBefore)
  }
  await refuse()
  await auth.login({ expectedGeneration: (await auth.status()).generation })
  const before = await readFile(join(directory, 'state.json'), 'utf8')
  assert.equal((await check()).checked, true)
  assert.equal(await readFile(join(directory, 'state.json'), 'utf8'), before)
  const store = await openAuthStore(directory)
  await store.transaction(tx => tx.commit({ ...tx.state, registrations: { ...tx.state.registrations,
    [tx.state.active]: { ...tx.state.registrations[tx.state.active], attempt: { kind: 'refresh', id: 'uncertain' } } } }))
  await refuse()
  await writeFile(join(directory, 'state.json'), 'malformed')
  await refuse()
})

test('ChatGPT Hermes becomes a native key_cmd provider without touching the native default', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  const originalHome = await readFile(join(f.hermes, 'config.yaml'), 'utf8')
  f.registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  f.registry.models['openai/sol'] = { provider: 'openai', model: 'gpt-6.1-sol', exclude: ['pi', 'dsh'],
    capabilities: { input: ['text'], contextWindow: 500000, maxTokens: 128000, reasoning: ['high'] },
    native: { hermes: { reasoning: { high: 'high' } } } }
  f.registry.modelRoutes['gpt-6.1-sol'] = { harness: 'hermes', provider: 'custom:openai', reasoningEfforts: ['high'] }
  f.registry.models['openai/astra'] = { ...structuredClone(f.registry.models['openai/sol']), model: 'gpt-6-astra' }
  f.registry.models['openai/astra'].capabilities.contextWindow = 400000
  f.registry.modelRoutes['gpt-6-astra'] = { harness: 'hermes', provider: 'custom:openai', reasoningEfforts: ['high'] }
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
  f.registry.modelRoutes.extra = { harness: 'dsh', provider: 'river' }
  await f.save()
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  delete f.registry.models['river/extra']; delete f.registry.modelRoutes.extra
  await f.save()
  const plan = await prepareModelConfiguration(f.directory)
  assert.deepEqual(JSON.parse(output(plan, 'models.json')).providers.river.models.map(model => model.id), ['basic'])
  assert.equal(parse(output(plan, 'config.yaml')).providers.local.models['local-model'] !== undefined, true)
})

for (const harness of ['pi', 'hermes', 'dsh']) for (const withdrawal of ['remove', 'exclude']) {
  test(`${harness} ${withdrawal} with unowned model metadata refuses before publication until explicitly migrated`, async t => {
    const f = await fixture(t)
    f.registry.models['river/extra'] = { ...structuredClone(f.registry.models['river/basic']), model: 'extra' }
    f.registry.modelRoutes.extra = { harness: 'dsh', provider: 'river' }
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
      delete f.registry.models['river/extra']; delete f.registry.modelRoutes.extra
    } else {
      f.registry.models['river/extra'].exclude = [harness]
      if (harness === 'dsh') f.registry.modelRoutes.extra = { harness: 'pi', provider: 'river', reasoningEfforts: ['off'] }
    }
    await f.save()
    let calls = 0
    await assert.rejects(runStartup(f.options, { ...f.deps, publish: () => { calls++ }, launch: () => { calls++ } }), error =>
      error.message.includes(`native.${harness}`) && /withdrawn model retains unmanaged fields; explicitly migrate/.test(error.message)
      && !error.message.includes('private-metadata-do-not-log'))
    assert.equal(calls, 0)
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
  f.registry.modelRoutes.extra = { harness: 'dsh', provider: 'river' }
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
  f.registry.modelRoutes.basic = { harness: 'dsh', provider: 'river' }
  f.registry.modelRoutes.extra = { harness: 'pi', provider: 'river', reasoningEfforts: ['off'] }
  await f.save()
  const swapped = await prepareModelConfiguration(f.directory)
  assert.deepEqual(swapped.entries, first.entries)
  assert.deepEqual(swapped.environments, first.environments)
  for (const suffix of ['models.json', 'settings.json', 'config.yaml']) assert.equal(output(swapped, suffix), output(first, suffix))
  const dsh = parse(output(swapped, 'cordis.patch.yml'))
  assert.deepEqual(dsh.find(row => row.id === 'llm-pi-ai'), parse(output(first, 'cordis.patch.yml')).find(row => row.id === 'llm-pi-ai'))
  assert.deepEqual(dsh.find(row => row.id === 'pshermes-hermes-adapter').config.modelRoutes, f.registry.modelRoutes)
})

test('exact provider reasoning maps omit unmapped efforts instead of inventing a common scale', async t => {
  const f = await fixture(t)
  f.registry.models['river/basic'].capabilities.reasoning = ['low', 'high', 'provider-max']
  f.registry.models['river/basic'].native = { pi: { reasoning: { low: 'low', high: 'provider-max' } },
    dsh: { reasoning: { high: 'provider-max' } }, hermes: { reasoning: { low: 'low', high: 'high' } } }
  f.registry.modelRoutes.basic.reasoningEfforts = ['low', 'high']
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
  ['implicit Hermes effort fallback', registry => { registry.modelRoutes.basic = { harness: 'hermes', provider: 'custom:river' } }],
  ['URL userinfo', registry => { registry.providers.river.baseUrl = 'https://user:do-not-log@host.invalid' }],
  ['ineligible default', registry => { registry.models['river/basic'].exclude = ['hermes'] }],
  ['unknown default', registry => { registry.defaults.dsh = 'absent' }],
  ['disabled default', registry => { registry.providers.river.enabled = false }],
  ['missing route', registry => { registry.modelRoutes = {} }],
  ['unknown route', registry => { registry.modelRoutes.basic.provider = 'missing' }],
  ['route exclusion', registry => { registry.models['river/basic'].exclude = ['pi']; registry.defaults.pi = 'absent' }],
  ['unsupported alias', registry => { registry.models['river/basic'].native = { pi: { model: 'not-the-wire-model' } } }],
  ['reasoning approximation', registry => { registry.models['river/basic'].native = { pi: { reasoning: { high: 'guessed' } } } }],
  ['unsupported Hermes translation', registry => { registry.models['river/basic'].capabilities.reasoning = ['provider-max']; registry.models['river/basic'].native = { hermes: { reasoning: { high: 'provider-max' } } } }],
  ['collision', registry => { registry.models['river/duplicate'] = structuredClone(registry.models['river/basic']) }],
  ['unsafe identity', registry => { registry.models['river/basic'].model = '__proto__' }],
]
for (const [name, change] of badEdits) test(`${name} refuses initialization before publication or launch`, async t => {
  const f = await fixture(t)
  const original = await readFile(f.dsh, 'utf8')
  change(f.registry); await f.save()
  let calls = 0
  await assert.rejects(runStartup(f.options, { ...f.deps, publish: () => { calls++ }, launch: () => { calls++ } }), /Model configuration:/)
  assert.equal(calls, 0)
  assert.equal(await readFile(f.dsh, 'utf8'), original)
})

test('empty Pi reasoning maps fail before publication even when the model-first route uses dsh', async t => {
  const f = await fixture(t)
  f.registry.modelRoutes.basic = { harness: 'dsh', provider: 'river' }
  f.registry.models['river/basic'].native = { pi: { reasoning: {} } }
  await f.save()
  const original = await readFile(f.dsh, 'utf8')
  let calls = 0
  await assert.rejects(runStartup(f.options, { ...f.deps,
    publish: () => { calls++ }, launch: () => { calls++ },
  }), /Pi requires at least one representable reasoning effort/)
  assert.equal(calls, 0)
  assert.equal(await readFile(f.dsh, 'utf8'), original)
  await assert.rejects(readFile(join(f.directory, '.pshermes-model-ownership.json')), { code: 'ENOENT' })
  // An excluded Pi projection needs no usable Pi effort; its replacement default does.
  f.registry.models['river/basic'].exclude = ['pi']
  f.registry.models['river/pi-default'] = { ...structuredClone(f.registry.models['river/basic']), model: 'pi-default', exclude: [], native: {} }
  f.registry.defaults.pi = 'river/pi-default'
  f.registry.modelRoutes['pi-default'] = { harness: 'pi', provider: 'river', reasoningEfforts: ['off'] }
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
  f.registry.modelRoutes.other = { harness: 'hermes', provider: 'custom:second', reasoningEfforts: ['none'] }
  await f.save()
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=key\nSECOND_KEY=second-key\n')
  const plan = await prepareModelConfiguration(f.directory)
  assert.equal(plan.entries.hermes.some(entry => entry.id === 'river/basic'), true)
  assert.equal(plan.entries.dsh.some(entry => entry.id === 'river/basic'), true)
  assert.equal(plan.environments.pi.SECOND_KEY, undefined)
  assert.equal(plan.environments.hermes.SECOND_KEY, 'second-key')
  assert.equal(JSON.parse(output(plan, 'models.json')).providers.second, undefined)
})

test('check-only is read-only; successful startup publishes before handing scoped environment to native Host', async t => {
  const f = await fixture(t)
  const calls = []
  const deps = { ...f.deps, launch: async request => { calls.push(request); return { exitCode: 0 } } }
  assert.equal((await runStartup({ ...f.options, check: true }, deps)).checked, true)
  assert.equal(calls.length, 0)
  await assert.rejects(readFile(join(f.directory, '.pshermes-model-ownership.json')), { code: 'ENOENT' })
  await runStartup(f.options, deps)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].env.RIVER_API_KEY, 'canonical-test-secret')
  assert.equal(calls[0].env.UNRELATED, undefined)
  assert.equal(calls[0].env.PSHERMES_MODEL_CONFIG_DIR, f.directory)
  const plan = await prepareModelConfiguration(f.directory)
  assert.equal(plan.writes.every(write => write.content === write.before), true)
})

test('Host launch removes inherited managed secrets before supplying only eligible dsh credentials', async t => {
  const f = await fixture(t)
  f.registry.providers.second = { ...f.registry.providers.river, apiKeyEnv: 'SECOND_KEY' }
  f.registry.providers.disabled = { ...f.registry.providers.river, apiKeyEnv: 'DISABLED_KEY', enabled: false }
  f.registry.models['second/other'] = { ...structuredClone(f.registry.models['river/basic']), provider: 'second', model: 'other', exclude: ['dsh'] }
  f.registry.modelRoutes.other = { harness: 'pi', provider: 'second', reasoningEfforts: ['off'] }
  await f.save()
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=canonical-test-secret\nSECOND_KEY=second-canonical-secret\n', { mode: 0o600 })
  const env = { ...f.deps.env, RIVER_API_KEY: 'stale-key', SECOND_KEY: 'excluded-shell-key', DISABLED_KEY: 'disabled-shell-key', UNMANAGED: 'keep' }
  if (process.platform === 'win32') env.second_key = 'case-variant-shell-key'
  const before = { ...env }
  let captured
  await runStartup(f.options, { ...f.deps, env, launch: async request => { captured = request.env; return { exitCode: 0 } } })
  assert.equal(captured.RIVER_API_KEY, 'canonical-test-secret')
  assert.equal(Object.hasOwn(captured, 'SECOND_KEY'), false)
  assert.equal(Object.hasOwn(captured, 'DISABLED_KEY'), false)
  if (process.platform === 'win32') assert.equal(Object.hasOwn(captured, 'second_key'), false)
  assert.equal(captured.UNMANAGED, 'keep')
  assert.deepEqual(env, before, 'scoping must not mutate the parent environment')
  assert.doesNotMatch(output(await prepareModelConfiguration(f.directory), join('generated', 'dsh.env')), /SECOND_KEY|DISABLED_KEY|second-canonical-secret/)
  // A shared reference stays available when another eligible provider needs it.
  f.registry.providers.river.apiKeyEnv = 'SECOND_KEY'
  await f.save()
  await runStartup(f.options, { ...f.deps, env, launch: async request => { captured = request.env; return { exitCode: 0 } } })
  assert.equal(captured.SECOND_KEY, 'second-canonical-secret')
})

test('live native owner, missing stopped acknowledgement, wrong home/profile or native schema failure prevents all writes', async t => {
  const f = await fixture(t)
  let writes = 0
  for (const [options, deps] of [
    [{ ...f.options, stopped: false }, f.deps],
    [f.options, { ...f.deps, discover: async () => ({ owned: false }) }],
    [{ ...f.options, profile: 'wrong' }, f.deps],
    [f.options, { ...f.deps, env: { ...f.deps.env, HERMES_HOME: join(f.root, 'other') } }],
    [f.options, { ...f.deps, validate: async () => { throw new Error('native projection invalid') } }],
  ]) await assert.rejects(runStartup(options, { ...deps, publish: () => { writes++ }, launch: () => { writes++ } }))
  assert.equal(writes, 0)
})

test('publication refuses stale inputs and failed staging; never launches or leaves temporary credentials', async t => {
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

test('adapter rejects central defects before registering any managed service or opening storage', async t => {
  const f = await fixture(t)
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=')
  await assert.rejects(apply({}, { sessionId: 'test', modelRegistryDir: f.directory }), /missing or empty/)
})

test('CLI configuration failure has a nonzero exit and cannot run the Host entry', async t => {
  const f = await fixture(t)
  const marker = join(f.root, 'host-started')
  const host = join(f.root, 'host.cjs')
  await writeFile(host, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'unexpected')`)
  await writeFile(join(f.directory, '.env'), 'RIVER_API_KEY=')
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../src/startup.js', import.meta.url)),
    '--config-dir', f.directory, '--dsh-entry', host, '--profile', 'test', '--stopped'], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /missing or empty required credential/)
  await assert.rejects(readFile(marker), { code: 'ENOENT' })
})

test('native Pi and dsh schemas accept generated configuration without inference', { skip: !process.env.PSHERMES_DSH_ENTRY }, async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  await validateNativeConfiguration(plan, process.env.PSHERMES_DSH_ENTRY)
  const check = spawnSync(process.execPath, [fileURLToPath(new URL('../src/startup.js', import.meta.url)),
    '--config-dir', f.directory, '--dsh-entry', process.env.PSHERMES_DSH_ENTRY, '--profile', 'test', '--check'], {
    env: { ...process.env, ...f.deps.env }, encoding: 'utf8', timeout: 30000,
  })
  assert.equal(check.status, 0, check.stderr)
  assert.match(check.stdout, /preflight passed for pi\/hermes\/dsh/)
  assert.match(check.stdout, /Not Active/)
  assert.doesNotMatch(check.stdout + check.stderr, /canonical-test-secret/)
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
    env: { ...process.env, ...f.deps.env }, encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024,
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

test('a model routed to several harnesses projects into each of them', async t => {
  const f = await fixture(t)
  f.registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  f.registry.models['openai/sol'] = { provider: 'openai', model: 'gpt-6.1-sol',
    capabilities: { input: ['text'], contextWindow: 500000, maxTokens: 128000, reasoning: ['high'] },
    native: { pi: { reasoning: { high: 'high' } }, hermes: { reasoning: { high: 'high' } }, dsh: { reasoning: { high: 'high' } } } }
  f.registry.modelRoutes['gpt-6.1-sol'] = [
    { harness: 'hermes', provider: 'custom:openai', reasoningEfforts: ['high'] },
    { harness: 'pi', provider: 'openai', reasoningEfforts: ['high'] },
  ]
  await f.save()
  const plan = await prepareModelConfiguration(f.directory)
  // Each harness receives the model it declares, not only the harness of a single route.
  assert.deepEqual(JSON.parse(output(plan, 'models.json')).providers.openai.models.map(model => model.id), ['gpt-6.1-sol'])
  assert.deepEqual(Object.keys(parse(output(plan, 'config.yaml')).providers.openai.models), ['gpt-6.1-sol'])
  // A duplicated harness on the same model is a configuration defect, not a silent second route.
  f.registry.modelRoutes['gpt-6.1-sol'] = [
    { harness: 'pi', provider: 'openai', reasoningEfforts: ['high'] },
    { harness: 'pi', provider: 'openai', reasoningEfforts: ['high'] },
  ]
  await f.save()
  await assert.rejects(prepareModelConfiguration(f.directory), /duplicate harness route/)
})
