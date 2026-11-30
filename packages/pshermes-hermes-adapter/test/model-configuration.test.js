import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, readdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { parse, parseDocument, stringify } from 'yaml'
import { prepareModelConfiguration, publishModelConfiguration, environment } from '../src/model-configuration.js'
import { validateRegistry } from '../src/model-registry.js'
import { validateNativeConfiguration } from '../src/native-model-validation.js'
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
    providers: {
      // The loopback provider is the one native row every harness receives (ADR-0147).
      pshermes: { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
      example: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'EXAMPLE_API_KEY' },
    },
    // A declared model is a capability override the live catalog already serves, not a native row.
    models: { 'example/basic': { provider: 'example', model: 'basic', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
    defaults: { pi: 'example/basic', hermes: 'example/basic', dsh: 'example/basic' },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } },
  }
  const save = () => writeFile(join(directory, 'models.yml'), stringify(registry))
  await save()
  await writeFile(join(directory, '.env'), 'LOCAL_INFERENCE=local-inference-key\nEXAMPLE_API_KEY=canonical-test-secret\nUNRELATED=central-only\n', { mode: 0o600 })
  await writeFile(dsh, ['# unrelated comment', '- id: llm-pi-ai', '  config:', '    providers:', '      local:',
    '        api: openai-completions', '        baseURL: http://localhost:1234/v1', '        models: [{id: local-model}]',
    '- id: pshermes-hermes-adapter', '  config:', '    sessionId: session-test', '    customSetting: preserve',
    `    localProviderDirectory: ${JSON.stringify(directory)}`, '- id: tools', '  config: {keep: true}', ''].join('\n'))
  await writeFile(join(pi, 'models.json'), '{ // native JSONC\n "providers": {"local": {"baseUrl": "http://localhost:1234/v1", "api": "openai-completions", "models": [{"id": "local-model"}]}},\n}\n')
  await writeFile(join(pi, 'settings.json'), '{"extensions":["keep"], "defaultModel":"old"}')
  await writeFile(join(hermes, 'config.yaml'), '# keep tools\ntools: {keep: true}\nmodel: {default: old, context_length: 12345}\nproviders:\n  local: {api: "http://localhost:1234/v1", models: {local-model: {}}}\n')
  await writeFile(join(pi, '.env'), '# keep comment\nUNMANAGED=pi-only\nEXAMPLE_API_KEY=old-key\n', { mode: 0o600 })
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
  // One loopback row: Pi can only resolve its default from a model its own file declares, so the
  // row carries that one default and the catalog supplies the rest (ADR-0147).
  assert.equal(pi.providers.pshermes.baseUrl, 'http://127.0.0.1:43210/v1')
  assert.equal(pi.providers.pshermes.apiKey, '$LOCAL_INFERENCE')
  assert.deepEqual(pi.providers.pshermes.models, [{ id: 'example/basic' }])
  assert.equal(pi.providers.example, undefined)
  assert.deepEqual(pi.providers.local, { baseUrl: 'http://localhost:1234/v1', api: 'openai-completions', models: [{ id: 'local-model' }] })
  const settings = JSON.parse(output(plan, 'settings.json'))
  assert.deepEqual(settings.extensions, ['keep'])
  assert.equal(settings.defaultProvider, 'pshermes')
  assert.equal(settings.defaultModel, 'example/basic')
  const hermes = parse(output(plan, 'config.yaml'))
  assert.equal(hermes.providers.pshermes.key_env, 'LOCAL_INFERENCE')
  assert.equal(hermes.providers.example, undefined)
  assert.equal(hermes.model.provider, 'custom:pshermes')
  // A declared model still contributes the capability the catalog cannot state.
  assert.equal(hermes.model.context_length, 64000)
  assert.deepEqual(hermes.tools, { keep: true })
  const dsh = parse(output(plan, 'cordis.patch.yml'))
  assert.equal(dsh.find(row => row.id === 'pshermes-hermes-adapter').config.customSetting, 'preserve')
  assert.equal(dsh.find(row => row.id === 'llm-pi-ai').config.providers.example, undefined)
  assert.equal(dsh.find(row => row.id === 'agent-default-model').config.model, 'example/basic')
  for (const id of ['pshermes-managed-default-bridge', 'pshermes-managed-default']) {
    assert(dsh.some(patch => patch.insert?.some(entry => entry.id === id)), 'new native plugins require insert patches')
  }
  assert.match(output(plan, 'cordis.patch.yml'), /unrelated comment/)
  for (const write of plan.writes.filter(write => !write.file.endsWith('.env'))) assert.doesNotMatch(write.content, /canonical-test-secret|old-key|local-inference-key/)
  assert.equal(environment(output(plan, join('pi', '.env')), 'test').UNMANAGED, 'pi-only')
  // The loopback holds every upstream secret: one inference key is the only value written out.
  assert.deepEqual(plan.environments.pi, { LOCAL_INFERENCE: 'local-inference-key' })
  assert.equal(plan.environments.pi.EXAMPLE_API_KEY, undefined)
  assert.equal((await readFile(join(f.pi, '.env'), 'utf8')).includes('old-key'), true)
})

test('publication is idempotent, records only owned fields, and preserves unrelated native model metadata', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  const piFile = join(f.pi, 'models.json')
  const native = JSON.parse(await readFile(piFile, 'utf8'))
  native.providers.local.models.push({ id: 'unmanaged', name: 'Keep' })
  native.providers.local.timeoutMs = 1234
  await writeFile(piFile, JSON.stringify(native))
  const plan = await prepareModelConfiguration(f.directory)
  await publishModelConfiguration(plan)
  const next = await prepareModelConfiguration(f.directory)
  assert.equal(next.writes.every(write => write.before === write.content), true)
  const projected = JSON.parse(output(next, 'models.json'))
  // An unmanaged provider is never adopted or rewritten, only carried through.
  assert.deepEqual(projected.providers.local.models.map(model => model.id), ['local-model', 'unmanaged'])
  assert.equal(projected.providers.local.timeoutMs, 1234)
  const manifest = output(next, '.pshermes-model-ownership.json')
  assert.doesNotMatch(manifest, /canonical-test-secret|old-key/)
  if (process.platform !== 'win32') for (const write of next.writes) assert.equal((await stat(write.file)).mode & 0o777, 0o600)
})

test('a loopback local provider also projects the Chat Completions row Hermes needs', async t => {
  const f = await fixture(t)
  f.registry.providers.pshermes = { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' }
  f.registry.models.local = { ...structuredClone(f.registry.models['example/basic']), provider: 'pshermes', model: 'work/a' }
  await f.save()
  await writeFile(join(f.directory, '.env'), 'EXAMPLE_API_KEY=canonical-test-secret\nLOCAL_INFERENCE=fixture-local-key\n', { mode: 0o600 })
  const providers = parse(output(await prepareModelConfiguration(f.directory), 'config.yaml')).providers
  assert.ok(providers['pshermes-chat'])
  assert.equal(providers.pshermes.api_mode, 'codex_responses')
  // The connection's Chat Completions models cannot ride the Responses-only default row.
  assert.deepEqual({ ...providers['pshermes-chat'], models: undefined },
    { name: 'pshermes-chat', api: 'http://127.0.0.1:43210/v1', base_url: 'http://127.0.0.1:43210/v1',
      transport: 'chat_completions', api_mode: 'chat_completions', key_env: 'LOCAL_INFERENCE',
      api_key: '', enabled: true, discover_models: false, models: undefined })
  assert.equal(providers['example-chat'], undefined)
})

test('exact provider reasoning maps omit unmapped efforts instead of inventing a common scale', async t => {
  const f = await fixture(t)
  f.registry.models['example/basic'].capabilities.reasoning = ['low', 'high', 'provider-max']
  f.registry.models['example/basic'].native = { pi: { reasoning: { low: 'low', high: 'provider-max' } },
    dsh: { reasoning: { high: 'provider-max' } }, hermes: { reasoning: { low: 'low', high: 'high' } } }
  await f.save()
  const plan = await prepareModelConfiguration(f.directory)
  // No per-model reasoning row exists to invent a scale for; only the default's own level is set,
  // and it names a declared provider value.
  const pi = JSON.parse(output(plan, 'models.json'))
  assert.deepEqual(pi.providers.pshermes.models, [{ id: 'example/basic' }])
  assert.equal(JSON.parse(output(plan, 'settings.json')).defaultThinkingLevel, 'low')
  assert.equal(parse(output(plan, 'cordis.patch.yml')).find(row => row.id === 'llm-pi-ai').config.providers.example, undefined)
})

const badEdits = [
  ['unknown field', registry => { registry.providers.example.apiKey = 'do-not-log' }],
  ['unknown provider', registry => { registry.models['example/basic'].provider = 'missing' }],
  ['missing model ID', registry => { registry.models['example/basic'].model = '' }],
  ['unknown protocol', registry => { registry.providers.example.api = 'invented' }],
  ['reserved environment reference', registry => { registry.providers.example.apiKeyEnv = 'NODE_OPTIONS' }],
  ['URL userinfo', registry => { registry.providers.example.baseUrl = 'https://user:do-not-log@host.invalid' }],
  ['ineligible default', registry => { registry.models['example/basic'].exclude = ['hermes'] }],
  ['unknown default', registry => { registry.defaults.dsh = 'absent' }],
  ['disabled default', registry => { registry.providers.example.enabled = false }],
  ['route exclusion', registry => { registry.models['example/basic'].exclude = ['pi']; registry.defaults.pi = 'absent' }],
  ['unsupported alias', registry => { registry.models['example/basic'].native = { pi: { model: 'not-the-wire-model' } } }],
  ['reasoning approximation', registry => { registry.models['example/basic'].native = { pi: { reasoning: { high: 'guessed' } } } }],
  ['unsupported Hermes translation', registry => { registry.models['example/basic'].capabilities.reasoning = ['provider-max']; registry.models['example/basic'].native = { hermes: { reasoning: { high: 'provider-max' } } } }],
  ['collision', registry => { registry.models['example/duplicate'] = structuredClone(registry.models['example/basic']) }],
  ['unsafe identity', registry => { registry.models['example/basic'].model = '__proto__' }],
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
  f.registry.models['example/basic'].native = { pi: { reasoning: {} } }
  await f.save()
  const original = await readFile(f.dsh, 'utf8')
  await assert.rejects(prepareModelConfiguration(f.directory), /Pi requires at least one representable reasoning effort/)
  assert.equal(await readFile(f.dsh, 'utf8'), original)
  await assert.rejects(readFile(join(f.directory, '.pshermes-model-ownership.json')), { code: 'ENOENT' })
  // The default carries its own capability override, so the registry may declare a model whose
  // native reasoning map names no usable Pi effort as long as no harness default needs it.
  delete f.registry.models['example/basic']
  f.registry.models['example/pi-default'] = { provider: 'example', model: 'pi-default',
    capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } }
  f.registry.defaults = { pi: 'example/pi-default', hermes: 'example/pi-default', dsh: 'example/pi-default' }
  await f.save()
  assert.equal((await prepareModelConfiguration(f.directory)).entries.pi.length, 1)
})

test('missing/empty adjacent keys reject despite matching shell credentials', async t => {
  const f = await fixture(t)
  const before = process.env.EXAMPLE_API_KEY
  process.env.EXAMPLE_API_KEY = 'shell-key-must-not-help'
  t.after(() => { if (before === undefined) delete process.env.EXAMPLE_API_KEY; else process.env.EXAMPLE_API_KEY = before })
  for (const source of ['LOCAL_INFERENCE=local-inference-key\nEXAMPLE_API_KEY=\n', 'LOCAL_INFERENCE=local-inference-key\n# absent\n']) {
    await writeFile(join(f.directory, '.env'), source)
    await assert.rejects(prepareModelConfiguration(f.directory), /missing or empty required credential/)
  }
  await f.save()
  await writeFile(join(f.directory, '.env'), 'EXAMPLE_API_KEY=key\nLOCAL_INFERENCE=local-inference-key\n')
  // Only the loopback key reaches a harness environment; a per-upstream key never does.
  assert.equal((await prepareModelConfiguration(f.directory)).environments.pi.EXAMPLE_API_KEY, undefined)
})

test('malformed YAML/dotenv and native files are redacted and never replaced with cached configuration', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  for (const [file, content] of [[join(f.directory, 'models.yml'), 'providers: [do-not-log-secret'],
    [join(f.directory, 'models.yml'), 'version: 1\nversion: 2\n'],
    [f.dsh, '- id: pshermes-hermes-adapter\n  disabled: !!js true\n  config: {sessionId: session-test}\n'],
    [join(f.directory, '.env'), 'EXAMPLE_API_KEY=do-not-log-secret\nEXAMPLE_API_KEY=second'],
    [join(f.pi, 'models.json'), '{do-not-log-secret']]) {
    const original = await readFile(file, 'utf8')
    await writeFile(file, content)
    await assert.rejects(prepareModelConfiguration(f.directory), error => error.message.startsWith('Model configuration:') && !error.message.includes('do-not-log-secret'))
    await writeFile(file, original)
  }
})

test('publication refuses stale inputs and failed staging; never leaves temporary credentials', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  await writeFile(join(f.directory, '.env'), 'EXAMPLE_API_KEY=changed\nLOCAL_INFERENCE=local-inference-key\n')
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

test('adapter reports a central defect through the dashboard and registers no managed service', async t => {
  const f = await fixture(t)
  await writeFile(join(f.directory, '.env'), 'EXAMPLE_API_KEY=')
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
    assert.doesNotMatch(content, /canonical-test-secret|local-inference-key/, 'a native config file must reference the key, not embed it')
  }
  // The one secret a harness is given is the loopback inference key: named in its native row and
  // valued only in the .env its launcher reads.
  assert.match(output(plan, 'models.json'), /\$LOCAL_INFERENCE/)
  assert.deepEqual(plan.environments.dsh, { LOCAL_INFERENCE: 'local-inference-key' })
  assert.match(output(plan, join('generated', 'dsh.env')), /LOCAL_INFERENCE='?local-inference-key'?/)
  assert.doesNotMatch(output(plan, join('generated', 'dsh.env')), /EXAMPLE_API_KEY/)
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
  await writeFile(f.dsh, `${await readFile(f.dsh, 'utf8')}- id: pshermes-managed-default-bridge\n  name: "@pshermes/hermes-adapter/managed-default-bridge"\n- id: pshermes-managed-default\n  name: "@pshermes/hermes-adapter/managed-default"\n`)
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

test('native YAML expressions and comments survive updates in managed rows', async t => {
  const f = await fixture(t)
  await writeFile(f.dsh, `- id: llm-pi-ai\n  config:\n    providers:\n      example:\n        api: !!js openai-completions\n        timeoutMs: !!js "ctx.get('timeout')"\n        models:\n          - id: basic\n            headers: {X-Extra: !!js "ctx.get('header')"}\n- id: pshermes-hermes-adapter\n  config:\n    sessionId: session-test\n    localProviderDirectory: ${JSON.stringify(f.directory)}\n    cwd: !!js "ctx.get('cwd')"\n- id: agent-default-model\n  config:\n    provider: !!js example\n    model: !!js basic\n`)
  const plan = await prepareModelConfiguration(f.directory)
  const native = output(plan, 'cordis.patch.yml')
  assert.equal((native.match(/!!js/g) ?? []).length, 4)
  assert.match(native, /ctx.get\('timeout'\)/)
  // Owner expressions survive untouched; a managed value is a literal even where one stood.
  assert.match(native, /provider: pshermes/)
  assert.doesNotMatch(native, /provider: !!js/)
  await publishModelConfiguration(plan)
  assert.equal((await prepareModelConfiguration(f.directory)).writes.every(write => write.content === write.before), true)
})

test('real Pi starts on the projected loopback row and default without inference', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 60000,
}, async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  await publishModelConfiguration(plan)
  // A provider row that declares no model is dropped by Pi, which refuses --provider; the default
  // row is what makes the one native write resolvable at startup.
  const pi = await startPi({ cwd: f.root, sessionId: randomUUID(), localModels: true,
    modelRoute: { provider: 'pshermes', model: 'example/basic' },
    agentDir: f.pi, environment: plan.environments.pi, cliPath: process.env.PSHERMES_PI_CLI })
  try {
    const state = await pi.request('get_state')
    assert.equal(state.model.id, 'example/basic')
    assert.equal(state.model.provider, 'pshermes')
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
    scoped.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'example', model: 'basic' }), async saveSelection() { saves++ } })
  } })
  await original.await()
  const bridge = realm.plugin(defaultBridge)
  await bridge.await()
  const service = ctx.plugin(defaultService)
  await service.await()
  try {
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'example', model: 'basic' })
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
  // The upstream provider is never projected natively: Hermes receives the loopback rows only, and
  // its own normalizer must accept the Responses dialect, the shared key reference and no models.
  const script = `import sys, json\nfrom hermes_cli.config_providers import providers_dict_to_custom_providers\nconfig = json.load(sys.stdin)\nproviders = providers_dict_to_custom_providers(config['providers'])\nassert {'pshermes', 'pshermes-chat'} <= {p['provider_key'] for p in providers}\np = next(p for p in providers if p['provider_key'] == 'pshermes')\nassert p['base_url'] == 'http://127.0.0.1:43210/v1'\nassert p['api_mode'] == 'codex_responses'\nassert p['key_env'] == 'LOCAL_INFERENCE'\nassert 'api_key' not in p and 'key_cmd' not in p\nassert not p.get('models')\nassert config['model']['provider'] == 'custom:pshermes'\nassert config['model']['default'] == 'example/basic'\nassert config['model']['context_length'] == 64000\n`
  const result = spawnSync(process.env.PSHERMES_HERMES_PYTHON, ['-c', script], {
    input: JSON.stringify(parse(await readFile(join(f.hermes, 'config.yaml'), 'utf8'))),
    env: { ...process.env, HERMES_HOME: f.hermes, PYTHONPATH: process.env.PSHERMES_HERMES_SOURCE }, encoding: 'utf8', timeout: 30000,
  })
  assert.equal(result.status, 0, result.stderr)
})

test('pure validation does not mutate a caller registry', async t => {
  const f = await fixture(t)
  const original = structuredClone(f.registry)
  validateRegistry(f.registry, { EXAMPLE_API_KEY: 'key', LOCAL_INFERENCE: 'local-inference-key' })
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

  // Hermes: the Responses row plus the Chat Completions companion, and no credential field of any
  // kind: the loopback holds every upstream secret, so nothing here mints a token for the Host.
  const hermes = parse(output(plan, 'config.yaml'))
  assert.equal(hermes.model.provider, 'custom:pshermes')
  assert.equal(hermes.model.default, 'work/a')
  for (const row of [hermes.providers.pshermes, hermes.providers['pshermes-chat']]) {
    for (const field of ['key_cmd', 'api_key']) assert.equal(Object.hasOwn(row, field) ? row[field] : '', '', field)
  }

  // dsh is the exception: registerLocalSender serves its models through a registered adapter, so
  // no loopback provider row is written and a previously projected one is withdrawn.
  const dsh = parse(output(plan, 'cordis.patch.yml'))
  const providers = dsh.find(row => row.id === 'llm-pi-ai').config.providers ?? {}
  assert.deepEqual(Object.keys(providers).filter(id => id.startsWith('pshermes')), [])
  // The default names the collection the catalog publishes the model in: an API-key offering is
  // served under its connection-scoped provider, not the SIWC one.
  assert.deepEqual(dsh.find(row => row.id === 'agent-default-model').config,
    { provider: 'pshermes-work', model: 'work/a' })

  // The route is recognised without a single projected pshermes model entry.
  assert.equal(plan.localDsh?.directory, f.directory)
  assert.equal(plan.localDsh?.inferenceKey, 'fixture-local-key')
  assert.deepEqual(plan.entries.pi, [])
  assert.deepEqual(plan.entries.dsh.filter(entry => entry.provider === 'pshermes'), [])
  assert.equal(environment(output(plan, join('pi', '.env')), 'test').LOCAL_INFERENCE, 'fixture-local-key')
})

test('an install with no loopback provider is refused with the migration it needs', async t => {
  const f = await fixture(t)
  delete f.registry.providers.pshermes
  f.registry.models = {}
  f.registry.defaults = { pi: 'work/a', hermes: 'work/a', dsh: 'work/a' }
  await f.save()
  await assert.rejects(prepareModelConfiguration(f.directory),
    /no declared model and no pshermes loopback provider/)
})

// A declared override is a capability, not an identity: a picker row naming the upstream provider
// or the wire model would offer something no harness here can run.
test('a loopback install normalizes declared overrides to their offering identity', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  for (const harness of ['pi', 'hermes', 'dsh']) {
    const entries = plan.entries[harness].filter(entry => entry.id === 'example/basic')
    assert.equal(entries.length, 1, harness)
    assert.equal(entries[0].model, 'example/basic', `${harness} keeps the catalog id`)
    assert.equal(entries[0].provider,
      harness === 'hermes' ? 'custom:pshermes' : 'pshermes', `${harness} names its own row`)
    assert.deepEqual(entries[0].capabilities, { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] })
  }
})

test('a loopback row that speaks Chat Completions itself is refused', async t => {
  // The projected rows are Responses plus its Chat companion, and every route chooses between
  // those two; a Chat loopback has no companion, so a Chat-only model would be routed nowhere.
  const f = await fixture(t)
  f.registry.providers.pshermes.api = 'openai-completions'
  await f.save()
  await assert.rejects(prepareModelConfiguration(f.directory), /loopback row must speak openai-responses/)
})

test('a declared default must name a declared model when the registry declares any', async t => {
  const f = await fixture(t)
  f.registry.defaults.pi = 'example/absent'
  await f.save()
  await assert.rejects(prepareModelConfiguration(f.directory), /defaults\.pi: default must reference a declared model/)
})

// ADR-0147 item 4: the harnesses never reach the managed provider themselves, so no native write may
// name its access reference. This is the fact the direct SIWC bridge is deleted on, pinned before the
// deletion so "unreachable" is measured rather than asserted.
test('a declared ChatGPT route projects no native reference to the managed access key', async t => {
  const f = await fixture(t)
  f.registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  f.registry.models['openai/sol'] = { provider: 'openai', model: 'sol',
    capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } }
  f.registry.defaults = { pi: 'openai/sol', hermes: 'openai/sol', dsh: 'openai/sol' }
  await f.save()
  const plan = await prepareModelConfiguration(f.directory)
  for (const write of plan.writes) {
    assert.doesNotMatch(write.content, /PSHERMES_CHATGPT_ACCESS/, write.file)
    assert.doesNotMatch(write.content, /api\.openai\.com/, write.file)
  }
  // Each harness is served by the loopback row alone, whatever the registry declares upstream.
  assert.deepEqual(Object.keys(JSON.parse(output(plan, 'models.json')).providers).sort(), ['local', 'pshermes'])
  assert.deepEqual(Object.keys(parse(output(plan, 'config.yaml')).providers).sort(), ['local', 'pshermes', 'pshermes-chat'])
  assert.deepEqual(parse(output(plan, 'cordis.patch.yml')).find(row => row.id === 'agent-default-model').config,
    { provider: 'pshermes', model: 'openai/sol' })
  // The declaration is what carries capabilities into dsh's live catalog, so it must travel even
  // though it names the upstream provider rather than the loopback row.
  assert.ok(plan.localDsh.entries.some(entry => entry.id === 'openai/sol'),
    'the declared override reaches the dsh catalog under its id')
})
