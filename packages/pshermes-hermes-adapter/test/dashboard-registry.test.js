import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Document } from 'yaml'
import fs, { mkdtemp, readFile, writeFile, rm, mkdir, readdir, symlink } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addProvider, writeProviderSecret, readDashboardState } from '../src/dashboard-registry.js'
import { environment } from '../src/model-configuration.js'
import { readPending } from '../src/pending-holds.js'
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
