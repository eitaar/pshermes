import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chmod, lstat, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { readinessOf, defaultModelRegistryDir, referencedChatgptProviders } from '../src/readiness.js'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pshermes-readiness-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'central'), pi = join(root, 'pi'), hermes = join(root, 'hermes'), dsh = join(root, 'dsh.yml')
  await Promise.all([directory, pi, hermes].map(path => mkdir(path, { recursive: true })))
  const registry = { version: 1,
    providers: {
      pshermes: { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
      river: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'KEY' } },
    models: { basic: { provider: 'river', model: 'basic', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
    defaults: { pi: 'basic', hermes: 'basic', dsh: 'basic' },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } } }
  const save = () => writeFile(join(directory, 'models.yml'), stringify(registry))
  await save()
  await writeFile(join(directory, '.env'), 'KEY=fixture\nLOCAL_INFERENCE=local-inference-key\n', { mode: 0o600 })
  await writeFile(dsh, ['- id: llm-pi-ai', '  config: { providers: {} }', '- id: pshermes-hermes-adapter', '  config:',
    `    localProviderDirectory: ${JSON.stringify(directory)}`, ''].join('\n'))
  return { root, directory, registry, save, dsh, pi, hermes }
}

test('an unset registry directory is uninitialized on config and environment alike', async () => {
  const prepare = () => assert.fail('an unset directory has nothing to prepare')
  assert.deepEqual(await readinessOf({}, { prepare, env: {} }), { state: 'uninitialized' })
  assert.deepEqual(await readinessOf({}, { prepare, env: { PSHERMES_MODEL_CONFIG_DIR: '' } }), { state: 'uninitialized' })
})

test('the config row names the directory only before the environment is consulted', async t => {
  const f = await fixture(t)
  const bare = join(f.root, 'bare')
  await mkdir(bare)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory },
    { env: { PSHERMES_MODEL_CONFIG_DIR: bare } }), { state: 'active' })
  assert.deepEqual(await readinessOf({}, { env: { PSHERMES_MODEL_CONFIG_DIR: f.directory } }), { state: 'active' })
  assert.deepEqual(await readinessOf({}, { env: { PSHERMES_MODEL_CONFIG_DIR: bare } }), { state: 'uninitialized' })
})

test('a missing or unreadable models.yml is uninitialized, not a defect to repair', async t => {
  const f = await fixture(t)
  const unexpected = () => assert.fail('an absent registry cannot be prepared')
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.root }, { prepare: unexpected, env: {} }), { state: 'uninitialized' })
  await rm(join(f.directory, 'models.yml'))
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { prepare: unexpected, env: {} }), { state: 'uninitialized' })
  await mkdir(join(f.directory, 'models.yml'))
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { prepare: unexpected, env: {} }), { state: 'uninitialized' })
})

test('projected native files matching the registry are active', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { env: {} }), { state: 'active' })
})

test('any drift from the registry is stale, including one edited native file', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  await writeFile(join(f.pi, 'models.json'), (await readFile(join(f.pi, 'models.json'), 'utf8')).replace('$LOCAL_INFERENCE', '$EDITED'))
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { env: {} }), { state: 'stale' })
})

// A live Apply lets dsh serialize its own profile, so equal meaning in different bytes is not drift.
test('a dsh profile whose bytes differ but semantics match is active', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  await writeFile(f.dsh, (await readFile(f.dsh, 'utf8')).replace('model: basic', 'model: "basic"'))
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { env: {} }), { state: 'active' })
})

test('a dsh profile with real semantic drift is still stale', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  await writeFile(f.dsh, (await readFile(f.dsh, 'utf8')).replace('model: basic', 'model: other'))
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { env: {} }), { state: 'stale' })
})

// The fallback is for the dsh profile alone: another runtime's drift is never rescued by it.
test('non-dsh drift keeps readiness stale even when only its bytes changed', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  // Minified JSON is YAML-equal to the projection, so only ownership of the file can hold the install.
  const pi = join(f.pi, 'models.json')
  await writeFile(pi, JSON.stringify(JSON.parse(await readFile(pi, 'utf8'))))
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { env: {} }), { state: 'stale' })
  await writeFile(f.dsh, (await readFile(f.dsh, 'utf8')).replace('model: basic', 'model: "basic"'))
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { env: {} }), { state: 'stale' })
})

// An unparsable profile is drift, not a reason to fail readiness with a raw parser error.
test('an unparsable dsh profile is stale rather than a raw error', async t => {
  const f = await fixture(t)
  const plan = { targets: { dsh: f.dsh }, registry: { providers: {} },
    writes: [{ file: f.dsh, content: '- id: llm-pi-ai\n', before: '- &a [*a]\n' }] }
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { prepare: async () => plan, env: {} }),
    { state: 'stale' })
})

// A tag is part of the row: a literal and a same-text !!js expression are different configurations,
// and toJS() would erase exactly that difference.
test('a dsh row whose literal became a same-text !!js expression is stale', async t => {
  const f = await fixture(t)
  const compare = async (content, before) => {
    const plan = { targets: { dsh: f.dsh }, registry: { providers: {} }, writes: [{ file: f.dsh, content, before }] }
    return (await readinessOf({ modelRegistryDir: f.directory }, { prepare: async () => plan, env: {} })).state
  }
  const literal = '- id: pshermes-hermes-adapter\n  disabled: true\n'
  const tagged = '- id: pshermes-hermes-adapter\n  disabled: !!js true\n'
  assert.equal(await compare(tagged, literal), 'stale', 'a tag is a meaning, not formatting')
  assert.equal(await compare(literal, tagged), 'stale', 'and the difference is symmetric')
  // An unchanged tagged row is not drift: dsh's own expressions are legitimate profile content.
  assert.equal(await compare(tagged, tagged), 'active')
  // A live Apply serializes the profile itself, so quoting, key order and comments stay accepted.
  assert.equal(await compare('- id: pshermes-hermes-adapter\n  disabled: !!js true\n  config: {x: alpha, y: 2}\n',
    '# owner note\n- config: {y: 2, x: "alpha"} # inline\n  id: pshermes-hermes-adapter\n  disabled: !!js true\n'), 'active')
})

// yaml records syntax errors without throwing and toJS still converts the recovered nodes, so a
// truncated profile can recover to the same value as a well-formed one; corruption is not equality.
test('a corrupt but recoverable dsh profile is stale, not equal by its recovered value', async t => {
  const f = await fixture(t)
  const compare = async (content, before) => {
    const plan = { targets: { dsh: f.dsh }, registry: { providers: {} }, writes: [{ file: f.dsh, content, before }] }
    return (await readinessOf({ modelRegistryDir: f.directory }, { prepare: async () => plan, env: {} })).state
  }
  assert.equal(await compare('[x]', '[x'), 'stale', 'recovered value must not rescue truncated bytes')
  // Two malformed inputs recover to different values, so only the errors check keeps them stale alike.
  assert.equal(await compare('[x,', '[x'), 'stale', 'malformed is not a meaning two sides can share')
})

test('a missing .env secret is validation with the sanitized defect text', async t => {
  const f = await fixture(t)
  await writeFile(join(f.directory, '.env'), 'KEY=\n', { mode: 0o600 })
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { env: {} }), { state: 'validation',
    defect: 'Model configuration: providers[0].apiKeyEnv: missing or empty required credential in adjacent .env' })
})

test('a raw parser failure never reaches the readiness defect', async t => {
  const f = await fixture(t)
  for (const thrown of [new Error('https://private.invalid/?code=secret at /private/path'), { message: undefined }]) {
    const result = await readinessOf({ modelRegistryDir: f.directory }, { prepare: () => { throw thrown }, env: {} })
    assert.equal(result.state, 'validation')
    assert.equal(result.defect, 'Model configuration: readiness: cannot prepare the model configuration')
  }
})

// A ChatGPT-backed route cannot serve before sign-in, and the dashboard's Setup flow leads with it.
const chatgpt = registry => {
  registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  registry.models.sol = { provider: 'openai', model: 'sol',
    capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } }
  registry.defaults = { pi: 'basic', hermes: 'basic', dsh: 'sol' }
}

test('a chatgpt-referencing install is active only once its account is stored', async t => {
  const f = await fixture(t)
  chatgpt(f.registry)
  await f.save()
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  const status = state => async () => ({ state })
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { env: {}, authStatus: status('stored') }),
    { state: 'active' })
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { env: {}, authStatus: status('signed-out') }),
    { state: 'uninitialized' })
})

test('an API-key-only install needs no account', async t => {
  const f = await fixture(t)
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory },
    { env: {}, authStatus: async () => ({ state: 'signed-out' }) }), { state: 'active' })
})

test('an empty or relative location falls back instead of naming a directory', () => {
  const windows = process.platform === 'win32'
  const resolved = defaultModelRegistryDir(windows ? { LOCALAPPDATA: '' } : { XDG_CONFIG_HOME: '' })
  assert.equal(resolved.startsWith('\\\\'), false, 'a fallback is never a network path')
  assert.match(resolved, /[\\/]pshermes[\\/]config$|[\\/]pshermes$/)
  if (!windows) assert.deepEqual(defaultModelRegistryDir({ XDG_CONFIG_HOME: '' }),
    defaultModelRegistryDir({}), 'an empty XDG names nothing')
  const relative = defaultModelRegistryDir(windows ? { LOCALAPPDATA: 'relative/dir' } : { XDG_CONFIG_HOME: 'relative/dir' })
  assert.equal(relative.includes('relative'), false, 'a relative location is not a directory to grow into')
})

test('a relative registry directory is a configuration defect, not a state', async () => {
  assert.deepEqual(await readinessOf({ modelRegistryDir: 'relative/dir' }, { env: {} }), { state: 'validation',
    defect: 'Model configuration: readiness: configuration directory must be absolute' })
})

// R2-5: a registered provider no entry projects needs no account, so it must not gate the install.
test('an enabled but unreferenced chatgpt provider needs no account', async t => {
  const f = await fixture(t)
  f.registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  await f.save()
  await publishModelConfiguration(await prepareModelConfiguration(f.directory))
  assert.deepEqual(referencedChatgptProviders(await prepareModelConfiguration(f.directory)), [])
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory },
    { env: {}, authStatus: async () => ({ state: 'signed-out' }) }), { state: 'active' })
})

test('a referenced chatgpt provider is the set the sign-in gate uses', async t => {
  const f = await fixture(t)
  chatgpt(f.registry)
  await f.save()
  assert.deepEqual(referencedChatgptProviders(await prepareModelConfiguration(f.directory)), ['openai'])
})

// R2-7: a regular file this Host cannot read is uninitialized, not a schema defect to repair.
// win32 cannot express a mode-000 file portably (ACLs, not POSIX bits), so this is POSIX-only.
test('an unreadable regular models.yml is uninitialized rather than validation', {
  skip: process.platform === 'win32' ? 'win32 expresses readability through ACLs, not mode bits' : false,
}, async t => {
  const f = await fixture(t)
  await chmod(join(f.directory, 'models.yml'), 0o000)
  t.after(() => chmod(join(f.directory, 'models.yml'), 0o600).catch(() => {}))
  const unexpected = () => assert.fail('an unreadable registry cannot be prepared')
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { prepare: unexpected, env: {} }),
    { state: 'uninitialized' })
})

// The same reclassification, provable on every platform: any failure of the models.yml read itself
// is uninitialized. Only that read may reclassify — prepare's schema defects stay validation.
test('a models.yml read failure is uninitialized, not a schema defect', async t => {
  const f = await fixture(t)
  const disappear = async file => {
    const info = await lstat(file)
    await rm(file)
    return info
  }
  const unexpected = () => assert.fail('an unreadable registry cannot be prepared')
  assert.deepEqual(await readinessOf({ modelRegistryDir: f.directory }, { prepare: unexpected, env: {}, stat: disappear }),
    { state: 'uninitialized' })
})
