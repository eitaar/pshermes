import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApplyEngine, firstPublishError } from '../src/apply-engine.js'
import { readPending, setPending } from '../src/pending-holds.js'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'
import { createConfigurationSnapshot } from '../src/configuration-snapshot.js'
import { stringify } from 'yaml'

async function fixture(t, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-apply-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const harness of ['hermes', 'pi', 'dsh']) await setPending(directory, harness, 'credential')
  // A dsh profile with both volatile namespaces, already in its projected form: the plan's dsh
  // write has no difference, so the drift check reads it and the live seam gets real sections.
  const dsh = join(directory, 'dsh.yml')
  const dshProfile = ['- id: llm-pi-ai', '  config: { providers: {} }',
    '- id: agent-default-model', '  config: { provider: river, model: basic }'].join('\n')
  const fresh = { environments: { hermes: { KEY: 'fresh' }, pi: { KEY: 'fresh-pi' } },
    targets: { dsh, dshEnv: join(directory, 'generated', 'dsh.env') }, entries: { dsh: [] },
    writes: [{ file: dsh, content: dshProfile, before: dshProfile },
      { file: join(directory, 'models.json'), content: '{}' },
      { file: join(directory, 'generated', 'dsh.env'), content: 'KEY=fresh-dsh\n' },
      { file: join(directory, '.pshermes-model-ownership.json'), content: '{}\n', before: '{}\n' }] }
  const calls = []
  const activated = []
  const snapshot = { activate(harness, verified) {
    assert.equal(verified, this.current)
    activated.push(harness)
  }, current: { hermesEnvironment: { KEY: 'old' } }, swap(plan) {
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
    piSpawnVerified: async () => { calls.push('pi-verified') },
    ...overrides,
  }
  return { directory, fresh, calls, activated, snapshot, deps, engine: createApplyEngine({ directory, snapshot, deps }) }
}

test('apply engine refuses while busy without preparing, publishing or touching pending', async t => {
  const f = await fixture(t, { isIdle: async () => false })
  const before = await readPending(f.directory)
  assert.equal((await f.engine.requestApply()).ok, false)
  assert.deepEqual(f.calls, [])
  assert.deepEqual(await readPending(f.directory), before)
})

test('apply engine publishes the fresh plan, restarts with its exact environment, then swaps', async t => {
  const f = await fixture(t)
  assert.deepEqual(await f.engine.requestApply(), { ok: true, perRuntime: {
    hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart',
  } })
  assert.deepEqual(f.calls, ['prepare', 'publish', 'restart', 'swap'])
  assert.equal(f.snapshot.current, f.fresh)
  assert.deepEqual((await readPending(f.directory)).holds, { hermes: 'none', pi: 'credential', dsh: 'credential' })
})

test('apply engine publish failure leaves pending and snapshot untouched', async t => {
  const failure = new Error('Model configuration: changed after preflight')
  const f = await fixture(t, { publish: async () => { throw failure } })
  const before = await readPending(f.directory)
  const current = f.snapshot.current
  assert.deepEqual(await f.engine.requestApply(), { ok: false, error: failure.message })
  assert.equal(f.snapshot.current, current)
  assert.deepEqual(await readPending(f.directory), before)
  assert.deepEqual(f.calls, ['prepare'])
})

test('apply engine Pi verification clears only Pi and requires a published generation', async t => {
  const f = await fixture(t, { restartHermesBackend: async () => ({ ok: false, detail: 'external owner' }) })
  await f.engine.piSpawnVerified(f.engine.piGeneration)
  assert.equal((await readPending(f.directory)).holds.pi, 'credential')
  const result = await f.engine.requestApply()
  assert.equal(result.perRuntime.hermes, 'failed')
  await f.engine.piSpawnVerified(f.engine.piGeneration)
  assert.deepEqual((await readPending(f.directory)).holds, { hermes: 'credential', pi: 'none', dsh: 'credential' })
  assert.equal(f.calls.at(-1), 'pi-verified')
})

test('apply engine Pi verification cannot clear a later edit or an older spawn generation', async t => {
  const f = await fixture(t)
  await f.engine.requestApply()
  const oldGeneration = f.engine.piGeneration
  await setPending(f.directory, 'pi', 'credential')
  await f.engine.piSpawnVerified(oldGeneration)
  assert.equal((await readPending(f.directory)).holds.pi, 'credential')
  await f.engine.requestApply()
  await f.engine.piSpawnVerified(oldGeneration)
  assert.equal((await readPending(f.directory)).holds.pi, 'credential')
  await f.engine.piSpawnVerified(f.engine.piGeneration)
  assert.equal((await readPending(f.directory)).holds.pi, 'none')
})

test('apply engine captures holds before prepare so a concurrent edit wins over activation', async t => {
  const f = await fixture(t)
  f.deps.prepare = async () => {
    await setPending(f.directory, 'hermes', 'credential')
    await setPending(f.directory, 'pi', 'credential')
    return f.fresh
  }
  assert.equal((await f.engine.requestApply()).perRuntime.hermes, 'applied-hold-remains')
  await f.engine.piSpawnVerified(f.engine.piGeneration)
  assert.deepEqual((await readPending(f.directory)).holds, { hermes: 'credential', pi: 'credential', dsh: 'credential' })
})

test('apply engine still swaps after a thrown Hermes restart failure', async t => {
  const f = await fixture(t, { restartHermesBackend: async () => { throw new Error('gateway failed') } })
  assert.equal((await f.engine.requestApply()).perRuntime.hermes, 'failed')
  assert.equal(f.snapshot.current, f.fresh)
  assert.equal((await readPending(f.directory)).holds.hermes, 'credential')
})

test('apply engine refuses overlapping apply requests rather than queueing', async t => {
  let release
  const f = await fixture(t, { isIdle: () => new Promise(resolve => { release = resolve }) })
  const first = f.engine.requestApply()
  assert.equal((await f.engine.requestApply()).ok, false)
  release(true)
  assert.equal((await first).ok, true)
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
        river: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'KEY' } },
      models: { basic: { provider: 'river', model: 'basic', capabilities: {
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
    for (const harness of ['pi', 'hermes', 'dsh']) await setPending(directory, harness, 'credential')
    const before = await readPending(directory)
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
      assert.deepEqual(await readPending(directory), before)
    } else {
      assert.equal(snapshot.current.piEnvironment.LOCAL_INFERENCE, 'rotated-inference-key')
      assert.match(await readFile(join(pi, '.env'), 'utf8'), /rotated-inference-key/)
      assert.match(await readFile(join(hermes, '.env'), 'utf8'), /rotated-inference-key/)
      assert.deepEqual((await readPending(directory)).holds, { pi: 'credential', hermes: 'none', dsh: 'credential' })
    }
  })
}

test('apply engine preflight failure leaves the prior pending state and snapshot intact', async t => {
  const f = await fixture(t, { prepare: async () => { throw new Error('invalid registry') } })
  const before = await readPending(f.directory)
  const current = f.snapshot.current
  assert.deepEqual(await f.engine.requestApply(), { ok: false, error: 'invalid registry' })
  assert.equal(f.snapshot.current, current)
  assert.deepEqual(await readPending(f.directory), before)
  assert.deepEqual(f.calls, [])
})

test('apply engine marks an unexpected post-publication failure as committed', async t => {
  const f = await fixture(t)
  f.snapshot.swap = () => { throw new Error('snapshot unavailable') }
  assert.deepEqual(await f.engine.requestApply(), { ok: false, error: 'snapshot unavailable', committed: true })
  await f.engine.piSpawnVerified(f.engine.piGeneration)
  assert.equal((await readPending(f.directory)).holds.pi, 'credential')
})

test('apply engine promotes only runtimes whose captured hold was verified clear', async t => {
  const f = await fixture(t)
  await f.engine.piSpawnVerified(0)
  assert.deepEqual(f.activated, [])
  await f.engine.requestApply()
  assert.deepEqual(f.activated, ['hermes'])
  const previousGeneration = f.engine.piGeneration
  await setPending(f.directory, 'pi', 'model')
  await f.engine.piSpawnVerified(previousGeneration)
  assert.deepEqual(f.activated, ['hermes'], 'a newer hold prevents activation')
  f.deps.restartHermesBackend = async () => ({ ok: true })
  await f.engine.requestApply()
  await f.engine.piSpawnVerified(previousGeneration)
  assert.deepEqual(f.activated, ['hermes', 'hermes'], 'a stale child cannot activate the newer publication')
  await f.engine.piSpawnVerified(f.engine.piGeneration)
  assert.deepEqual(f.activated, ['hermes', 'hermes', 'pi'])
})

for (const outcome of ['failed', 'thrown', 'applied-hold-remains']) test(`apply engine does not promote Hermes on ${outcome}`, async t => {
  const f = await fixture(t)
  f.deps.restartHermesBackend = async () => {
    if (outcome === 'thrown') throw new Error('restart failed')
    if (outcome === 'applied-hold-remains') await setPending(f.directory, 'hermes', 'model')
    return { ok: outcome !== 'failed' }
  }
  await f.engine.requestApply()
  assert.deepEqual(f.activated, [])
  await f.engine.piSpawnVerified(f.engine.piGeneration)
  assert.deepEqual(f.activated, ['pi'], 'independent Pi verification never promotes Hermes or dsh')
})

test('apply engine reports a committed failure when staging dsh evidence fails after publication', async t => {
  const f = await fixture(t)
  f.deps.publish = async () => { await writeFile(join(f.directory, '.pshermes-pending.json'), '{') }
  assert.deepEqual(await f.engine.requestApply(), {
    ok: false, committed: true, error: 'Model configuration: pending: could not stage dsh activation',
  })
  assert.deepEqual(f.calls, ['prepare'], 'no restart or snapshot activation after a failed stage')
  assert.equal(f.engine.piGeneration, 0)
  await assert.rejects(readPending(f.directory), /invalid JSON/)
})

test('apply engine keeps a staged raw publication on the fallback semantics until it is adopted', async t => {
  const seams = []
  const f = await fixture(t, { liveDshApply: async () => { seams.push('live-dsh'); return 'applied' } })
  // The first apply falls back to a raw publication and stages the restart evidence.
  f.deps.liveDshApply = async () => 'fallback'
  assert.equal((await f.engine.requestApply()).perRuntime.dsh, 'pending-host-restart')
  const staged = (await readPending(f.directory)).dshActivation
  assert.ok(staged, 'a fallback publication stages the next-restart marker')
  // A second apply must not take the live path: it would clear the marker its owner is waiting on.
  f.deps.liveDshApply = async () => { seams.push('live-dsh'); return 'applied' }
  assert.equal((await f.engine.requestApply()).perRuntime.dsh, 'pending-host-restart')
  assert.deepEqual(seams, [], 'an unadopted raw publication keeps dsh on the fallback path')
  assert.deepEqual((await readPending(f.directory)).dshActivation, staged, 'the marker survives the second apply')
})

test('apply engine does not attempt a live apply when non-volatile dsh rows drifted', async t => {
  const seams = []
  const published = []
  const f = await fixture(t, {
    liveDshApply: async () => { seams.push('live-dsh'); return 'applied' },
    publish: async plan => { published.push(...plan.writes.map(write => write.file)) },
  })
  const rows = ['- id: llm-pi-ai', '  config: { providers: {} }',
    '- id: agent-default-model', '  config: { provider: river, model: basic }']
  f.fresh.writes[0] = { file: f.fresh.targets.dsh, before: rows.join('\n'),
    content: [...rows, '- id: pshermes-managed-default', '  name: bridge'].join('\n') }
  assert.equal((await f.engine.requestApply()).perRuntime.dsh, 'pending-host-restart')
  assert.deepEqual(seams, [], 'a row-level dsh edit has no live path')
  assert.deepEqual(published, f.fresh.writes.map(write => write.file), 'the row change publishes the whole plan raw')
  assert.equal((await readPending(f.directory)).holds.dsh, 'credential')
})

test('apply engine falls back when the dsh evidence cannot be compared', async t => {
  const seams = []
  const f = await fixture(t, { liveDshApply: async () => { seams.push('live-dsh'); return 'applied' } })
  // Unparsable before bytes are a defect state: no volatile live path, so the plan publishes raw.
  f.fresh.writes[0] = { ...f.fresh.writes[0], before: '[' }
  assert.equal((await f.engine.requestApply()).perRuntime.dsh, 'pending-host-restart')
  assert.deepEqual(seams, [])
  assert.deepEqual(f.calls, ['prepare', 'publish', 'restart', 'swap'])
})

test('apply engine publishes under a lease that a concurrent apply sees, and refuses while applying', async t => {
  const f = await fixture(t)
  // Claimed synchronously: `busy` is already true before the operation's first await resolves.
  let observed
  const holder = f.engine.withPublication(async () => { observed = f.engine.busy })
  assert.equal(observed, true, 'the lease is visible before the first await')
  assert.deepEqual(await f.engine.requestApply(), { ok: false, error: 'Managed runtimes must be idle before applying configuration' },
    'a publication in flight refuses an apply with the same copy')
  await holder
  assert.equal(f.engine.busy, false, 'the lease is released')
  // An apply already running refuses the publication instead of interleaving with it.
  const applying = f.engine.requestApply()
  await assert.rejects(f.engine.withPublication(async () => {}), { message: 'Configuration apply is already running' })
  await applying
})

test('setup publication holds the apply signal, so recovery work waits for it instead of booting mid-publish', async t => {
  const f = await fixture(t)
  // The discard-recovery shape: `withWork({wait: true})` boots a stopped Hermes backend in its
  // callback. Entered during the publication window, it must wait for the publication to finish.
  const entered = Promise.withResolvers()
  let finished = false
  let recoveryStartedWhilePublishing
  const publication = f.engine.withPublication(async () => {
    entered.resolve()
    await new Promise(resolve => setTimeout(resolve, 20))
    finished = true
  })
  await entered.promise
  const recovery = f.engine.withWork(async () => { recoveryStartedWhilePublishing = !finished; return true }, { wait: true })
  await publication
  assert.equal(await recovery, true, 'the recovery callback ran')
  assert.equal(recoveryStartedWhilePublishing, false, 'only after the publication completed')
  // Admission paths pass wait:false and must never dispatch mid-publication.
  const again = f.engine.withPublication(async () => {
    await assert.rejects(f.engine.withWork(async () => {}, { wait: false }),
      { message: 'Configuration apply is running; wait for the apply to finish', notDispatched: true })
  })
  await again
})

test('a second setup publication refuses the running copy while the first holds the signal', async t => {
  const f = await fixture(t)
  const entered = Promise.withResolvers()
  const first = f.engine.withPublication(async () => { entered.resolve(); await new Promise(resolve => setTimeout(resolve, 20)) })
  await entered.promise
  // Refused, not queued: the same posture requestApply takes on a double apply.
  await assert.rejects(f.engine.withPublication(async () => {}), { message: 'Configuration apply is already running', notDispatched: true })
  assert.deepEqual(await f.engine.requestApply(), { ok: false, error: 'Managed runtimes must be idle before applying configuration' },
    'the apply names the holder: a publication, so the busy copy, not the apply-running copy')
  await first
  assert.equal(f.engine.busy, false, 'both the claim and the lease are released')
})

// A real directory, so the ownership manifest seen by `prepare` is the one on disk. The published
// shape is what the Apply route is for: a stale mount that recovers a configuration it already
// activated. The unpublished shape is Setup's, which owns the live-location identity Apply lacks.
async function landscape(t) {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-first-publish-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pi = join(directory, 'pi'), hermes = join(directory, 'hermes'), dsh = join(directory, 'dsh.yml')
  await mkdir(pi); await mkdir(hermes)
  const registry = { version: 1,
    providers: {
      pshermes: { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
      river: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'KEY' } },
    models: { basic: { provider: 'river', model: 'basic', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
    defaults: { pi: 'basic', hermes: 'basic', dsh: 'basic' },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } } }
  await writeFile(join(directory, 'models.yml'), stringify(registry))
  await writeFile(join(directory, '.env'), 'KEY=fixture\nLOCAL_INFERENCE=local-inference-key\n', { mode: 0o600 })
  await writeFile(dsh, ['- id: llm-pi-ai', '  config: { providers: {} }', '- id: pshermes-hermes-adapter', '  config:',
    `    localProviderDirectory: ${JSON.stringify(directory)}`, ''].join('\n'))
  return directory
}

function landscapeEngine(directory, calls) {
  const snapshot = { current: {}, swap(plan) { this.current = plan }, activate() {} }
  return createApplyEngine({ directory, snapshot, deps: {
    isIdle: async () => true,
    publish: async plan => { calls.push('publish'); await publishModelConfiguration(plan) },
    restartHermesBackend: async () => ({ ok: true }),
  } })
}

test('apply refuses a configuration that was never published and publishes nothing', async t => {
  const directory = await landscape(t)
  const plan = await prepareModelConfiguration(directory)
  const ownership = plan.writes.find(write => write.file.endsWith('.pshermes-model-ownership.json'))
  assert.ok(ownership, 'the ownership manifest is always part of the plan')
  assert.equal(ownership.before, undefined, 'nothing published yet, so the manifest has no before bytes')
  const calls = []
  const result = await landscapeEngine(directory, calls).requestApply()
  assert.deepEqual(result, { ok: false, error: firstPublishError })
  assert.deepEqual(calls, [], 'the publish dep must never be reached for a first publication')
})

test('apply keeps serving a configuration that was already published', async t => {
  const directory = await landscape(t)
  const calls = []
  const engine = landscapeEngine(directory, calls)
  // Setup publishes the first time; that path keeps working, so drive it directly.
  await publishModelConfiguration(await prepareModelConfiguration(directory))
  assert.deepEqual(await engine.requestApply(), { ok: true, perRuntime: {
    hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart',
  } })
  assert.deepEqual(calls, ['publish'])
})
