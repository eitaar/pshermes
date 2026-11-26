import { fixture, routes } from '../fixtures/dashboard-auth.mjs'
import { queuedMappings } from '../fixtures/queued-mappings.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { admissionHoldMessage, readPending } from '../src/pending-holds.js'
import { probeCodexContract } from '../fixtures/codex-native-contract.mjs'
import { installDshHoldGate, installDshManagedKeys } from '../src/dsh-auth.js'
import { createApplyEngine } from '../src/apply-engine.js'


async function drain(stream) { for await (const _ of stream) { /* Exercise native iteration and finalization. */ } }


// C1, the reverse direction: a stream that already passed admission is work the apply lease
// excludes, so an apply starting afterwards refuses instead of publishing under it.
// The engine is real, so its side effects are too: a controlled apply still stages its pending
// evidence, which belongs to a directory this test owns and removes.
const engagementEngine = async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-engagement-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return createApplyEngine({ directory, snapshot: { current: {}, swap() {}, activate() {} },
    deps: { isIdle: async () => true, prepare: async () => ({ writes: [] }), publish: async () => {},
      restartHermesBackend: async () => ({ ok: true }) } })
}

test('an API-key-only dsh stream also holds the apply lease', async t => {
  const engine = await engagementEngine(t)
  let stream, dispose
  const ctx = { get: () => undefined, on: (_event, callback) => { stream = callback; return () => {} },
    effect: setup => { dispose = setup() } }
  installDshHoldGate(ctx, async () => null, () => engine)
  t.after(() => dispose())
  const admitted = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const turn = drain(stream({ provider: 'river', model: 'basic' }, async function* () {
    admitted.resolve()
    await resume.promise
    yield { type: 'text', text: 'held' }
  }))
  await admitted.promise
  assert.equal(engine.busy, true, 'an API-key stream is work an apply must not publish across')
  assert.equal((await engine.requestApply()).ok, false)
  resume.resolve()
  await turn
  assert.equal(engine.busy, false)
  assert.equal(engine.admissionHold, undefined)
})

// C1 at the mount boundary: index.js exposes both listeners before the engine is constructed, so a
// stream can begin while the getter still has nothing to hand out. Such a stream outlives the mount
// and would never register against the engine that arrives, so it must not be admitted at all.
test('an API-key dsh stream refuses admission while the supplied engine getter is not ready, then admits', async t => {
  let engine, stream, dispose
  const ctx = { get: () => undefined, on: (_event, callback) => { stream = callback; return () => {} },
    effect: setup => { dispose = setup() } }
  installDshHoldGate(ctx, async () => null, () => engine)
  t.after(() => dispose())
  let dispatched = false
  await assert.rejects(drain(stream({ provider: 'river', model: 'basic' }, async function* () {
    dispatched = true
    yield { type: 'text', text: 'unleased' }
  })), { code: 'auth/admission-required' })
  assert.equal(dispatched, false, 'an unleased stream never reaches the native chain')
  // Readiness arrives by construction; the same listener then admits under the real lease.
  engine = await engagementEngine(t)
  const admitted = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const turn = drain(stream({ provider: 'river', model: 'basic' }, async function* () {
    admitted.resolve()
    await resume.promise
    yield { type: 'text', text: 'held' }
  }))
  await admitted.promise
  assert.equal(engine.busy, true, 'the retry holds the lease for the stream it admitted')
  resume.resolve()
  await turn
  assert.equal(engine.busy, false)
  // A legacy mount supplies no getter at all: it has no engine to be unready, so it keeps admitting.
  let legacyStream, legacyDispose
  installDshHoldGate({ get: () => undefined, on: (_event, callback) => { legacyStream = callback; return () => {} },
    effect: setup => { legacyDispose = setup() } }, async () => null)
  t.after(() => legacyDispose())
  for await (const _ of legacyStream({ provider: 'river', model: 'basic' },
    async function* () { yield { type: 'text', text: 'legacy' } })) { dispatched = true }
  assert.equal(dispatched, true, 'an engine-less mount is still admitted')
})

const terminalBytes = new TextEncoder().encode('data: {"type":"response.completed","response":{"status":"completed","text":"雪☃"}}\n\n')

for (const outcome of ['completed', 'completed-cr', 'completed-no-media', 'completed-mixed-media', 'truncated', 'failed']) test(`managed dsh ${outcome} uses request-scoped access through the native tool loop`, {
  skip: !process.env.PSHERMES_DSH_ENTRY, timeout: 120000,
}, async () => {
  const result = await probeCodexContract({ harness: 'dsh', mode: 'siwc-managed-' + outcome })
  assert.equal(result.nativeRefreshCalls, 0)
  const completed = ['completed', 'completed-cr', 'completed-no-media', 'completed-mixed-media'].includes(outcome)
  assert.equal(result.completed, completed)
  assert.equal(result.toolCalls, completed ? 1 : 0)
  assert.equal(result.requests.length, completed ? 3 : 2)
  assert.equal(result.admissions, result.requests.length)
  assert(!JSON.stringify(result).includes('fixture-siwc-access-only'), 'provider errors must not expose access credentials')
  for (const request of result.requests) {
    assert.equal(request.bearerMatches, true)
    assert.equal(request.url, 'https://api.openai.com/v1/responses')
    assert.equal(request.body.model, 'gpt-6.1-sol')
    assert.equal(request.body.reasoning.effort, 'high')
    assert.equal(request.body.store, false)
    assert.equal(request.body.stream, true)
    for (const field of ['previous_response_id', 'max_output_tokens', 'temperature', 'metadata', 'prompt_cache_retention']) assert(!Object.hasOwn(request.body, field))
  }
  if (completed) {
    assert.equal(result.finalResponse, 'offline complete')
    assert.deepEqual(result.requests[2].body.input.slice(0, result.requests[1].body.input.length), result.requests[1].body.input)
    assert.deepEqual(result.requests[2].body.input.slice(-2).map(item => item.type), ['function_call', 'function_call_output'])
  }
})

// P0: the launcher used to merge plan.environments.dsh into the dsh child. A directly started dsh
// keeps its own environment, so a key present only in the central .env must be answered here.
// The fixture reproduces that gap: the native chain returns nothing for the managed reference.
test('a managed API-key reference resolves from the active projection, not the native chain', async () => {
  const nativeResolutions = []
  let dispose
  const credentials = { resolve: async reference => { nativeResolutions.push(reference); return undefined } }
  const services = { credentials }
  installDshManagedKeys({ get: key => services[key],
    effect: setup => { dispose = setup() },
  }, { environments: () => ({ RIVER_API_KEY: 'canonical-test-secret' }) })
  try {
    // The native chain returns nothing here, so only the override can supply this value.
    assert.deepEqual(await credentials.resolve('RIVER_API_KEY'),
      { value: 'canonical-test-secret', source: 'pshermes-central' })
    // A reference the projection does not name keeps native resolution untouched.
    assert.equal(await credentials.resolve('SOMEONE_ELSES_KEY'), undefined)
    assert.deepEqual(nativeResolutions, ['SOMEONE_ELSES_KEY'])
  } finally { dispose() }
})

test('the managed-key override is read per resolution, so an apply takes effect without a restart', async () => {
  let projected = { RIVER_API_KEY: 'first-generation' }
  let dispose
  const credentials = { resolve: async () => undefined }
  installDshManagedKeys({ get: () => credentials, effect: setup => { dispose = setup() } },
    { environments: () => projected })
  try {
    assert.equal((await credentials.resolve('RIVER_API_KEY')).value, 'first-generation')
    projected = { RIVER_API_KEY: 'second-generation' }
    assert.equal((await credentials.resolve('RIVER_API_KEY')).value, 'second-generation')
  } finally { dispose() }
})

test('the managed-key override restores the native resolver on dispose', async () => {
  const nativeResolve = async () => 'native'
  let dispose
  const credentials = { resolve: nativeResolve }
  installDshManagedKeys({ get: () => credentials, effect: setup => { dispose = setup() } },
    { environments: () => ({ RIVER_API_KEY: 'canonical-test-secret' }) })
  assert.notEqual(credentials.resolve, nativeResolve)
  dispose()
  assert.equal(credentials.resolve, nativeResolve)
})

// The native provider stores values in `values` and reports them through `describe` as
// `{ configured: true, source: 'file' }`. This adapter reproduces that contract exactly.
function storedCredentials(initial = {}) {
  const values = new Map(Object.entries(initial))
  return { values,
    resolve: async reference => values.get(reference) === undefined
      ? undefined : { value: values.get(reference), source: 'file' },
    describe: async reference => values.get(reference) === undefined
      ? { configured: false, writable: true }
      : { configured: true, source: 'file', writable: true, masked: '…' } }
}

test('a value stored natively after mount wins over the projection instead of being ignored', async () => {
  let dispose
  const credentials = storedCredentials()
  const services = { credentials }
  installDshManagedKeys({ get: key => services[key], effect: setup => { dispose = setup() } },
    { environments: () => ({ RIVER_API_KEY: 'canonical-test-secret', OTHER_MANAGED_KEY: 'sibling-secret' }) })
  try {
    // Before the owner stores anything, only the projection can answer.
    assert.deepEqual(await credentials.resolve('RIVER_API_KEY'),
      { value: 'canonical-test-secret', source: 'pshermes-central' })
    // The owner sets the same reference from dsh's own UI after this mount.
    credentials.values.set('RIVER_API_KEY', 'native-set')
    assert.deepEqual(await credentials.resolve('RIVER_API_KEY'), { value: 'native-set', source: 'file' })
    // A sibling managed key nobody stored still comes from the projection: the delegation is
    // per-reference, not a wholesale switch to native once one value is stored.
    assert.deepEqual(await credentials.resolve('OTHER_MANAGED_KEY'),
      { value: 'sibling-secret', source: 'pshermes-central' })
  } finally { dispose() }
})

test('an unset racing the delegation falls back to the projection, not an ambient shell value', async () => {
  let dispose
  // The reviewer's race: describe still reports the stored record, but the unset lands before the
  // delegate runs, so the native resolver would answer from its environment/dotenv fallback.
  const credentials = {
    values: new Map([['RIVER_API_KEY', 'native-set']]),
    resolve: async () => ({ value: 'stale-shell-key', source: 'env' }),
    describe: async () => ({ configured: true, source: 'file', writable: true, masked: '…' }),
  }
  installDshManagedKeys({ get: () => credentials, effect: setup => { dispose = setup() } },
    { environments: () => ({ RIVER_API_KEY: 'canonical-test-secret' }) })
  try {
    assert.deepEqual(await credentials.resolve('RIVER_API_KEY'),
      { value: 'canonical-test-secret', source: 'pshermes-central' })
  } finally { dispose() }
})

test('a disposed standalone override answers no projected key, even under a later wrapper', async () => {
  let dispose
  const credentials = storedCredentials()
  const services = { credentials }
  installDshManagedKeys({ get: key => services[key], effect: setup => { dispose = setup() } },
    { environments: () => ({ RIVER_API_KEY: 'canonical-test-secret' }) })
  const ours = credentials.resolve
  credentials.values.set('RIVER_API_KEY', 'native-after-dispose')
  const outer = async function (reference, ...args) { return ours.call(this, reference, ...args) }
  credentials.resolve = outer
  dispose()
  assert.deepEqual(await credentials.resolve('RIVER_API_KEY'), { value: 'native-after-dispose', source: 'file' })
})
