import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApplyEngine } from '../src/apply-engine.js'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'
import { createConfigurationSnapshot } from '../src/configuration-snapshot.js'
import { stringify } from 'yaml'

async function fixture(t, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-apply-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  // A dsh profile with both volatile namespaces, already in its projected form: the plan's dsh
  // write has no difference, so the drift check reads it and the live seam gets real sections.
  const dsh = join(directory, 'dsh.yml')
  const dshProfile = ['- id: llm-pi-ai', '  config: { providers: {} }',
    '- id: agent-default-model', '  config: { provider: example, model: basic }'].join('\n')
  const fresh = { environments: { hermes: { KEY: 'fresh' }, pi: { KEY: 'fresh-pi' } },
    targets: { dsh, dshEnv: join(directory, 'generated', 'dsh.env') }, entries: { dsh: [] },
    writes: [{ file: dsh, content: dshProfile, before: dshProfile },
      { file: join(directory, 'models.json'), content: '{}' },
      { file: join(directory, 'generated', 'dsh.env'), content: 'KEY=fresh-dsh\n' },
      { file: join(directory, '.pshermes-model-ownership.json'), content: '{}\n', before: '{}\n' }] }
  const calls = []
  const activated = []
  const snapshot = { current: { hermesEnvironment: { KEY: 'old' } }, swap(plan) {
    assert.equal(plan, fresh)
    calls.push('swap')
    this.current = plan
  } }
  const deps = {
    isIdle: async () => true,
    prepare: async path => { assert.equal(path, directory); calls.push('prepare'); return fresh },
    publish: async plan => {
      // The live dsh path shares the plan's write objects and only ever drops the profile write.
      assert.ok(plan.writes.every(write => fresh.writes.includes(write)))
      assert.deepEqual(plan.environments, fresh.environments)
      calls.push('publish')
    },
    restartHermesBackend: async environment => {
      assert.equal(environment, fresh.environments.hermes)
      assert.notEqual(snapshot.current, fresh)
      calls.push('restart')
      return { ok: true }
    },
    ...overrides,
  }
  return { directory, fresh, calls, activated, snapshot, deps, engine: createApplyEngine({ directory, snapshot, deps }) }
}

test('an apply is in progress for every step that could restart the backend', async t => {
  // Admission refuses while isApplying() is true, so the flag has to cover the restart, not just
  // the publication: a turn admitted after the idle check would be killed by it.
  const seen = []
  let engine
  const f = await fixture(t, {
    isIdle: async () => { seen.push(engine.isApplying()); return true },
    restartHermesBackend: async () => { seen.push(engine.isApplying()); return { ok: true } },
  })
  engine = f.engine
  assert.equal((await engine.requestApply()).ok, true)
  assert.deepEqual(seen, [true, true])
  assert.equal(engine.isApplying(), false, 'the window closes with the apply')
})

test('a second apply is refused while the first still owns the window', async t => {
  let release
  const gate = new Promise(done => { release = done })
  const f = await fixture(t, { publish: async () => { await gate } })
  const first = f.engine.requestApply()
  await new Promise(done => setImmediate(done))
  // Without the guard both would publish, and whichever finished first would reopen admission
  // while the other still restarts the backend.
  assert.deepEqual(await f.engine.requestApply(), { ok: false, error: 'Configuration apply is already running' })
  assert.equal(f.engine.isApplying(), true)
  release()
  assert.equal((await first).ok, true)
  assert.equal(f.engine.isApplying(), false)
})

test('a refused apply leaves no in-progress window behind', async t => {
  let engine
  const f = await fixture(t, { isIdle: async () => { engine.isApplying(); return false } })
  engine = f.engine
  assert.equal((await engine.requestApply()).ok, false)
  assert.equal(engine.isApplying(), false)
})

test('apply engine refuses while busy without preparing or publishing', async t => {
  const f = await fixture(t, { isIdle: async () => false })
  assert.equal((await f.engine.requestApply()).ok, false)
  assert.deepEqual(f.calls, [])
})

test('apply engine publishes the fresh plan, restarts with its exact environment, then swaps', async t => {
  const f = await fixture(t)
  assert.deepEqual(await f.engine.requestApply(), { ok: true, perRuntime: {
    hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart',
  } })
  assert.deepEqual(f.calls, ['prepare', 'publish', 'restart', 'swap'])
  assert.equal(f.snapshot.current, f.fresh)
})

test('apply engine publish failure leaves the snapshot untouched', async t => {
  const failure = new Error('Model configuration: changed after preflight')
  const f = await fixture(t, { publish: async () => { throw failure } })
  const current = f.snapshot.current
  assert.deepEqual(await f.engine.requestApply(), { ok: false, error: failure.message })
  assert.equal(f.snapshot.current, current)
  assert.deepEqual(f.calls, ['prepare'])
})

test('apply engine still swaps after a thrown Hermes restart failure', async t => {
  const f = await fixture(t, { restartHermesBackend: async () => { throw new Error('gateway failed') } })
  assert.equal((await f.engine.requestApply()).perRuntime.hermes, 'failed')
  assert.equal(f.snapshot.current, f.fresh)
})

for (const changedAfterPreflight of [false, true]) {
  test(`apply engine real native publication ${changedAfterPreflight ? 'refuses changed input' : 'adopts rotated credentials'}`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'pshermes-apply-native-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const pi = join(directory, 'pi'), hermes = join(directory, 'hermes'), dsh = join(directory, 'dsh.yml')
    await mkdir(pi)
    await mkdir(hermes)
    const registry = { version: 1,
      providers: {
        pshermes: { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
        example: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'KEY' } },
      models: { basic: { provider: 'example', model: 'basic', capabilities: {
        input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
      defaults: { pi: 'basic', hermes: 'basic', dsh: 'basic' },
      runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } },
    }
    await writeFile(join(directory, 'models.yml'), stringify(registry))
    await writeFile(join(directory, '.env'), 'KEY=old\nLOCAL_INFERENCE=local-inference-key\n', { mode: 0o600 })
    await writeFile(dsh, ['- id: llm-pi-ai', '  config: { providers: {} }', '- id: pshermes-hermes-adapter', '  config:',
      `    localProviderDirectory: ${JSON.stringify(directory)}`, ''].join('\n'))
    const snapshot = createConfigurationSnapshot(await prepareModelConfiguration(directory))
    const previous = snapshot.current
    // Rotating a credential recovers a published configuration, so publish one first.
    await publishModelConfiguration(await prepareModelConfiguration(directory))
    await writeFile(join(directory, '.env'), 'KEY=old\nLOCAL_INFERENCE=rotated-inference-key\n', { mode: 0o600 })
    let restarted = false
    const engine = createApplyEngine({ directory, snapshot, deps: {
      isIdle: async () => true,
      ...(changedAfterPreflight ? { prepare: async path => {
        const plan = await prepareModelConfiguration(path)
        await writeFile(join(directory, '.env'), 'KEY=changed-again\n', { mode: 0o600 })
        return plan
      } } : {}),
      restartHermesBackend: async environment => {
        restarted = true
        assert.equal(environment.LOCAL_INFERENCE, 'rotated-inference-key')
        assert.equal(snapshot.current, previous)
        return { ok: true }
      },
    } })
    const result = await engine.requestApply()
    assert.equal(result.ok, !changedAfterPreflight)
    assert.equal(restarted, !changedAfterPreflight)
    if (changedAfterPreflight) {
      assert.match(result.error, /Model configuration: publication:/)
      assert.equal(snapshot.current, previous)
    } else {
      assert.equal(snapshot.current.piEnvironment.LOCAL_INFERENCE, 'rotated-inference-key')
      assert.match(await readFile(join(pi, '.env'), 'utf8'), /rotated-inference-key/)
      assert.match(await readFile(join(hermes, '.env'), 'utf8'), /rotated-inference-key/)
    }
  })
}

test('apply engine preflight failure leaves the snapshot intact', async t => {
  const f = await fixture(t, { prepare: async () => { throw new Error('invalid registry') } })
  const current = f.snapshot.current
  assert.deepEqual(await f.engine.requestApply(), { ok: false, error: 'invalid registry' })
  assert.equal(f.snapshot.current, current)
  assert.deepEqual(f.calls, [])
})

test('apply engine marks an unexpected post-publication failure as committed', async t => {
  const f = await fixture(t)
  f.snapshot.swap = () => { throw new Error('snapshot unavailable') }
  assert.deepEqual(await f.engine.requestApply(), { ok: false, error: 'snapshot unavailable', committed: true })

})
