import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Document } from 'yaml'
import fs, { mkdtemp, readFile, writeFile, rm, mkdir, readdir, symlink } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addProvider, writeProviderSecret, readDashboardState, addModel, updateModel, removeModel, setRuntimeDefault, saveRegistry } from '../src/dashboard-registry.js'
import { environment } from '../src/model-configuration.js'
import { readPending, setPending, clearPending } from '../src/pending-holds.js'
import { createApplyEngine } from '../src/apply-engine.js'
import { validateRegistryDraft, parseRegistryDocument } from '../src/model-configuration.js'

// Mirrors docs/examples/central-models.yml with installation paths replaced.
const registry = () => ({
  version: 1,
  providers: { example: { baseUrl: 'https://api.example.invalid/v1', api: 'openai-completions', apiKeyEnv: 'EXAMPLE_API_KEY' } },
  models: { 'example/basic-v1': { provider: 'example', model: 'example-model', name: 'Example model',
    capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
  defaults: { pi: 'example/basic-v1', hermes: 'example/basic-v1', dsh: 'example/basic-v1' },
  runtimes: { pi: { directory: '/srv/pi' }, hermes: { directory: '/srv/hermes' }, dsh: { configFile: '/srv/dsh/cordis.patch.yml' } },
})
const secrets = { EXAMPLE_API_KEY: 'fixture-secret' }

test('validateRegistryDraft returns the per-runtime entries of a valid registry', () => {
  const entries = validateRegistryDraft(registry(), secrets)
  assert.equal(entries.hermes.length, 1)
  assert.equal(entries.hermes[0].id, 'example/basic-v1')
})

test('validateRegistryDraft rejects a default that is ineligible for its runtime', () => {
  const draft = registry()
  draft.models['example/basic-v1'].exclude = ['hermes']
  assert.throws(() => validateRegistryDraft(draft, secrets),
    /Model configuration: defaults\.hermes: default must reference an enabled eligible model/)
})

test('parseRegistryDocument round-trips a document preserving comments', () => {
  const source = '# copied outside Git\nversion: 1\nproviders:\n  example:\n    # resolved only from the adjacent .env\n    apiKeyEnv: EXAMPLE_API_KEY\n'
  const document = parseRegistryDocument(source)
  assert(document instanceof Document)
  assert.equal(String(document), source)
})

const provider = { id: 'second', baseUrl: 'https://second.invalid/v1', api: 'openai-completions', apiKeyEnv: 'SECOND_KEY' }
const secret = 'private-dashboard-test-secret'
const incomplete = { providerId: 'second', secretEnv: 'SECOND_KEY' }
const noHolds = { pi: 'none', hermes: 'none', dsh: 'none' }
async function fixture(t, draft = registry()) {
  const directory = await mkdtemp(join(tmpdir(), 'dashboard-registry-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeFile(join(directory, 'models.yml'), `# retain this comment\n${new Document(draft, { aliasDuplicateObjects: false })}`)
  await writeFile(join(directory, '.env'), "# retain env comment\nEXAMPLE_API_KEY='fixture-secret'\nUNRELATED='original'\n", { mode: 0o600 })
  return directory
}
const source = (directory, name) => readFile(join(directory, name), 'utf8')
function failSecretRename(t, directory) {
  const rename = fs.rename
  const mocked = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === join(directory, '.env')) throw new Error('forced secret replacement failure')
    return rename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports() })
}

// A credential edit to the second provider must not hold runtimes using only example.
function referencedRegistry() {
  const draft = registry()
  const { id, ...definition } = provider
  draft.providers[id] = { ...definition, native: { pi: 'second-native', hermes: 'second-native' } }
  draft.models['second/basic'] = { ...draft.models['example/basic-v1'], provider: id, exclude: ['dsh'] }
  return draft
}

test('addProvider with secret writes YAML then env, without returning the secret or raising unused holds', async t => {
  const directory = await fixture(t)
  const result = await addProvider(directory, { ...provider, secret })
  assert.deepEqual(result, { ok: true, incomplete: false })
  const yaml = await source(directory, 'models.yml')
  assert.match(yaml, /^# retain this comment/)
  assert.equal(parseRegistryDocument(yaml).toJS().providers.second.apiKeyEnv, 'SECOND_KEY')
  assert.equal(environment(await source(directory, '.env'), 'test').SECOND_KEY, secret)
  const state = await readDashboardState(directory)
  assert.equal(state.valid, true)
  assert.deepEqual(state.incomplete, [])
  assert.deepEqual(state.pending.holds, noHolds)
  assert(!JSON.stringify({ result, state, yaml }).includes(secret))
  assert(!Object.hasOwn(state.registry.providers.second, 'secret'))
  assert(!(await readdir(directory)).some(name => name.endsWith('.tmp')))
})

test('addProvider rotates a shared key even when the new provider has no model references', async t => {
  const directory = await fixture(t, referencedRegistry())
  await writeFile(join(directory, '.env'), `${await source(directory, '.env')}SECOND_KEY='old'\n`)
  const result = await addProvider(directory, { ...provider, id: 'third', secret })
  assert.deepEqual(result, { ok: true, incomplete: false })
  assert.equal(environment(await source(directory, '.env'), 'test').SECOND_KEY, secret)
  const state = await readDashboardState(directory)
  assert.deepEqual(state.incomplete, [])
  assert.deepEqual(state.pending.holds, { pi: 'credential', hermes: 'credential', dsh: 'none' })
})

test('addProvider reuses a populated shared key without a secret write or rotation holds', async t => {
  const directory = await fixture(t, referencedRegistry())
  const before = `${await source(directory, '.env')}SECOND_KEY='existing'\n`
  await writeFile(join(directory, '.env'), before)
  assert.deepEqual(await addProvider(directory, { ...provider, id: 'third' }), { ok: true, incomplete: false })
  assert.equal(await source(directory, '.env'), before)
  const state = await readDashboardState(directory)
  assert.deepEqual(state.incomplete, [])
  assert.deepEqual(state.pending.holds, noHolds)
})

test('addProvider failed shared-key write still holds every referencing harness', async t => {
  const directory = await fixture(t, referencedRegistry())
  const before = `${await source(directory, '.env')}SECOND_KEY='old'\n`
  await writeFile(join(directory, '.env'), before)
  failSecretRename(t, directory)
  assert.deepEqual(await addProvider(directory, { ...provider, id: 'third', secret }), {
    ok: true, incomplete: { providerId: 'third', secretEnv: 'SECOND_KEY' }, committed: { yaml: true, env: false },
  })
  assert(parseRegistryDocument(await source(directory, 'models.yml')).toJS().providers.third)
  assert.equal(await source(directory, '.env'), before)
  const state = await readDashboardState(directory)
  assert.deepEqual(state.incomplete, [])
  assert.deepEqual(state.pending.holds, { pi: 'credential', hermes: 'credential', dsh: 'none' })
  assert(!(await readdir(directory)).some(name => name.endsWith('.tmp')))
})

test('writeProviderSecret failed shared-key write still holds every referencing harness', async t => {
  const draft = referencedRegistry()
  draft.providers.third = { ...draft.providers.second }
  const directory = await fixture(t, draft)
  const before = `${await source(directory, '.env')}SECOND_KEY='old'\n`
  await writeFile(join(directory, '.env'), before)
  failSecretRename(t, directory)
  const result = await writeProviderSecret(directory, 'SECOND_KEY', secret)
  assert.equal(result.ok, false)
  assert.deepEqual(result.committed, { yaml: false, env: false })
  assert.equal(await source(directory, '.env'), before)
  assert.deepEqual((await readDashboardState(directory)).incomplete, [])
  assert(!JSON.stringify(result).includes(secret))
  assert.deepEqual((await readPending(directory)).holds, { pi: 'credential', hermes: 'credential', dsh: 'none' })
})

test('addProvider without secret retains YAML, leaves env untouched, and writeProviderSecret repairs incomplete', async t => {
  const directory = await fixture(t)
  const before = await source(directory, '.env')
  const result = await addProvider(directory, provider)
  assert.deepEqual(result, { ok: true, incomplete })
  assert.equal(await source(directory, '.env'), before)
  const state = await readDashboardState(directory)
  assert.equal(state.valid, true)
  assert.deepEqual(state.incomplete, [incomplete])
  assert(state.registry.providers.second)
  for (const text of [JSON.stringify({ result, state }), await source(directory, 'models.yml'), before]) {
    assert(!text.includes('dashboard-missing-credential'))
  }
  assert.deepEqual(await writeProviderSecret(directory, 'SECOND_KEY', secret), { ok: true })
  const repaired = await readDashboardState(directory)
  assert.deepEqual(repaired.incomplete, [])
  assert(!JSON.stringify(repaired).includes(secret))
})

test('addProvider duplicate and invalid definitions leave YAML/env unchanged without echoing secrets', async t => {
  const directory = await fixture(t)
  const before = await source(directory, 'models.yml')
  const envBefore = await source(directory, '.env')
  for (const input of [{ ...provider, id: 'example', secret }, { ...provider, secret, api: 'unsupported' }, { ...provider, id: '__proto__', secret }]) {
    const result = await addProvider(directory, input)
    assert.equal(result.ok, false)
    assert.match(result.error, /^Model configuration: /)
    assert(!JSON.stringify(result).includes(secret))
    assert.equal(result.committed, undefined)
    assert.equal(await source(directory, 'models.yml'), before)
    assert.equal(await source(directory, '.env'), envBefore)
  }
})

test('writeProviderSecret raises only referencing harnesses, including native aliases, and merges latest unrelated keys', async t => {
  const directory = await fixture(t, referencedRegistry())
  await readDashboardState(directory)
  await writeFile(join(directory, '.env'), "# latest comment\nEXAMPLE_API_KEY='fixture-secret'\nUNRELATED='latest'\nSECOND_KEY='old'\n")
  assert.deepEqual(await writeProviderSecret(directory, 'SECOND_KEY', secret), { ok: true })
  const env = await source(directory, '.env')
  assert.match(env, /^# latest comment/)
  assert.equal(environment(env, 'test').UNRELATED, 'latest')
  assert.equal(environment(env, 'test').SECOND_KEY, secret)
  assert.deepEqual((await readDashboardState(directory)).pending.holds, { pi: 'credential', hermes: 'credential', dsh: 'none' })
})

test('addProvider computes referencing holds from the whole validated draft', async t => {
  const draft = referencedRegistry()
  delete draft.providers.second
  const directory = await fixture(t, draft)
  assert.deepEqual(await addProvider(directory, { ...provider, secret }), { ok: true, incomplete: false })
  assert.deepEqual((await readDashboardState(directory)).pending.holds, { pi: 'credential', hermes: 'credential', dsh: 'none' })
})

test('addProvider env write failure retains the committed provider as incomplete', async t => {
  const directory = await fixture(t)
  await rm(join(directory, '.env'))
  await mkdir(join(directory, '.env'))
  assert.deepEqual(await addProvider(directory, { ...provider, secret }), { ok: true, incomplete, committed: { yaml: true, env: false } })
  assert(parseRegistryDocument(await source(directory, 'models.yml')).toJS().providers.second)
  assert(!(await readdir(directory)).some(name => name.endsWith('.tmp')))
})

test('incomplete addProvider still raises referencing holds after an absent or failed secret step', async t => {
  for (const supplied of [false, true]) {
    const draft = referencedRegistry()
    delete draft.providers.second
    const directory = await fixture(t, draft)
    const before = await source(directory, '.env')
    const result = await addProvider(directory, supplied ? { ...provider, secret: `${secret}\n` } : provider)
    assert.deepEqual(result, { ok: true, incomplete, ...(supplied ? { committed: { yaml: true, env: false } } : {}) })
    assert(!JSON.stringify(result).includes(secret))
    assert.equal(await source(directory, '.env'), before)
    assert.deepEqual((await readPending(directory)).holds, { pi: 'credential', hermes: 'credential', dsh: 'none' })
  }
})

test('writeProviderSecret preserves malformed env and round-trips supported quoted credentials', async t => {
  const directory = await fixture(t)
  for (const value of [`${secret}'#`, `${secret}\"#`, `${secret}\\backslash`]) {
    assert.deepEqual(await writeProviderSecret(directory, 'EXAMPLE_API_KEY', value), { ok: true })
    assert.equal(environment(await source(directory, '.env'), 'test').EXAMPLE_API_KEY, value)
  }
  const invalid = `EXAMPLE_API_KEY='${secret}'\nEXAMPLE_API_KEY='duplicate'\n`
  await writeFile(join(directory, '.env'), invalid)
  const result = await writeProviderSecret(directory, 'EXAMPLE_API_KEY', secret)
  assert.equal(result.ok, false)
  assert(!JSON.stringify(result).includes(secret))
  assert.equal(await source(directory, '.env'), invalid)
})

test('addProvider YAML write failure returns a sanitized error without committing env', async t => {
  const directory = await fixture(t)
  const before = await source(directory, '.env')
  const yamlBefore = await source(directory, 'models.yml')
  const alias = join(directory, 'alias')
  await symlink(directory, alias, 'junction')
  const result = await addProvider(alias, { ...provider, secret })
  assert.equal(await source(directory, 'models.yml'), yamlBefore)
  assert.equal(result.ok, false)
  assert.equal(result.committed, undefined)
  assert(!JSON.stringify(result).includes(secret))
  assert.equal(await source(directory, '.env'), before)
})

test('pending failure reports committed files truthfully without leaking secrets', async t => {
  const draft = referencedRegistry()
  delete draft.providers.second
  const directory = await fixture(t, draft)
  await writeFile(join(directory, '.pshermes-pending.json'), 'invalid')
  const result = await addProvider(directory, { ...provider, secret })
  assert.equal(result.ok, false)
  assert.deepEqual(result.committed, { yaml: true, env: true })
  assert.match(result.error, /^Model configuration: /)
  assert(!JSON.stringify(result).includes(secret))
  assert.equal(environment(await source(directory, '.env'), 'test').SECOND_KEY, secret)
  const writeResult = await writeProviderSecret(directory, 'SECOND_KEY', secret)
  assert.equal(writeResult.ok, false)
  assert.deepEqual(writeResult.committed, { yaml: false, env: true })
})

test('writeProviderSecret rejects invalid values and unknown keys without returning or throwing secret contents', async t => {
  const directory = await fixture(t)
  const before = await source(directory, '.env')
  for (const [key, value] of [['EXAMPLE_API_KEY', `${secret}\n`], ['EXAMPLE_API_KEY', `${secret}'"`], ['EXAMPLE_API_KEY', '  '], ['UNKNOWN', secret], ['BAD=KEY', secret]]) {
    try {
      const result = await writeProviderSecret(directory, key, value)
      assert.equal(result.ok, false)
      assert.equal(result.committed, undefined)
      assert.deepEqual((await readPending(directory)).holds, noHolds)
      assert(!JSON.stringify(result).includes(secret))
    } catch (error) {
      assert(!error.message.includes(secret))
      throw error
    }
    assert.equal(await source(directory, '.env'), before)
  }
})

test('readDashboardState uses exact real keys and excludes disabled providers from incomplete', async t => {
  const draft = referencedRegistry()
  draft.providers.disabled = { ...draft.providers.second, apiKeyEnv: 'DISABLED_KEY', enabled: false }
  const directory = await fixture(t, draft)
  for (const extra of ["SECONDKEY='typo'", "SECOND_KEY=''", "SECOND_KEY='  '"]) {
    await writeFile(join(directory, '.env'), `EXAMPLE_API_KEY='fixture-secret'\n${extra}\n`)
    const state = await readDashboardState(directory)
    assert.equal(state.valid, true)
    assert.deepEqual(state.incomplete, [incomplete])
    assert(!JSON.stringify(state).includes('fixture-secret'))
  }
  await rm(join(directory, '.env'))
  assert.equal((await readDashboardState(directory)).incomplete.length, 2)
})

test('readDashboardState opens invalid or missing registries without throwing or revealing inline secrets', async t => {
  const directory = await fixture(t)
  for (const invalid of ['providers: [', String(new Document({ ...registry(), secret })), String(new Document({ ...registry(), defaults: {} }))]) {
    await writeFile(join(directory, 'models.yml'), invalid)
    const state = await readDashboardState(directory)
    assert.equal(state.valid, false)
    assert(!JSON.stringify(state).includes(secret))
    assert.deepEqual(state.pending.holds, noHolds)
  }
  await rm(join(directory, 'models.yml'))
  assert.equal((await readDashboardState(directory)).valid, false)
})

test('ChatGPT add has no incomplete credential, and supplying an API secret is rejected before writes', async t => {
  const directory = await fixture(t)
  const chatgpt = { id: 'openai', baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  const before = await source(directory, 'models.yml')
  const envBefore = await source(directory, '.env')
  const rejected = await addProvider(directory, { ...chatgpt, secret })
  assert.equal(rejected.ok, false)
  assert.match(rejected.error, /sign-in flow/)
  assert(!JSON.stringify(rejected).includes(secret))
  assert.equal(await source(directory, 'models.yml'), before)
  assert.equal(await source(directory, '.env'), envBefore)
  assert.deepEqual(await addProvider(directory, chatgpt), { ok: true, incomplete: false })
  assert.deepEqual((await readDashboardState(directory)).incomplete, [])
  assert.equal(await source(directory, '.env'), envBefore)
})

const model = () => ({ id: 'example/second', ...registry().models['example/basic-v1'], model: 'second-wire-id', exclude: ['dsh'] })
async function unchangedAfterRejection(directory, operation, error) {
  const yaml = await source(directory, 'models.yml')
  const env = await source(directory, '.env')
  const result = await operation()
  assert.equal(result.ok, false)
  assert.match(result.error, error)
  assert.equal(result.committed, undefined)
  assert(!JSON.stringify(result).includes(secret))
  assert.equal(await source(directory, 'models.yml'), yaml)
  assert.equal(await source(directory, '.env'), env)
  assert.deepEqual((await readPending(directory)).holds, noHolds)
  assert(!(await readdir(directory)).some(name => name.endsWith('.tmp')))
}

test('addModel preserves provider-scoped identity, comments and env, holding only eligible harnesses', async t => {
  const directory = await fixture(t)
  const env = await source(directory, '.env')
  assert.deepEqual(await addModel(directory, model()), { ok: true })
  const state = await readDashboardState(directory)
  const { id, ...definition } = model()
  assert.deepEqual(state.registry.models[id], definition)
  assert.equal(state.registry.models[id].model, 'second-wire-id')
  assert.deepEqual(state.pending.holds, { pi: 'model', hermes: 'model', dsh: 'none' })
  assert.match(await source(directory, 'models.yml'), /^# retain this comment/)
  assert.equal(await source(directory, '.env'), env)
  assert(!JSON.stringify(state).includes(secrets.EXAMPLE_API_KEY))
  assert(!(await readdir(directory)).some(name => name.endsWith('.tmp')))
})

test('setRuntimeDefault rejects an ineligible model before any write (Q20)', async t => {
  const directory = await fixture(t, referencedRegistry())
  await unchangedAfterRejection(directory, () => setRuntimeDefault(directory, 'dsh', 'second/basic'),
    /Model configuration: defaults\.dsh: default must reference an enabled eligible model/)
})

test('removeModel rejects a current default before any write', async t => {
  const directory = await fixture(t, referencedRegistry())
  await unchangedAfterRejection(directory, () => removeModel(directory, 'example/basic-v1'),
    /Model configuration: defaults\..*: default must reference an enabled eligible model/)
})

test('updateModel rejects unrepresentable reasoning with the validator defect (Q19)', async t => {
  const draft = referencedRegistry()
  const directory = await fixture(t, draft)
  await unchangedAfterRejection(directory, () => updateModel(directory, 'second/basic', {
    ...draft.models['second/basic'], capabilities: { ...draft.models['second/basic'].capabilities, reasoning: ['deep'] },
    native: { hermes: { reasoning: { high: 'deep' } } },
  }), /Model configuration: models\[1\]: Hermes session reasoning supports only exact native\/wire spellings/)
})

test('addModel rejects two canonical identities with the same native identity (Q40)', async t => {
  const directory = await fixture(t)
  await unchangedAfterRejection(directory, () => addModel(directory, {
    ...model(), model: 'example-model',
  }), /Model configuration: models\[1\]\.native\.pi: native model identity collision/)
})

test('updateModel replaces the definition and holds only referencing harnesses', async t => {
  const draft = referencedRegistry()
  const directory = await fixture(t, draft)
  const definition = { ...draft.models['second/basic'], name: 'Changed model' }
  assert.deepEqual(await updateModel(directory, 'second/basic', { id: 'second/basic', ...definition }), { ok: true })
  const state = await readDashboardState(directory)
  assert.deepEqual(state.registry.models['second/basic'], definition)
  assert.deepEqual(state.pending.holds, { pi: 'model', hermes: 'model', dsh: 'none' })
})

test('updateModel holds both departing and arriving harnesses', async t => {
  const draft = referencedRegistry()
  draft.models['second/basic'].exclude = ['hermes', 'dsh']
  const directory = await fixture(t, draft)
  assert.deepEqual(await updateModel(directory, 'second/basic', {
    ...draft.models['second/basic'], exclude: ['pi', 'dsh'],
  }), { ok: true })
  assert.deepEqual((await readPending(directory)).holds, { pi: 'model', hermes: 'model', dsh: 'none' })
})

test('removeModel removes only YAML and holds former referencing harnesses (Q13)', async t => {
  const draft = referencedRegistry()
  const directory = await fixture(t, draft)
  const native = join(directory, 'native')
  await mkdir(native)
  draft.runtimes.pi.directory = native
  draft.runtimes.hermes.directory = native
  draft.runtimes.dsh.configFile = join(native, 'cordis.patch.yml')
  await writeFile(join(directory, 'models.yml'), String(new Document(draft, { aliasDuplicateObjects: false })))
  for (const name of ['models.json', 'settings.json', 'config.yaml', 'cordis.patch.yml', '.env']) {
    await writeFile(join(native, name), 'native sentinel')
  }
  const env = await source(directory, '.env')
  assert.deepEqual(await removeModel(directory, 'second/basic'), { ok: true })
  const state = await readDashboardState(directory)
  assert(!Object.hasOwn(state.registry.models, 'second/basic'))
  assert.deepEqual(state.pending.holds, { pi: 'model', hermes: 'model', dsh: 'none' })
  assert.equal(await source(directory, '.env'), env)
  for (const name of await readdir(native)) assert.equal(await source(native, name), 'native sentinel')
})

test('setRuntimeDefault changes only the chosen runtime and permits removal after all defaults change', async t => {
  const draft = referencedRegistry()
  draft.models['second/basic'].exclude = []
  const directory = await fixture(t, draft)
  assert.deepEqual(await setRuntimeDefault(directory, 'pi', 'second/basic'), { ok: true })
  let state = await readDashboardState(directory)
  assert.deepEqual(state.registry.defaults, { pi: 'second/basic', hermes: 'example/basic-v1', dsh: 'example/basic-v1' })
  assert.deepEqual(state.pending.holds, { pi: 'model', hermes: 'none', dsh: 'none' })
  assert.equal((await removeModel(directory, 'example/basic-v1')).ok, false)
  for (const harness of ['hermes', 'dsh']) assert.deepEqual(await setRuntimeDefault(directory, harness, 'second/basic'), { ok: true })
  assert.deepEqual(await removeModel(directory, 'example/basic-v1'), { ok: true })
  state = await readDashboardState(directory)
  assert.equal(state.valid, true)
  assert.deepEqual(state.pending.holds, { pi: 'model', hermes: 'model', dsh: 'model' })
})

test('model edits reject duplicate or absent identities, silent renames and invalid runtimes', async t => {
  const directory = await fixture(t)
  for (const operation of [
    () => addModel(directory, { ...model(), id: 'example/basic-v1' }),
    () => addModel(directory, { ...model(), provider: 'missing' }),
    () => addModel(directory, { ...model(), secret }),
    () => addModel(directory, null),
    () => updateModel(directory, 'example/basic-v1', null),
    () => updateModel(directory, 'missing', model()),
    () => removeModel(directory, 'missing'),
    () => updateModel(directory, 'example/basic-v1', model()),
    () => setRuntimeDefault(directory, 'unknown', 'example/basic-v1'),
    () => setRuntimeDefault(directory, 'pi', 'missing'),
  ]) await unchangedAfterRejection(directory, operation, /^Model configuration: /)
})

test('model edits validate the entire draft, not only the changed model', async t => {
  const draft = registry()
  draft.models['example/basic-v1'].capabilities.maxTokens = 0
  const directory = await fixture(t, draft)
  await unchangedAfterRejection(directory, () => addModel(directory, model()), /positive token limits required/)
})

test('model YAML rename failure leaves no changes or temporary files', async t => {
  const directory = await fixture(t)
  const rename = fs.rename
  const mocked = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === join(directory, 'models.yml')) throw new Error(secret)
    return rename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports() })
  await unchangedAfterRejection(directory, () => addModel(directory, model()),
    /^Model configuration: model: could not update configuration$/)
})

test('model pending failure reports YAML committed without exposing credentials', async t => {
  const directory = await fixture(t)
  await writeFile(join(directory, '.pshermes-pending.json'), 'invalid')
  const result = await addModel(directory, model())
  assert.equal(result.ok, false)
  assert.deepEqual(result.committed, { yaml: true, env: false })
  assert.match(result.error, /^Model configuration: pending:/)
  assert(!JSON.stringify(result).includes(secrets.EXAMPLE_API_KEY))
  assert(parseRegistryDocument(await source(directory, 'models.yml')).toJS().models['example/second'])
})

test('saveRegistry rejects broken submitted YAML without replacing the broken file or using cached state', async t => {
  const directory = await fixture(t)
  assert.equal((await readDashboardState(directory)).valid, true)
  const broken = Buffer.from('# broken on disk\r\nproviders: [\r\n')
  await writeFile(join(directory, 'models.yml'), broken)
  const result = await saveRegistry(directory, 'models: [')
  assert.deepEqual(result, { ok: false, errors: ['Model configuration: registry: invalid YAML syntax, duplicate key or alias'] })
  assert.deepEqual(await readFile(join(directory, 'models.yml')), broken)
  assert.deepEqual((await readPending(directory)).holds, noHolds)
})

test('saveRegistry writes repaired source verbatim, raises all holds from invalid state and preserves env', async t => {
  const directory = await fixture(t)
  const draft = registry()
  draft.models['example/basic-v1'].name = 'Repaired 模型'
  const repaired = `# user-authored repair\n${new Document(draft)}\n`.replaceAll('\n', '\r\n')
  await writeFile(join(directory, 'models.yml'), 'providers: [')
  const pending = JSON.stringify({ version: 1, holds: { pi: 'model', hermes: 'credential', dsh: 'none' } }, null, 2)
  await writeFile(join(directory, '.pshermes-pending.json'), pending)
  const env = await source(directory, '.env')
  assert.deepEqual(await saveRegistry(directory, repaired), { ok: true })
  assert.deepEqual(await readFile(join(directory, 'models.yml')), Buffer.from(repaired))
  assert.equal((await readDashboardState(directory)).valid, true)
  assert.deepEqual(await readPending(directory), { version: 1,
    holds: { pi: 'model', hermes: 'model', dsh: 'model' }, generations: { pi: 1, hermes: 1, dsh: 1 } })
  assert.equal(await source(directory, '.env'), env)
  assert(!(await readdir(directory)).some(name => name.endsWith('.tmp')))
})

test('saveRegistry validates the whole registry and never returns inline or referenced secret values', async t => {
  const directory = await fixture(t)
  const broken = Buffer.from('providers: [')
  await writeFile(join(directory, 'models.yml'), broken)
  const invalid = registry()
  invalid.defaults.hermes = 'missing'
  const inline = registry()
  inline.providers.example.baseUrl = `https://user:${secret}@example.invalid/v1`
  for (const submitted of [String(new Document(invalid)), String(new Document(inline)), `providers: [${secret}`]) {
    const result = await saveRegistry(directory, submitted)
    assert.equal(result.ok, false)
    assert(Array.isArray(result.errors) && result.errors.length > 0)
    for (const error of result.errors) assert.match(error, /^Model configuration: /)
    assert(!JSON.stringify(result).includes(secret))
    assert(!JSON.stringify(result).includes(secrets.EXAMPLE_API_KEY))
    assert.deepEqual(await readFile(join(directory, 'models.yml')), broken)
    assert.deepEqual((await readPending(directory)).holds, noHolds)
  }
})

test('saveRegistry uses dashboard draft validation without requiring incomplete provider credentials', async t => {
  const directory = await fixture(t, referencedRegistry())
  const repaired = await source(directory, 'models.yml')
  await writeFile(join(directory, 'models.yml'), 'providers: [')
  assert.deepEqual(await saveRegistry(directory, repaired), { ok: true })
  const state = await readDashboardState(directory)
  assert.equal(state.valid, true)
  assert.deepEqual(state.incomplete, [incomplete])
  assert.deepEqual(state.pending.holds, { pi: 'model', hermes: 'model', dsh: 'model' })
})

test('saveRegistry sanitizes atomic write failures and leaves the original file and no temporary files', async t => {
  const directory = await fixture(t)
  const repaired = await source(directory, 'models.yml')
  const broken = Buffer.from('providers: [')
  await writeFile(join(directory, 'models.yml'), broken)
  const rename = fs.rename
  const mocked = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === join(directory, 'models.yml')) throw new Error(secret)
    return rename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports() })
  assert.deepEqual(await saveRegistry(directory, repaired), {
    ok: false, errors: ['Model configuration: registry: could not update configuration'],
  })
  assert.deepEqual(await readFile(join(directory, 'models.yml')), broken)
  assert.deepEqual((await readPending(directory)).holds, noHolds)
  assert(!(await readdir(directory)).some(name => name.endsWith('.tmp')))
})

test('saveRegistry added Pi-only model raises its generation and leaves unaffected harnesses untouched', async t => {
  const directory = await fixture(t)
  const draft = registry()
  const { id, ...definition } = model()
  draft.models[id] = { ...definition, exclude: ['hermes', 'dsh'] }
  const repaired = `# exact submitted bytes\r\n${new Document(draft)}`
  assert.deepEqual(await saveRegistry(directory, repaired), { ok: true })
  assert.deepEqual(await readFile(join(directory, 'models.yml')), Buffer.from(repaired))
  assert.deepEqual(await readPending(directory), { version: 1,
    holds: { pi: 'model', hermes: 'none', dsh: 'none' }, generations: { pi: 1, hermes: 0, dsh: 0 } })
})

test('saveRegistry apiKeyEnv-only repair raises credential generations without lowering model holds', async t => {
  const draft = referencedRegistry()
  draft.models['second/basic'].exclude = ['pi', 'dsh']
  const directory = await fixture(t, draft)
  draft.providers.second.apiKeyEnv = 'REPAIRED_KEY'
  assert.deepEqual(await saveRegistry(directory, String(new Document(draft, { aliasDuplicateObjects: false }))), { ok: true })
  assert.deepEqual(await readPending(directory), { version: 1,
    holds: { pi: 'none', hermes: 'credential', dsh: 'none' }, generations: { pi: 0, hermes: 1, dsh: 0 } })
  await setPending(directory, 'hermes', 'model')
  draft.providers.second.apiKeyEnv = 'NEXT_KEY'
  assert.deepEqual(await saveRegistry(directory, String(new Document(draft, { aliasDuplicateObjects: false }))), { ok: true })
  assert.equal((await readPending(directory)).holds.hermes, 'model')
  assert.equal((await readPending(directory)).generations.hermes, 3)
})

test('saveRegistry during apply restart makes the captured generation stale and preserves the hold', async t => {
  const directory = await fixture(t)
  await setPending(directory, 'hermes', 'model')
  const captured = (await readPending(directory)).generations.hermes
  const configurationA = await source(directory, 'models.yml')
  const draft = registry()
  draft.models['example/basic-v1'].name = 'Configuration B'
  const configurationB = String(new Document(draft))
  let started, release
  const restarting = new Promise(resolve => { started = resolve })
  const resumed = new Promise(resolve => { release = resolve })
  const fresh = { environments: { hermes: {} }, writes: [{ file: 'native', content: configurationA }] }
  const activated = []
  const snapshot = { current: null, swap(plan) { this.current = plan }, activate(harness) { activated.push(harness) } }
  const engine = createApplyEngine({ directory, snapshot, deps: {
    isIdle: async () => true,
    prepare: async () => { assert.equal(await source(directory, 'models.yml'), configurationA); return fresh },
    publish: async plan => assert.equal(plan.writes[0].content, configurationA),
    restartHermesBackend: async () => { started(); await resumed; return { ok: true } },
  } })
  const applying = engine.requestApply()
  await restarting
  try { assert.deepEqual(await saveRegistry(directory, configurationB), { ok: true }) } finally { release() }
  const result = await applying
  assert.equal(result.perRuntime.hermes, 'applied-hold-remains')
  assert.deepEqual(await clearPending(directory, 'hermes', captured), { cleared: false })
  assert.equal((await readPending(directory)).holds.hermes, 'model')
  assert.equal((await readPending(directory)).generations.hermes, captured + 1)
  assert.equal(await source(directory, 'models.yml'), configurationB)
  assert.deepEqual(activated, [])
})

test('saveRegistry validation failure preserves existing file, holds and generations', async t => {
  const directory = await fixture(t)
  await setPending(directory, 'hermes', 'credential')
  const before = await source(directory, 'models.yml')
  const pending = await source(directory, '.pshermes-pending.json')
  const draft = registry()
  draft.defaults.pi = 'missing'
  const result = await saveRegistry(directory, String(new Document(draft)))
  assert.deepEqual(result, { ok: false, errors: ['Model configuration: defaults.pi: default must reference an enabled eligible model'] })
  assert.equal(await source(directory, 'models.yml'), before)
  assert.equal(await source(directory, '.pshermes-pending.json'), pending)
})

test('saveRegistry hold write failure reports committed YAML without rollback or sensitive diagnostics', async t => {
  const directory = await fixture(t)
  const draft = registry()
  draft.models['example/basic-v1'].name = 'Landed repair'
  const repaired = String(new Document(draft))
  const rename = fs.rename
  const mocked = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === join(directory, '.pshermes-pending.json')) throw new Error(`${secret} subject-private ${directory}`)
    return rename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports() })
  assert.deepEqual(await saveRegistry(directory, repaired), {
    ok: false, error: 'Model configuration: pending: could not update configuration', committed: { yaml: true },
  })
  assert.equal(await source(directory, 'models.yml'), repaired)
  assert(!(await readdir(directory)).some(name => name.endsWith('.tmp')))
})

test('saveRegistry formatting and key-order changes leave holds and generations unchanged', async t => {
  const directory = await fixture(t)
  await setPending(directory, 'hermes', 'credential')
  const before = await source(directory, '.pshermes-pending.json')
  const draft = registry()
  draft.providers.example = Object.fromEntries(Object.entries(draft.providers.example).reverse())
  const repaired = `# formatting only\r\n${JSON.stringify(draft, null, 4)}\r\n`
  assert.deepEqual(await saveRegistry(directory, repaired), { ok: true })
  assert.equal(await source(directory, '.pshermes-pending.json'), before)
  assert.equal(await source(directory, 'models.yml'), repaired)
})

for (const change of ['departure', 'removal', 'provider', 'default', 'target', 'native']) {
  test(`saveRegistry ${change} holds only affected resolved harnesses`, async t => {
    const draft = referencedRegistry()
    draft.models['second/basic'].exclude = ['hermes', 'dsh']
    const directory = await fixture(t, draft)
    let expected = { pi: 'model', hermes: 'none', dsh: 'none' }
    if (change === 'departure') {
      draft.models['second/basic'].exclude = ['pi', 'dsh']
      expected.hermes = 'model'
    } else if (change === 'removal') delete draft.models['second/basic']
    else if (change === 'provider') {
      draft.providers.second.baseUrl = 'https://changed.invalid/v1'
      draft.providers.second.apiKeyEnv = 'CHANGED_KEY'
    } else if (change === 'default') draft.defaults.pi = 'second/basic'
    else if (change === 'target') draft.runtimes.pi.directory = '/new/pi'
    else draft.providers.example.native = { pi: 'different' }
    assert.deepEqual(await saveRegistry(directory, String(new Document(draft, { aliasDuplicateObjects: false }))), { ok: true })
    const pending = await readPending(directory)
    assert.deepEqual(pending.holds, expected)
    assert.deepEqual(pending.generations, Object.fromEntries(Object.entries(expected).map(([harness, kind]) => [harness, kind === 'none' ? 0 : 1])))
  })
}

test('saveRegistry missing before-state conservatively holds every harness', async t => {
  const directory = await fixture(t)
  const repaired = await source(directory, 'models.yml')
  await rm(join(directory, 'models.yml'))
  assert.deepEqual(await saveRegistry(directory, repaired), { ok: true })
  assert.deepEqual((await readPending(directory)).holds, { pi: 'model', hermes: 'model', dsh: 'model' })
})
