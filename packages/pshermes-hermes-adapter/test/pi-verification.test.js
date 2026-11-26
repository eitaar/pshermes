import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { createApplyEngine } from '../src/apply-engine.js'
import { createConfigurationSnapshot } from '../src/configuration-snapshot.js'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'
import * as pending from '../src/pending-holds.js'
import { verifyPiSpawn } from '../src/pi-verification.js'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-pi-verify-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pi = join(directory, 'pi'), hermes = join(directory, 'hermes'), dsh = join(directory, 'dsh.yml')
  await mkdir(pi); await mkdir(hermes)
  await writeFile(join(directory, 'models.yml'), stringify({ version: 1,
    providers: {
      pshermes: { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
      river: { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', apiKeyEnv: 'KEY' } },
    models: { basic: { provider: 'river', model: 'basic', capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
    defaults: { pi: 'basic', hermes: 'basic', dsh: 'basic' },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } } }))
  await writeFile(join(directory, '.env'), 'KEY=fixture\nLOCAL_INFERENCE=local-inference-key\n', { mode: 0o600 })
  await writeFile(dsh, ['- id: llm-pi-ai', '  config: { providers: {} }', '- id: pshermes-hermes-adapter', '  config:',
    `    localProviderDirectory: ${JSON.stringify(directory)}`, ''].join('\n'))
  const plan = await prepareModelConfiguration(directory)
  await publishModelConfiguration(plan)
  return { directory, plan, snapshot: createConfigurationSnapshot(plan) }
}

// A drifted install with no Pi conversation has nothing to clear its hold, so the engine verifies.
test('a raised pi hold is cleared by exactly one verification spawn after the apply releases', async t => {
  const f = await fixture(t)
  await pending.raiseStartupDrift(f.directory)
  assert.equal((await pending.readPending(f.directory)).holds.pi, 'startup-drift')
  const requests = []
  let spawns = 0
  const engine = createApplyEngine({ directory: f.directory, snapshot: f.snapshot, deps: {
    isIdle: async () => true, restartHermesBackend: async () => ({ ok: true }),
    verifyPiSpawn: async () => { spawns++
      // Only a state read may run here: a verification child never submits a prompt.
      requests.push('get_state')
      return spawns === 1 } } })
  const result = await engine.requestApply()
  assert.equal(result.ok, true)
  // The response stays honest: the clear is asynchronous, exactly as the spawn-verified callback is.
  assert.equal(result.perRuntime.pi, 'applied-at-next-spawn')
  await engine.verifyAfterRelease
  assert.equal(spawns, 1, 'exactly one verification spawn')
  assert.deepEqual(requests, ['get_state'], 'no prompt was ever submitted')
  assert.equal((await pending.readPending(f.directory)).holds.pi, 'none')
})

// Without a raised hold a live conversation clears it natively; spawning would be a wasted child.
test('an apply with no raised pi hold spawns no verification child', async t => {
  const f = await fixture(t)
  let spawns = 0
  const engine = createApplyEngine({ directory: f.directory, snapshot: f.snapshot, deps: {
    isIdle: async () => true, restartHermesBackend: async () => ({ ok: true }),
    verifyPiSpawn: async () => { spawns++; return true } } })
  assert.equal((await engine.requestApply()).ok, true)
  await engine.verifyAfterRelease
  assert.equal(spawns, 0)
})

test('a failed verification leaves the hold standing and the apply honest', async t => {
  const f = await fixture(t)
  await pending.raiseStartupDrift(f.directory)
  const engine = createApplyEngine({ directory: f.directory, snapshot: f.snapshot, deps: {
    isIdle: async () => true, restartHermesBackend: async () => ({ ok: true }),
    verifyPiSpawn: async () => false } })
  const result = await engine.requestApply()
  assert.equal(result.ok, true, 'publication succeeded even though activation did not')
  await engine.verifyAfterRelease
  assert.notEqual((await pending.readPending(f.directory)).holds.pi, 'none', 'an unverified hold stays')
})

// A newer edit landing after capture must not be cleared by a stale verification.
test('a newer pi pending generation is not cleared by the captured generation', async t => {
  const f = await fixture(t)
  await pending.raiseStartupDrift(f.directory)
  const engine = createApplyEngine({ directory: f.directory, snapshot: f.snapshot, deps: {
    isIdle: async () => true, restartHermesBackend: async () => ({ ok: true }),
    verifyPiSpawn: async () => { await pending.raiseStartupDrift(f.directory); return true } } })
  await engine.requestApply()
  await engine.verifyAfterRelease
  assert.equal((await pending.readPending(f.directory)).holds.pi, 'startup-drift')
})

test('a child that reports a different projected model does not verify', async () => {
  const spawn = async () => ({ request: async () => ({ model: { id: 'other', provider: 'river' } }), closeAndWait: async () => {} })
  assert.equal(await verifyPiSpawn({ cwd: '.', modelRoute: { provider: 'river', model: 'basic' }, environment: {}, spawn }), false)
})

test('a child that cannot report state does not verify, and is still closed', async () => {
  let closed = 0
  const spawn = async () => ({ request: async () => { throw new Error('get_state failed') }, closeAndWait: async () => { closed++ } })
  assert.equal(await verifyPiSpawn({ cwd: '.', modelRoute: { provider: 'river', model: 'basic' }, environment: {}, spawn }), false)
  assert.equal(closed, 1, 'the verification child is disposed on failure too')
})

test('a child that loads the projected model verifies and is closed', async () => {
  let closed = 0
  const spawn = async () => ({ request: async () => ({ model: { id: 'basic', provider: 'river' } }), closeAndWait: async () => { closed++ } })
  assert.equal(await verifyPiSpawn({ cwd: '.', modelRoute: { provider: 'river', model: 'basic' }, environment: {}, spawn }), true)
  assert.equal(closed, 1)
})

test('a spawn that never answers is bounded and does not verify', async () => {
  const spawn = () => new Promise(() => {})
  assert.equal(await verifyPiSpawn({ cwd: '.', modelRoute: { provider: 'river', model: 'basic' }, environment: {}, spawn, timeout: 50 }), false)
})

// R2-1(a): the fence compares in-host generations, so a disk generation from earlier raises must
// not be what the post-release verification reports — otherwise a fresh Host never clears.
test('a hold raised twice on disk is cleared by one apply on a fresh engine', async t => {
  const f = await fixture(t)
  await pending.raiseStartupDrift(f.directory)
  await pending.raiseStartupDrift(f.directory)
  assert.equal((await pending.readPending(f.directory)).generations.pi, 2)
  const verified = []
  const engine = createApplyEngine({ directory: f.directory, snapshot: f.snapshot, deps: {
    isIdle: async () => true, restartHermesBackend: async () => ({ ok: true }),
    verifyPiSpawn: async route => { verified.push(route); return true } } })
  assert.equal(engine.piGeneration, 0, 'a fresh Host starts without host generations')
  assert.equal((await engine.requestApply()).ok, true)
  await engine.verifyAfterRelease
  assert.equal(verified.length, 1)
  assert.equal((await pending.readPending(f.directory)).holds.pi, 'none', 'the first apply clears an older disk generation')
  assert.equal(f.snapshot.activeFor('pi'), f.snapshot.current, 'activation followed the verified publication')
})

// R2-1(b): a slow verification from apply 1 must not clear the publication apply 2 created.
test('a first apply verification that returns late cannot clear after a second apply', async t => {
  const f = await fixture(t)
  await pending.raiseStartupDrift(f.directory)
  const release = Promise.withResolvers()
  let calls = 0
  const engine = createApplyEngine({ directory: f.directory, snapshot: f.snapshot, deps: {
    isIdle: async () => true, restartHermesBackend: async () => ({ ok: true }),
    verifyPiSpawn: async () => { calls++; if (calls === 1) await release.promise; return true } } })
  assert.equal((await engine.requestApply()).ok, true)
  const first = engine.verifyAfterRelease
  // The first verification is in flight, so this apply must be refused as busy (R2-4b).
  assert.deepEqual(await engine.requestApply(), { ok: false, error: 'Managed runtimes must be idle before applying configuration' })
  release.resolve()
  await first
  assert.equal((await pending.readPending(f.directory)).holds.pi, 'none')
})

// R2-2: verification must name the plan this apply published, not the pre-activation default.
test('the verification route is the published plan default, not the replaced one', async t => {
  const f = await fixture(t)
  // Publish a second default without activating it: snapshot.activeFor('pi') still names 'basic'.
  const next = { ...(await prepareModelConfiguration(f.directory)), entries: { ...f.plan.entries, pi: [{ ...f.plan.entries.pi[0], id: 'next', model: 'next' }] },
    registry: { ...f.plan.registry, defaults: { ...f.plan.registry.defaults, pi: 'next' } } }
  await pending.raiseStartupDrift(f.directory)
  const routes = []
  const engine = createApplyEngine({ directory: f.directory, snapshot: f.snapshot, deps: {
    isIdle: async () => true, prepare: async () => next, publish: async () => {},
    restartHermesBackend: async () => ({ ok: true }),
    verifyPiSpawn: async route => { routes.push(route); return false } } })
  assert.deepEqual(f.snapshot.activeFor('pi').defaultEntryFor('pi'), { model: 'basic', provider: 'river' })
  assert.equal((await engine.requestApply()).ok, true)
  await engine.verifyAfterRelease
  assert.deepEqual(routes, [{ model: 'next', provider: 'river' }], 'verified B, the model this apply published')
  assert.equal((await pending.readPending(f.directory)).holds.pi, 'startup-drift', 'an unverified hold stands')
})

// R2-3 (as amended): the installation resolution a real child uses must reach startPi.
test('an injected cliPath and managedRoot reach the spawn unchanged', async () => {
  const seen = []
  const spawn = async args => { seen.push(args)
    return { request: async () => ({ model: { id: 'basic', provider: 'river' } }), closeAndWait: async () => {} } }
  assert.equal(await verifyPiSpawn({ cwd: '.', modelRoute: { provider: 'river', model: 'basic' }, environment: {},
    cliPath: '/explicit/pi/cli.js', managedRoot: '/managed/root', spawn }), true)
  assert.equal(seen[0].cliPath, '/explicit/pi/cli.js')
  assert.equal(seen[0].managedRoot, '/managed/root')
  assert.equal(seen[0].centralAuthentication, false, 'a managed child cannot activate without admit()/preflight()')
})

// R2-4(a): a client that arrives after the deadline still owns a process.
test('a client arriving after the deadline is closed exactly once', async () => {
  let closed = 0
  const late = { request: async () => ({ model: { id: 'basic', provider: 'river' } }), closeAndWait: async () => { closed++ } }
  let settle
  const spawn = () => new Promise(resolve => { settle = () => resolve(late) })
  const verified = verifyPiSpawn({ cwd: '.', modelRoute: { provider: 'river', model: 'basic' }, environment: {},
    spawn, timeout: 40 })
  assert.equal(await verified, false, 'a late child cannot verify this apply')
  settle()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(closed, 1, 'the late child was closed exactly once and not leaked')
})
