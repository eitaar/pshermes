import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { createConfigurationSnapshot, allowedEfforts } from '../src/configuration-snapshot.js'

function configuration(generation) {
  const providers = {
    key: { apiKeyEnv: `KEY_${generation}` },
    chat: { auth: 'chatgpt' },
  }
  const entries = Object.fromEntries(['hermes', 'pi', 'dsh'].map(harness => [harness, [
    { id: `key-${generation}`, model: `key-model-${generation}`, provider: `key-${harness}`,
      definition: providers.key, reasoning: { none: null, high: 'high' } },
    { id: `chat-${generation}`, model: `chat-model-${generation}`, provider: `chat-${harness}`,
      definition: providers.chat, reasoning: { off: null } },
  ]]))
  return {
    registry: { providers, defaults: { hermes: `key-${generation}`, pi: `chat-${generation}`, dsh: `chat-${generation}` },
      runtimes: { pi: { directory: `/pi/${generation}` }, hermes: { directory: `/hermes/${generation}` } } },
    entries,
    environments: { pi: { [`KEY_${generation}`]: `pi-${generation}` }, hermes: { [`KEY_${generation}`]: `hermes-${generation}` }, dsh: { [`KEY_${generation}`]: `dsh-${generation}` } },
    writes: [],
  }
}

function assertGeneration(current, prepared) {
  for (const harness of ['hermes', 'pi', 'dsh']) {
    assert.equal(current.entriesFor(harness), prepared.entries[harness])
    const selected = prepared.entries[harness].find(entry => entry.id === prepared.registry.defaults[harness])
    assert.deepEqual(current.defaultEntryFor(harness), { model: selected.model, provider: selected.provider })
    assert.deepEqual(current.catalogFor(harness), prepared.entries[harness].map((entry, index) => ({
      model: entry.model, provider: entry.provider,
      reasoning: { efforts: index === 1 ? [{ id: 'off', name: 'Off' }]
        : [...(harness === 'hermes' ? [{ id: 'none', name: 'Off' }] : []), { id: 'high', name: 'High' }] },
    })))
  }
  assert.equal(current.piEnvironment, prepared.environments.pi)
  assert.equal(current.hermesEnvironment, prepared.environments.hermes)
  assert.equal(current.dshEnvironment, prepared.environments.dsh)
  assert.deepEqual(current.unsetEnv, { [prepared.registry.providers.key.apiKeyEnv]: undefined })
  assert.equal(current.piAgentDir, prepared.registry.runtimes.pi.directory)
  assert.equal(current.hermesAgentDir, prepared.registry.runtimes.hermes.directory)
}

for (const modelRoute of [false, '', 0]) {
  test(`index Hermes mount selects the registry default for modelRoute=${JSON.stringify(modelRoute)}`, async () => {
    const prepared = configuration('A')
    const snapshot = createConfigurationSnapshot(prepared)
    const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8')
    // Exercise the actual private mount closure without starting a native runtime.
    const mountSource = source.match(/const mount = (async options => \{[\s\S]*?\n  \})/)
    assert.ok(mountSource, 'index.js must define the Hermes mount closure')
    const mount = new Function('snapshot', 'ctx', 'deps', 'authority', 'handles', 'mountAgent', 'allowedEfforts',
      'localNativeProvider', 'CHAT_ROW', 'nativeProviderFor',
      `return (${mountSource[1]})`)(snapshot, {}, {}, undefined, new Map(), async (_ctx, options) => options,
      (selected, harness) => {
        assert.equal(selected, prepared.entries.hermes[0], 'select the registry default entry')
        return allowedEfforts(selected, harness)
      }, value => value === 'hermes' ? 'custom:pshermes' : 'pshermes', '-chat',
      async () => 'custom:pshermes')
    const mounted = await mount({ sessionId: 'falsy-route', modelRoute })
    assert.deepEqual(mounted.efforts, ['none', 'high'])
    assert.equal(mounted.modelRoute, modelRoute, 'do not rewrite the caller route')
  })
}

// A loopback install serves models by their catalog offering id, so a declaration whose wire name
// differs must not become the model a new conversation starts on: the harness would be asked for a
// model its own projection never declared.
test('a loopback default names the catalog offering, never the declared wire name', () => {
  const prepared = { ...configuration('A'), localDsh: { directory: '/dsh', inferenceKey: 'key' } }
  const current = createConfigurationSnapshot(prepared).current
  // The fixture's Pi default is 'chat-A', declared with the wire model 'chat-model-A'.
  assert.deepEqual(current.defaultEntryFor('pi'), { model: 'chat-A', provider: 'pshermes' })
  assert.deepEqual(current.defaultEntryFor('hermes'), { model: 'key-A', provider: 'custom:pshermes' })
})

test('an install without a loopback row keeps the declared wire identity', () => {
  const current = createConfigurationSnapshot(configuration('A')).current
  assert.deepEqual(current.defaultEntryFor('pi'), { model: 'chat-model-A', provider: 'chat-pi' })
})

for (const harness of ['hermes', 'pi', 'dsh']) {
  test(`legacy configuration entriesFor(${harness}) is undefined`, () => {
    assert.equal(createConfigurationSnapshot(undefined).current.entriesFor(harness), undefined)
  })
  test(`legacy configuration catalogFor(${harness}) is empty`, () => {
    assert.deepEqual(createConfigurationSnapshot(undefined).current.catalogFor(harness), [])
  })
  test(`legacy configuration defaultEntryFor(${harness}) is undefined`, () => {
    assert.equal(createConfigurationSnapshot(undefined).current.defaultEntryFor(harness), undefined)
  })
}
for (const field of ['piEnvironment', 'hermesEnvironment', 'dshEnvironment', 'unsetEnv']) {
  test(`legacy configuration ${field} is empty`, () => {
    assert.deepEqual(createConfigurationSnapshot(undefined).current[field], {})
  })
}
for (const field of ['piAgentDir']) {
  test(`legacy configuration ${field} is undefined`, () => {
    assert.equal(createConfigurationSnapshot(undefined).current[field], undefined)
  })
}
test('configuration without a matching default returns undefined', () => {
  const prepared = configuration('A')
  prepared.registry.defaults.hermes = 'missing'
  assert.equal(createConfigurationSnapshot(prepared).current.defaultEntryFor('hermes'), undefined)
})

// apply() mounts a configured session before it reaches the resolver's line, so only a hoisted
// declaration is safe there; a const arrow threw ReferenceError for that very path.
test('the Hermes native provider resolver is hoisted above the configured-session mount', async () => {
  const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8')
  assert.ok(source.includes('const handle = await mount('), 'a configured session is mounted during apply')
  assert.match(source, /async function nativeProviderFor\(/u)
})
