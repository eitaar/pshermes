import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApplyEngine, firstPublishError } from '../src/apply-engine.js'
import { readPending, setPending } from '../src/pending-holds.js'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'
import { createConfigurationSnapshot } from '../src/configuration-snapshot.js'
import { installDashboardService } from '../src/dashboard-service.js'
import { foreignProfileRefusal } from '../src/readiness.js'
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
      providers: { river: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'KEY' } },
      models: { basic: { provider: 'river', model: 'basic', capabilities: {
        input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
      defaults: { pi: 'basic', hermes: 'basic', dsh: 'basic' },
      runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } },
    }
    await writeFile(join(directory, 'models.yml'), stringify(registry))
    await writeFile(join(directory, '.env'), 'KEY=old\n', { mode: 0o600 })
    await writeFile(dsh, '- id: llm-pi-ai\n  config: { providers: {} }\n- id: pshermes-hermes-adapter\n  config: {}\n')
    const snapshot = createConfigurationSnapshot(await prepareModelConfiguration(directory))
    const previous = snapshot.current
    // Rotating a credential recovers a published configuration, so publish one first.
    await publishModelConfiguration(await prepareModelConfiguration(directory))
    await writeFile(join(directory, '.env'), 'KEY=fresh\n', { mode: 0o600 })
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
        assert.equal(environment.KEY, 'fresh')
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
      assert.equal(snapshot.current.piEnvironment.KEY, 'fresh')
      assert.match(await readFile(join(pi, '.env'), 'utf8'), /fresh/)
      assert.match(await readFile(join(hermes, '.env'), 'utf8'), /fresh/)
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

test('apply engine live-applies dsh through the settings seam and clears its hold', async t => {
  const seams = []
  let sections, published
  const f = await fixture(t, {
    liveDshApply: async value => { sections = value; seams.push('live-dsh'); return 'applied' },
    // The live seam owns the dsh profile bytes; every other write still publishes raw.
    publish: async plan => { seams.push('publish'); published = plan.writes.map(write => write.file) },
  })
  const result = await f.engine.requestApply()
  assert.equal(result.ok, true)
  assert.equal(result.perRuntime.dsh, 'applied')
  assert.deepEqual(sections, { providers: {}, default: { provider: 'river', model: 'basic' } })
  assert.deepEqual(seams, ['live-dsh', 'publish'], 'the settings seam writes before the raw publication')
  assert.deepEqual(published, f.fresh.writes.filter(write => write.file !== f.fresh.targets.dsh)
    .map(write => write.file), 'only the dsh profile write is left to the seam')
  assert.ok(published.includes(f.fresh.targets.dshEnv), 'the dsh environment still publishes raw')
  assert.ok(published.includes(join(f.directory, '.pshermes-model-ownership.json')), 'the manifest still publishes raw')
  const pending = await readPending(f.directory)
  assert.equal(pending.holds.dsh, 'none', 'a live-applied dsh cleared its hold')
  assert.equal(pending.dshActivation, undefined, 'a live apply stages no next-restart evidence')
  assert.deepEqual(f.activated, ['hermes', 'dsh'])
})

test('apply engine falls back to raw publication when the settings service is missing', async t => {
  const seams = []
  const f = await fixture(t, { liveDshApply: async () => { seams.push('live-dsh'); return 'fallback' } })
  const result = await f.engine.requestApply()
  assert.equal(result.perRuntime.dsh, 'pending-host-restart')
  assert.deepEqual(seams, ['live-dsh'])
  assert.deepEqual(f.calls, ['prepare', 'publish', 'restart', 'swap'], 'the whole plan publishes raw')
  const pending = await readPending(f.directory)
  assert.equal(pending.holds.dsh, 'credential', 'a fallback keeps the hold for the next restart')
  assert.equal(pending.dshActivation.generation, pending.generations.dsh)
})

test('apply engine a live-applied dsh reaches its activation fence only beside its hold clear', async t => {
  // A stream admitted mid-apply must never reach the slice being replaced (the admission lease
  // refuses it), and the hold must never be gone while the old slice still answers.
  const stalled = Promise.withResolvers()
  const f = await fixture(t, { liveDshApply: async () => 'applied',
    restartHermesBackend: async () => { await stalled.promise; return { ok: true } } })
  const applying = f.engine.requestApply()
  assert.equal(f.engine.admissionHold !== undefined, true, 'the lease refuses admissions for the whole apply')
  await new Promise(resolve => setImmediate(resolve))
  const during = await readPending(f.directory)
  assert.equal(during.holds.dsh, 'credential', 'the hold stands while Hermes is still restarting')
  assert.deepEqual(f.activated, [], 'the live-applied dsh slice is not yet activated')
  stalled.resolve()
  assert.equal((await applying).perRuntime.dsh, 'applied')
  assert.equal((await readPending(f.directory)).holds.dsh, 'none')
  assert.deepEqual(f.activated, ['hermes', 'dsh'], 'cleared hold and activated slice land together')
})

test('apply engine surfaces a settings revision conflict as a refusal, not a crash', async t => {
  const f = await fixture(t, { liveDshApply: async () => {
    // The SDK's own identity: SettingsConflictError carries this code and no message the engine reads.
    throw Object.assign(new Error('settings namespace "llm-pi-ai" changed since it was read'), { code: 'SETTINGS_CONFLICT' })
  } })
  const before = await readPending(f.directory)
  const current = f.snapshot.current
  // Nothing was written, so the engine marks this a refusal rather than a failure: the dashboard
  // answers 409 with the seam's own words instead of a generic 400.
  assert.deepEqual(await f.engine.requestApply(), { ok: false, error: 'settings namespace "llm-pi-ai" changed since it was read', refused: true })
  assert.deepEqual(await readPending(f.directory), before)
  assert.equal(f.snapshot.current, current)
  assert.deepEqual(f.calls, ['prepare'], 'a refused conflict publishes nothing')
})

test('apply engine discloses a first replace that landed before a conflict refused the second', async t => {
  const f = await fixture(t, { liveDshApply: async () => {
    const error = Object.assign(new Error('settings namespace "agent-default-model" changed since it was read'),
      { code: 'SETTINGS_CONFLICT', landed: true })
    throw error
  } })
  const result = await f.engine.requestApply()
  assert.equal(result.ok, false)
  assert.equal(result.committed, true, 'dsh already serialized the first namespace into its own profile')
  // A landed write is a partial save, never a refusal: the dashboard must keep its 500 + warning.
  assert.equal(result.refused, undefined)
  assert.deepEqual(f.calls, ['prepare'], 'still nothing published raw')
  assert.equal((await readPending(f.directory)).holds.dsh, 'credential', 'the consumed hold stands')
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

test('apply engine reports a live dsh apply without staging next-restart evidence when a later hold wins', async t => {
  let f
  f = await fixture(t, { liveDshApply: async () => 'applied',
    // An edit after the capture advances the dsh generation, so the apply's own clear cannot land.
    publish: async () => { await setPending(f.directory, 'dsh', 'model') } })
  assert.equal((await f.engine.requestApply()).perRuntime.dsh, 'applied')
  const pending = await readPending(f.directory)
  assert.equal(pending.holds.dsh, 'model')
  assert.equal(pending.dshActivation, undefined, 'a live apply stages no evidence for the next restart')
  assert.deepEqual(f.activated, ['hermes'], 'an unverified dsh hold never activates')
})

test('apply engine reports a failed live dsh apply without lowering its hold or staging a restart', async t => {
  const f = await fixture(t, { liveDshApply: async () => { throw new Error('settings unavailable') } })
  const result = await f.engine.requestApply()
  assert.equal(result.ok, true)
  assert.equal(result.perRuntime.dsh, 'failed')
  assert.deepEqual(f.calls, ['prepare', 'publish', 'restart', 'swap'], 'the rest of the plan still applies')
  const pending = await readPending(f.directory)
  assert.equal(pending.holds.dsh, 'credential', 'a failed live apply keeps the hold')
  assert.equal(pending.dshActivation, undefined, 'a failed live apply promises no next-restart adoption')
  assert.deepEqual(f.activated, ['hermes'], 'an unverified dsh hold never activates')
})

// The seam writes the profile and then throws, so the plan's own dsh write is stale by the real
// publisher's before-check: re-publishing it would refuse the whole apply instead of reporting the
// failure that actually happened.
test('apply engine keeps a partially live-applied dsh out of the raw publication', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-apply-failed-seam-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const dsh = join(directory, 'dsh.yml')
  await writeFile(dsh, '- id: llm-pi-ai\n  config: { providers: {} }\n')
  const before = await readFile(dsh, 'utf8')
  for (const harness of ['pi', 'hermes', 'dsh']) await setPending(directory, harness, 'credential')
  const fresh = { environments: { hermes: {}, pi: {} }, inputs: [],
    targets: { dsh, dshEnv: join(directory, 'generated', 'dsh.env') }, entries: { dsh: [] },
    writes: [{ file: dsh, content: before, before },
      { file: join(directory, 'pi', '.env'), content: 'KEY=fresh\n' },
      { file: join(directory, 'hermes', '.env'), content: 'KEY=fresh\n' }] }
  const snapshot = { current: {}, swap(plan) { this.current = plan }, activate() {} }
  const engine = createApplyEngine({ directory, snapshot, deps: {
    isIdle: async () => true,
    prepare: async () => fresh,
    liveDshApply: async () => {
      // A partial seam write: dsh serialized its namespace, then the service failed.
      await writeFile(dsh, '- id: llm-pi-ai\n  config: { providers: { river: {} } }\n')
      throw new Error('settings service failed mid-replace')
    },
    restartHermesBackend: async () => ({ ok: true }),
  } })
  const result = await engine.requestApply()
  assert.equal(result.ok, true, 'the failure is reported, not turned into a refused apply')
  assert.equal(result.perRuntime.dsh, 'failed')
  assert.equal(await readFile(dsh, 'utf8'), '- id: llm-pi-ai\n  config: { providers: { river: {} } }\n',
    'the seam\'s own bytes are not overwritten by the raw publication')
  assert.equal(await readFile(join(directory, 'pi', '.env'), 'utf8'), 'KEY=fresh\n', 'Pi still published raw')
  assert.equal(await readFile(join(directory, 'hermes', '.env'), 'utf8'), 'KEY=fresh\n', 'Hermes still published raw')
  const pending = await readPending(directory)
  assert.equal(pending.holds.dsh, 'credential', 'the failed live apply keeps its hold')
  assert.equal(pending.dshActivation, undefined, 'no restart marker is staged for it')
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
    providers: { river: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'KEY' } },
    models: { basic: { provider: 'river', model: 'basic', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
    defaults: { pi: 'basic', hermes: 'basic', dsh: 'basic' },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } } }
  await writeFile(join(directory, 'models.yml'), stringify(registry))
  await writeFile(join(directory, '.env'), 'KEY=fixture\n', { mode: 0o600 })
  await writeFile(dsh, '- id: llm-pi-ai\n  config: { providers: {} }\n- id: pshermes-hermes-adapter\n  config: {}\n')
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

test('apply engine activates the live-applied dsh slice on a real snapshot', async t => {
  const directory = await landscape(t)
  // Setup publishes the first time; the apply below recovers that published configuration.
  await publishModelConfiguration(await prepareModelConfiguration(directory))
  await setPending(directory, 'dsh', 'credential')
  const snapshot = createConfigurationSnapshot(await prepareModelConfiguration(directory))
  const engine = createApplyEngine({ directory, snapshot, deps: {
    isIdle: async () => true,
    liveDshApply: async () => 'applied',
    restartHermesBackend: async () => ({ ok: true }),
  } })
  assert.deepEqual(await engine.requestApply(), { ok: true, perRuntime: {
    hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'applied',
  } })
  assert.equal((await readPending(directory)).holds.dsh, 'none')
  assert.equal(snapshot.activeFor('dsh'), snapshot.current, 'the live slice is the served one')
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

// I4/I6: the engine's refusal/partial distinction only matters if it survives the real route and the
// client's copy. Mount the actual dashboard route over this fixture instead of asserting flags.
async function mountedApply(t, overrides) {
  const f = await fixture(t, overrides)
  const registered = new Map()
  installDashboardService({ effect: fn => fn(), connection: { fetch: { register(route) { registered.set(route.path, route) } } } },
    { directory: f.directory, applyEngine: f.engine }, { createAuth: async () => assert.fail('no auth route requested') })
  const response = await registered.get('/api/pshermes/dashboard/apply').fetch(new Request('http://localhost/api/pshermes/dashboard/apply', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))
  return { f, status: response.status, body: await response.json() }
}

test('dashboard apply route answers a pre-write settings conflict as a 409 refusal in the seam words', async t => {
  const conflict = 'settings namespace "llm-pi-ai" changed since it was read'
  const { f, status, body } = await mountedApply(t, { liveDshApply: async () => {
    throw Object.assign(new Error(conflict), { code: 'SETTINGS_CONFLICT' })
  } })
  assert.equal(status, 409)
  assert.deepEqual(body, { error: conflict, refused: true })
  assert.equal((await readPending(f.directory)).holds.dsh, 'credential', 'the refused apply kept its hold')
  assert.equal(f.snapshot.current.hermesEnvironment.KEY, 'old', 'and published nothing')
})

test('dashboard apply route still answers a landed-then-failed settings conflict as a 500 partial save', async t => {
  const { status, body } = await mountedApply(t, { liveDshApply: async () => {
    throw Object.assign(new Error('settings namespace "agent-default-model" changed since it was read'),
      { code: 'SETTINGS_CONFLICT', landed: true })
  } })
  assert.equal(status, 500, 'a landed write is a failure, never a refusal')
  assert.deepEqual(body, { error: 'Configuration operation failed. Check the configuration and try again.', committed: true })
  assert.equal(body.refused, undefined)
})

// I4's missing regression: the real path-check seam, the real engine and the real /apply handler.
// A plan aimed at another profile must reach the owner as a 409 refusal in its own fixed copy.
test('dashboard apply route answers a foreign-profile plan as a 409 refusal before any write', async t => {
  const { liveDshSettingsApply } = await import('../src/index.js')
  const replaced = []
  // Only `profileContext` is the running profile's identity; the settings row is never reached,
  // because the plan's own dsh target is another file.
  const ctx = { get: name => name === 'profileContext' ? { patchPath: join('/elsewhere', 'profiles', 'web', 'cordis.patch.yml') }
    : name === 'settings' ? { describe: async () => [], replace: async (...args) => { replaced.push(args) } } : undefined }
  // The seam compares the plan's dsh target to the running profile, so the plan has to name one.
  const f = await fixture(t, {
    liveDshApply: (sections, plan) => liveDshSettingsApply(ctx, sections, { plan, admitChatgpt: true }),
    prepare: async () => ({ ...f.fresh, registry: { runtimes: { dsh: { configFile: join('/this', 'profile', 'cordis.patch.yml') } } } }),
  })
  const registered = new Map()
  installDashboardService({ effect: fn => fn(), connection: { fetch: { register(route) { registered.set(route.path, route) } } } },
    { directory: f.directory, applyEngine: f.engine }, { createAuth: async () => assert.fail('no auth route requested') })
  const response = await registered.get('/api/pshermes/dashboard/apply').fetch(new Request('http://localhost/api/pshermes/dashboard/apply', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))
  const status = response.status
  const body = await response.json()
  assert.equal(status, 409, `a refusal before any write is not a failure (${JSON.stringify(body)})`)
  assert.deepEqual(body, { error: foreignProfileRefusal, refused: true }, 'the seam own copy, not a generic or busy one')
  assert.deepEqual(replaced, [], 'no settings row was replaced')
  assert.deepEqual(f.calls, [], 'nothing was published raw either')
  assert.equal((await readPending(f.directory)).holds.dsh, 'credential', 'the refused apply kept its hold')
  assert.equal(f.snapshot.current.hermesEnvironment.KEY, 'old', 'and the active slice is unchanged')
})
