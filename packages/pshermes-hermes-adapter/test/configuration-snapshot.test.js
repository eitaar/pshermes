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
      runtimes: { pi: { directory: `/pi/${generation}` } } },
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
    assert.equal(current.needsAuthentication(prepared.entries[harness][0].provider, prepared.entries[harness][0].model, harness), false)
    assert.equal(current.needsAuthentication(prepared.entries[harness][1].provider, prepared.entries[harness][1].model, harness), true)
    assert.equal(current.needsAuthentication('missing', prepared.entries[harness][1].model, harness), false)
    assert.equal(current.needsAuthentication(prepared.entries[harness][1].provider, 'missing', harness), false)
  }
  assert.equal(current.piEnvironment, prepared.environments.pi)
  assert.equal(current.hermesEnvironment, prepared.environments.hermes)
  assert.equal(current.dshEnvironment, prepared.environments.dsh)
  assert.deepEqual(current.unsetEnv, { [prepared.registry.providers.key.apiKeyEnv]: undefined })
  assert.equal(current.piAgentDir, prepared.registry.runtimes.pi.directory)
  assert.equal(current.centralAuthenticationProvider, prepared.entries.pi[1].provider)
}

test('chatgptModelsForDsh follows the swap instead of staying boot-frozen', () => {
  const a = configuration('A')
  const b = configuration('B')
  const snapshot = createConfigurationSnapshot(a)
  const previous = snapshot.current
  assertGeneration(previous, a)
  assert.deepEqual(previous.chatgptModelsForDsh, ['chat-model-A'])
  assert.equal(Object.isFrozen(previous.chatgptModelsForDsh), true)
  snapshot.swap(b)
  assert.notEqual(snapshot.current, previous)
  assertGeneration(snapshot.current, b)
  assertGeneration(previous, a)
  assert.deepEqual(snapshot.current.chatgptModelsForDsh, ['chat-model-B'])
  assert.notEqual(snapshot.current.chatgptModelsForDsh, previous.chatgptModelsForDsh)
  // A built slice carries its own list: publication alone leaves dsh on the generation it adopted.
  assert.deepEqual(snapshot.activeFor('dsh').chatgptModelsForDsh, ['chat-model-A'])
  snapshot.activate('dsh', snapshot.current)
  assert.deepEqual(snapshot.activeFor('dsh').chatgptModelsForDsh, ['chat-model-B'])
})

for (const modelRoute of [false, '', 0]) {
  test(`index Hermes mount selects the registry default for modelRoute=${JSON.stringify(modelRoute)}`, async () => {
    const prepared = configuration('A')
    const snapshot = createConfigurationSnapshot(prepared)
    snapshot.swap(configuration('staged'))
    const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8')
    // Exercise the actual private mount closure without starting a native runtime.
    const mountSource = source.match(/const mount = (async options => \{[\s\S]*?\n  \})/)
    assert.ok(mountSource, 'index.js must define the Hermes mount closure')
    const mount = new Function('snapshot', 'ctx', 'deps', 'authority', 'handles', 'mountAgent', 'allowedEfforts',
      `return (${mountSource[1]})`)(snapshot, {}, {}, undefined, new Map(), async (_ctx, options) => options,
      (selected, harness) => {
        assert.equal(selected, prepared.entries.hermes[0], 'select the registry default entry')
        return allowedEfforts(selected, harness)
      })
    const mounted = await mount({ sessionId: 'falsy-route', modelRoute })
    assert.deepEqual(mounted.efforts, ['none', 'high'])
    assert.equal(mounted.modelRoute, modelRoute, 'do not rewrite the caller route')
  })
}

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
  test(`legacy configuration needsAuthentication(${harness}) is false`, () => {
    assert.equal(createConfigurationSnapshot(undefined).current.needsAuthentication('provider', 'model', harness), false)
  })
}
for (const field of ['piEnvironment', 'hermesEnvironment', 'dshEnvironment', 'unsetEnv']) {
  test(`legacy configuration ${field} is empty`, () => {
    assert.deepEqual(createConfigurationSnapshot(undefined).current[field], {})
  })
}
for (const field of ['piAgentDir', 'centralAuthenticationProvider']) {
  test(`legacy configuration ${field} is undefined`, () => {
    assert.equal(createConfigurationSnapshot(undefined).current[field], undefined)
  })
}
test('legacy configuration has no Host-bound dsh models even after swap', () => {
  const snapshot = createConfigurationSnapshot(undefined)
  assert.deepEqual(snapshot.current.chatgptModelsForDsh, [])
  snapshot.swap(configuration('B'))
  // Publication follows the swap, but the legacy mount never activates a slice, so admission keeps
  // the empty list its own startup snapshot carried.
  assert.deepEqual(snapshot.current.chatgptModelsForDsh, ['chat-model-B'])
  assert.deepEqual(snapshot.activeFor('dsh').chatgptModelsForDsh, [])
})
test('configuration without a matching default returns undefined', () => {
  const prepared = configuration('A')
  prepared.registry.defaults.hermes = 'missing'
  assert.equal(createConfigurationSnapshot(prepared).current.defaultEntryFor('hermes'), undefined)
})

test('configuration snapshot keeps per-harness Active views distinct from staged publication', () => {
  const snapshot = createConfigurationSnapshot(configuration('A'))
  const startup = snapshot.current
  const fresh = configuration('B')
  snapshot.swap(fresh)
  for (const harness of ['hermes', 'pi', 'dsh']) assert.equal(snapshot.activeFor(harness), startup)
  snapshot.activate('hermes', snapshot.current)
  assert.equal(snapshot.activeFor('hermes'), snapshot.current)
  assert.equal(snapshot.activeFor('pi'), startup)
  assert.equal(snapshot.activeFor('dsh'), startup)
  snapshot.activate('pi', snapshot.current)
  assertGeneration(snapshot.activeFor('pi'), fresh)
})

test('configuration snapshot refuses activation of stale or unpublished snapshots', () => {
  const snapshot = createConfigurationSnapshot(configuration('A'))
  const startup = snapshot.current
  snapshot.swap(configuration('B'))
  assert.throws(() => snapshot.activate('pi', startup), /published/)
  assert.throws(() => snapshot.activate('hermes', {}), /published/)
  assert.equal(snapshot.activeFor('pi'), startup)
})

test('legacy Active accessors preserve all original values and activation is a no-op', () => {
  const snapshot = createConfigurationSnapshot(undefined)
  const startup = snapshot.current
  for (const harness of ['hermes', 'pi', 'dsh']) {
    snapshot.activate(harness, startup)
    assert.equal(snapshot.activeFor(harness), startup)
    assert.equal(snapshot.activeFor(harness).entriesFor(harness), undefined)
    assert.deepEqual(snapshot.activeFor(harness).catalogFor(harness), [])
    assert.equal(snapshot.activeFor(harness).defaultEntryFor(harness), undefined)
    assert.equal(snapshot.activeFor(harness).needsAuthentication('p', 'm', harness), false)
  }
  for (const field of ['piEnvironment', 'hermesEnvironment', 'dshEnvironment', 'unsetEnv']) assert.deepEqual(startup[field], {})
  for (const field of ['piAgentDir', 'centralAuthenticationProvider']) assert.equal(startup[field], undefined)
})

for (const harness of ['hermes', 'pi']) test(`index ${harness} catalog and default accessors read only Active configuration`, async () => {
  const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8')
  for (const [accessor, method] of [['getCatalog', 'catalogFor'], ['getDefaultEntry', 'defaultEntryFor']]) {
    const snapshot = createConfigurationSnapshot(configuration('A'))
    const expression = `() => snapshot.activeFor('${harness}').${method}('${harness}')`
    assert.ok(source.includes(`${accessor}: ${expression}`), `index wires ${accessor} to the Active ${harness} view`)
    const read = new Function('snapshot', `return (${expression})`)(snapshot)
    const before = read()
    snapshot.swap(configuration('B'))
    assert.deepEqual(read(), before, 'staged publication cannot alter selection')
    snapshot.activate(harness, snapshot.current)
    assert.deepEqual(read(), snapshot.current[method](harness))
  }
})
