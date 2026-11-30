import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse, stringify } from 'yaml'
import { canonicalView } from '../src/mapping.js'
import { canonicalRegistry } from '../src/model-registry.js'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'

test('a saved view is canonicalized once and then left alone', () => {
  const legacy = { cwd: '/workspace', modelRoute: { model: 'openai@reg-1/gpt-6.2-sol', provider: 'pshermes' } }
  const canonical = canonicalView(legacy)
  assert.deepEqual(canonical.modelRoute, { model: 'openai/gpt-6.2-sol', provider: 'pshermes' })
  assert.equal(canonicalView(canonical), canonical, 'a second pass returns the same object')
  // Nothing to migrate: the same object is returned, so the store is not rewritten.
  const stable = { cwd: '/workspace', modelRoute: { model: 'work/alpha', provider: 'pshermes' } }
  assert.equal(canonicalView(stable), stable)
  const bare = { cwd: '/workspace' }
  assert.equal(canonicalView(bare), bare)
})

test('the registry is read under stable identity, refusing two declarations that differ only by registration', () => {
  const registry = { version: 1, providers: {}, models: {
    'example@reg-old/basic': { provider: 'example', model: 'basic' },
    'work/other': { provider: 'work', model: 'other' },
  }, defaults: { pi: 'example@reg-old/basic', hermes: 'work/other', dsh: 'work/other' }, runtimes: {} }
  const canonical = canonicalRegistry(registry)
  assert.deepEqual(Object.keys(canonical.models), ['example/basic', 'work/other'])
  assert.deepEqual(canonical.defaults, { pi: 'example/basic', hermes: 'work/other', dsh: 'work/other' })
  assert.deepEqual(canonicalRegistry(canonical), canonical, 'canonicalizing again changes nothing')
  // Both orders collide: which declaration survived must not depend on YAML order.
  const legacyFirst = {
    'example@reg-a/basic': { provider: 'example', model: 'basic' },
    'example/basic': { provider: 'example', model: 'basic' },
  }
  const stableFirst = {
    'example/basic': { provider: 'example', model: 'basic' },
    'example@reg-a/basic': { provider: 'example', model: 'basic' },
  }
  for (const models of [legacyFirst, stableFirst,
    { 'example@reg-a/basic': { provider: 'example', model: 'basic' }, 'example@reg-b/basic': { provider: 'example', model: 'basic' } }]) {
    assert.throws(() => canonicalRegistry({ ...registry, models }), /models: two declarations resolve to the same model id/)
  }
})

async function fixture(t, registryOverrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pshermes-stable-id-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'central')
  const pi = join(root, 'pi')
  const hermes = join(root, 'hermes')
  const dsh = join(root, 'dsh', 'profiles', 'test', 'cordis.patch.yml')
  await Promise.all([directory, pi, hermes, join(root, 'dsh', 'profiles', 'test')].map(path => mkdir(path, { recursive: true })))
  // A registry saved before the migration: the declared key and every default name the old id.
  await writeFile(join(directory, 'models.yml'), stringify({
    version: 1,
    providers: {
      pshermes: { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
      example: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'EXAMPLE_API_KEY' },
    },
    models: { 'example@reg-old/basic': { provider: 'example', model: 'basic',
      capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
    defaults: { pi: 'example@reg-old/basic', hermes: 'example@reg-old/basic', dsh: 'example@reg-old/basic' },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } },
    ...registryOverrides,
  }))
  await writeFile(join(directory, '.env'),
    'LOCAL_INFERENCE=local-inference-key\nEXAMPLE_API_KEY=stable-id-secret\n', { mode: 0o600 })
  // The persisted native default still names the legacy id.
  await writeFile(dsh, ['- id: llm-pi-ai', '  config: {}',
    '- id: agent-default-model', '  config:', '    provider: pshermes', '    model: example@reg-old/basic',
    '- id: pshermes-hermes-adapter', '  config:', `    localProviderDirectory: ${JSON.stringify(directory)}`, ''].join('\n'))
  return { directory, pi, hermes, dsh }
}

const output = (plan, suffix) => plan.writes.find(write => write.file.endsWith(suffix)).content

test('the one-time migration rewrites every persisted reference to the stable id, and only once', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  const dsh = parse(output(plan, 'cordis.patch.yml'))
  assert.equal(dsh.find(row => row.id === 'agent-default-model').config.model, 'example/basic')
  // An API-key connection keeps its own picker group, so the provider travels with the id.
  assert.equal(dsh.find(row => row.id === 'agent-default-model').config.provider, 'pshermes-example')
  assert.deepEqual(JSON.parse(output(plan, 'models.json')).providers.pshermes.models, [{ id: 'example/basic' }])
  assert.equal(JSON.parse(output(plan, 'settings.json')).defaultModel, 'example/basic')
  assert.equal(parse(output(plan, 'config.yaml')).model.default, 'example/basic')
  for (const write of plan.writes) assert.doesNotMatch(write.content, /@reg-old\//, write.file)

  await publishModelConfiguration(plan)
  // Second start: the migrated documents are the desired ones, so nothing is left to apply.
  const again = await prepareModelConfiguration(f.directory)
  const drifted = again.writes.filter(write => write.content !== write.before).map(write => write.file)
  assert.deepEqual(drifted, [], 'the migration is complete, not pending')
  assert.equal(parse(await readFile(f.dsh, 'utf8')).find(row => row.id === 'agent-default-model').config.model, 'example/basic')
})

test('an undeclared ChatGPT default keeps the plan provider, not the connection group', async t => {
  // A catalog-only install declares no models: the default names the live catalog id, so the plan
  // fact the provider needs can only come from the connection's authentication.
  const f = await fixture(t, {
    providers: {
      pshermes: { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
      openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' },
    },
    models: {},
    defaults: { pi: 'openai@reg-1/gpt-6.2-sol', hermes: 'openai@reg-1/gpt-6.2-sol', dsh: 'openai@reg-1/gpt-6.2-sol' },
  })
  const plan = await prepareModelConfiguration(f.directory)
  const dsh = parse(output(plan, 'cordis.patch.yml'))
  const row = dsh.find(patch => patch.id === 'agent-default-model').config
  assert.equal(row.model, 'openai/gpt-6.2-sol')
  assert.equal(row.provider, 'pshermes', 'the adapter publishes this model under the one plan route')
  assert.equal(JSON.parse(output(plan, 'settings.json')).defaultProvider, 'pshermes')
  assert.equal(parse(output(plan, 'config.yaml')).model.provider, 'custom:pshermes')
})

test('an undeclared default whose connection lives outside models.yml keeps the plan provider', async t => {
  // docs/install.md's catalog-only layout: connections are configured on the local provider, so
  // models.yml holds no connection to ask about. Only the SIWC connection ever minted a
  // registration-qualified id, which is the remaining evidence that this default is a plan offering.
  const f = await fixture(t, {
    providers: { pshermes: { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' } },
    models: {},
    defaults: { pi: 'plan@reg-1/org/m', hermes: 'plan@reg-1/org/m', dsh: 'plan@reg-1/org/m' },
  })
  const plan = await prepareModelConfiguration(f.directory)
  const row = parse(output(plan, 'cordis.patch.yml')).find(patch => patch.id === 'agent-default-model').config
  assert.equal(row.model, 'plan/org/m')
  assert.equal(row.provider, 'pshermes', 'the plan group is the one the catalog rows are published under')
  assert.equal(JSON.parse(output(plan, 'settings.json')).defaultProvider, 'pshermes')
  assert.equal(parse(output(plan, 'config.yaml')).model.provider, 'custom:pshermes')
})

test('a saved session route is rewritten in place on open and stays canonical', { skip: !process.env.PSHERMES_DSH_ENTRY }, () => {
  const source = `
    import assert from 'node:assert/strict';
    import { openMappings } from ${JSON.stringify(new URL('../src/mapping.js', import.meta.url).href)};
    process.argv[1] = process.env.PSHERMES_DSH_ENTRY;
    const tables = new Map([['sessions', new Map()], ['deletions', new Map()],
      ['views', new Map([['session-1', { cwd: '/workspace', modelRoute: { model: 'openai@reg-1/gpt-6.2-sol', provider: 'pshermes' } }]])]]);
    const writes = [];
    const domain = { table: name => ({
      get: key => tables.get(name).get(key),
      put: async (key, value) => { writes.push([name, key, value.modelRoute?.model]); tables.get(name).set(key, value) },
      update: async (key, fn) => { const next = fn(tables.get(name).get(key)); tables.get(name).set(key, next); return next },
      entries: () => tables.get(name).entries(),
      delete: async key => tables.get(name).delete(key),
    }), close() {} };
    const first = await openMappings({ storageDomain: { async open() { return domain } } });
    assert.deepEqual(first.views(), [['session-1', { cwd: '/workspace', modelRoute: { model: 'openai/gpt-6.2-sol', provider: 'pshermes' } }]]);
    await first.close();
    assert.deepEqual(writes, [['views', 'session-1', 'openai/gpt-6.2-sol']], 'the stored row is rewritten once');
    const second = await openMappings({ storageDomain: { async open() { return domain } } });
    await second.close();
    assert.equal(writes.length, 1, 'a migrated row is not rewritten again');
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})
