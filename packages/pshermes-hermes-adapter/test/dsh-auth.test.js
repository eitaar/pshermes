import { fixture, routes, switchingHost, identityOf, changedAccount } from '../fixtures/dashboard-auth.mjs'
import { openHostAdmissions } from '../src/native-auth.js'
import { queuedMappings } from '../fixtures/queued-mappings.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { admissionHoldMessage, readPending } from '../src/pending-holds.js'
import { probeCodexContract } from '../fixtures/codex-native-contract.mjs'
import { dshAccessReference, guardDshAdmission, installDshAuthentication, installDshHoldGate,
  installDshManagedKeys } from '../src/dsh-auth.js'
import { createApplyEngine } from '../src/apply-engine.js'

test('dsh API-key selections keep native busy behavior without resolving ChatGPT credentials', async () => {
  let calls = 0
  const services = { sessionController: { create() {}, prompt() {}, selectModel: async () => { calls++; return 'native' } },
    agents: { get: () => ({ status: 'running' }) },
    sessionQuery: { observeSession: async () => ({ header: {}, projections: { values: { modelSelection: { next: null } } }, [Symbol.dispose]() {} }) } }
  const dispose = guardDshAdmission({ get: key => services[key] }, { preflight: async () => { assert.fail('API-key route must not renew ChatGPT') } })
  try { assert.equal(await services.sessionController.selectModel({ sessionId: 'busy-river', provider: 'river', model: 'deepseek' }), 'native') }
  finally { dispose() }
  assert.equal(calls, 1)
})

for (const status of [401, 429, 500, 200]) test(`managed dsh cancels discarded HTTP ${status} bodies`, async t => {
  let cancelled = false
  const body = new ReadableStream({ cancel() { cancelled = true } })
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { status, headers: { 'content-type': 'text/plain' } }))
  let stream, dispose
  const services = { credentials: { resolve: async () => undefined }, agents: { get: () => ({ status: 'running' }) },
    sessions: { get: () => ({ header: { cwd: '/private-workspace' } }) } }
  installDshAuthentication({ get: key => services[key],
    on: (event, callback) => { assert.equal(event, 'llm/stream'); stream = callback; return () => {} },
    effect: setup => { dispose = setup() },
  }, { models: ['fixture-model'], isAgentLoopRequest: () => true, authority: {
    admit: async () => ({ accessToken: 'fixture-access' }),
  } })
  try {
    const run = async () => {
      for await (const _ of stream({ provider: 'openai', model: 'fixture-model', sessionId: 'session' }, async function* () {
        const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST' })
        assert.equal(await response.text(), 'Managed ChatGPT request failed')
        yield { type: 'finish', reason: { kind: 'error' } }
      })) { /* Drain the native stream boundary. */ }
    }
    if (status >= 400 && status < 500) await run()
    else await assert.rejects(run(), { code: 'auth/request-failed' })
    assert.equal(cancelled, true)
  } finally { dispose() }
})

function requestFixture(t, transport, isAgentLoopRequest = () => true, holdGate, views = new Map(), installedAuthority,
  applyEngine) {
  t.mock.method(globalThis, 'fetch', transport)
  let stream, dispose
  const diagnostics = []
  const logger = { warn: (_format, details) => diagnostics.push(details) }
  const authority = installedAuthority ?? { admit: async () => ({ accessToken: 'fixture-private-access' }),
    binding: async () => ({ clientId: 'private-client', subject: 'private-subject', registrationId: 'private-registration', generation: 'first' }) }
  const services = { credentials: { resolve: async () => undefined }, agents: { get: () => ({ status: 'running' }) },
    sessions: { get: () => ({ header: { cwd: '/private-workspace' } }) } }
  const mappings = queuedMappings({ views: () => [...views], rememberView: async (id, value) => views.set(id, structuredClone(value)) })
  installDshAuthentication({ get: key => services[key], logger: () => logger,
    on: (_event, callback) => { stream = callback; return () => {} }, effect: setup => { dispose = setup() },
  }, { models: ['fixture-model'], authority, isAgentLoopRequest, holdGate, mappings, applyEngine })
  t.after(() => dispose())
  return { authority, diagnostics, logger, mappings, views, services, dispose,
    stream: (next, options = {}) => stream({ provider: 'openai', model: 'fixture-model', sessionId: 'session', ...options }, next) }
}

async function drain(stream) { for await (const _ of stream) { /* Exercise native iteration and finalization. */ } }

function liveGateFixture(t, models, views = new Map()) {
  t.mock.method(globalThis, 'fetch', async () => new Response(terminalBytes, { headers: { 'content-type': 'text/event-stream' } }))
  let stream, dispose
  const authority = { admit: async () => ({ accessToken: 'fixture-private-access' }),
    binding: async () => ({ clientId: 'private-client', subject: 'private-subject' }) }
  const mappings = queuedMappings({ views: () => [...views], rememberView: async (id, value) => views.set(id, structuredClone(value)) })
  const services = { credentials: { resolve: async () => undefined }, agents: { get: () => ({ status: 'running' }) },
    sessions: { get: () => ({ header: { cwd: '/private-workspace' } }) } }
  installDshAuthentication({ get: key => services[key],
    on: (_event, callback) => { stream = callback; return () => {} }, effect: setup => { dispose = setup() } },
  { models, authority, isAgentLoopRequest: () => true, mappings })
  t.after(() => dispose())
  return model => stream({ provider: 'openai', model, sessionId: 'session' }, async function* () {
    await (await fetch('https://api.openai.com/v1/responses', { method: 'POST' })).text()
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
}

test('the admission gate consults the live active slice at stream time', async t => {
  let models = ['fixture-model']
  const turn = liveGateFixture(t, () => models)
  // A model the mount-time list did not carry is refused while the gate still sees that list.
  await assert.rejects(drain(turn('late-model')), { code: 'auth/admission-required' })
  // The live apply publishes and activates a generation carrying the new model; no remount happens.
  models = ['fixture-model', 'late-model']
  await drain(turn('late-model'))
})

test('the admission gate still refuses a model outside the active slice', async t => {
  const turn = liveGateFixture(t, () => ['fixture-model'])
  await assert.rejects(drain(turn('other-model')), { code: 'auth/admission-required' })
  await drain(turn('fixture-model'))
})

test('dsh credential hold refuses stream admission before authority or native dispatch', async t => {
  const consulted = []
  const f = requestFixture(t, () => assert.fail('held transport'), undefined, async harness => {
    consulted.push(harness)
    return admissionHoldMessage({ dsh: 'credential' }, harness)
  })
  const admit = t.mock.method(f.authority, 'admit')
  let dispatched = false
  await assert.rejects(drain(f.stream(async function* () { dispatched = true })), {
    code: 'auth/pending-hold', message: 'キー変更の適用待ちです。ダッシュボードで適用してください',
  })
  assert.deepEqual(consulted, ['dsh'])
  assert.equal(admit.mock.callCount(), 0)
  assert.equal(dispatched, false)
})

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

test('a managed dsh stream holds the apply lease for its whole duration', async t => {
  const engine = await engagementEngine(t)
  let staged
  const admitted = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const f = requestFixture(t, () => assert.fail('unused transport'), undefined, async () => null, new Map(), undefined, () => engine)
  const turn = drain(f.stream(async function* () {
    // Admission has passed and the stream is mid-iteration: exactly the window an apply must not
    // publish across.
    staged = engine.requestApply()
    admitted.resolve()
    await resume.promise
    yield { type: 'text', text: 'held' }
  }))
  await admitted.promise
  assert.deepEqual(await staged, { ok: false, error: 'Managed runtimes must be idle before applying configuration' })
  assert.equal(engine.busy, true, 'the stream still holds its registration')
  resume.resolve()
  await turn
  assert.equal(engine.busy, false, 'finalization releases the registration')
  assert.equal(engine.admissionHold, undefined, 'and the next apply is admitted')
})

test('a managed dsh stream releases the lease when it throws or is cancelled early', async t => {
  const engine = await engagementEngine(t)
  const failing = requestFixture(t, () => assert.fail('unused transport'), undefined, async () => null, new Map(), undefined, () => engine)
  await assert.rejects(drain(failing.stream(async function* () {
    assert.equal(engine.busy, true)
    // A managed stream reports its own failure code; the registration must outlive it and then go.
    throw new Error('native failure')
  })), { code: 'auth/request-failed' })
  assert.equal(engine.busy, false, 'an erroring stream still releases')
  // An early return from the consumer cannot strand the registration either.
  const stopped = requestFixture(t, () => assert.fail('unused transport'), undefined, async () => null, new Map(), undefined, () => engine)
  for await (const _ of stopped.stream(async function* () { yield { type: 'text', text: 'first' }; yield { type: 'text', text: 'second' } })) break
  assert.equal(engine.busy, false, 'a break releases through the stream finally')
  assert.equal(engine.admissionHold, undefined)
})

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

test('a managed dsh stream refuses admission while the supplied engine getter is not ready, then admits', async t => {
  let engine, stream, dispose
  const reads = [], holds = []
  const services = { credentials: { resolve: async () => undefined }, agents: { get: () => ({ status: 'running' }) },
    sessions: { get: () => ({ header: { cwd: '/private-workspace' } }) } }
  installDshAuthentication({ get: key => services[key],
    on: (_event, callback) => { stream = callback; return () => {} }, effect: setup => { dispose = setup() } },
  { models: () => { reads.push('models'); return ['fixture-model'] }, isAgentLoopRequest: () => true,
    holdGate: async () => { holds.push('dsh'); return null },
    authority: { admit: async () => ({ accessToken: 'fixture-private-access' }),
      binding: async () => ({ clientId: 'fixture-client', subject: 'fixture-subject' }) },
    mappings: queuedMappings({ views: () => [], rememberView: async () => {} }), applyEngine: () => engine })
  t.after(() => dispose())
  let dispatched = false
  const turn = () => drain(stream({ provider: 'openai', model: 'fixture-model', sessionId: 'session' },
    async function* () { dispatched = true }))
  // Refused synchronously, before the model list, the persisted hold or any authority call.
  await assert.rejects(turn(), { code: 'auth/admission-required' })
  assert.deepEqual(reads, [], 'the active slice was never consulted for an unleased stream')
  assert.deepEqual(holds, [], 'the persisted hold was not consulted either')
  assert.equal(dispatched, false)
  engine = await engagementEngine(t)
  await turn()
  assert.deepEqual(reads, ['models'])
  assert.equal(dispatched, true, 'the retry is admitted and dispatched')
  assert.equal(engine.busy, false)
})

test('a dsh stream refuses before reading the model list, while an apply holds the lease or a hold stands', async t => {
  const engine = await engagementEngine(t)
  let stream, dispose, held
  const holdGate = async () => held
  const reads = []
  const services = { credentials: { resolve: async () => undefined }, agents: { get: () => ({ status: 'running' }) },
    sessions: { get: () => ({ header: { cwd: '/private-workspace' } }) } }
  installDshAuthentication({ get: key => services[key],
    on: (_event, callback) => { stream = callback; return () => {} }, effect: setup => { dispose = setup() } },
  { models: () => { reads.push('models'); return ['fixture-model'] }, isAgentLoopRequest: () => true, holdGate,
    authority: { admit: async () => ({ accessToken: 'fixture-private-access' }),
      binding: async () => ({ clientId: 'fixture-client', subject: 'fixture-subject' }) },
    mappings: queuedMappings({ views: () => [], rememberView: async () => {} }), applyEngine: () => engine })
  t.after(() => dispose())
  let dispatched = false
  const turn = () => drain(stream({ provider: 'openai', model: 'fixture-model', sessionId: 'session' },
    async function* () { dispatched = true }))
  // An apply in flight, then a pending hold: the lifecycle check comes first, so the list read --
  // which belongs to a slice this apply may be replacing -- is never reached.
  const applying = engine.requestApply()
  await assert.rejects(turn(), { code: 'auth/pending-hold', message: /wait for the apply to finish/i })
  // This first apply is the one the stream is refused under, and it does complete: its staged
  // pending evidence lands in the test's own directory, never a fixed external path.
  assert.equal((await applying).ok, true)
  held = { message: 'モデル変更の適用待ちです。ダッシュボードで適用してください' }
  await assert.rejects(turn(), { code: 'auth/pending-hold', message: held.message })
  assert.deepEqual(reads, [], 'neither refusal consulted the active model list')
  assert.equal(dispatched, false)
  // Once both clear, the same stream admits and reads the list inside its lease.
  held = undefined
  await turn()
  assert.deepEqual(reads, ['models'])
  assert.equal(dispatched, true)
})

test('a Hermes hold leaves dsh stream admission unchanged', async t => {
  const f = requestFixture(t, () => assert.fail('unused transport'), undefined,
    async harness => admissionHoldMessage({ hermes: 'credential' }, harness))
  const admit = t.mock.method(f.authority, 'admit')
  let dispatched = false
  await drain(f.stream(async function* () { dispatched = true }))
  assert.equal(admit.mock.callCount(), 1)
  assert.equal(dispatched, true)
})

test('corrupt pending state refuses dsh before authority or native dispatch', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-dsh-hold-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeFile(join(directory, '.pshermes-pending.json'), '{')
  const f = requestFixture(t, () => assert.fail('held transport'), undefined,
    harness => readPending(directory).then(p => admissionHoldMessage(p.holds, harness)))
  const admit = t.mock.method(f.authority, 'admit')
  let dispatched = false
  await assert.rejects(drain(f.stream(async function* () { dispatched = true })), /pending.*invalid JSON/)
  assert.equal(admit.mock.callCount(), 0)
  assert.equal(dispatched, false)
})

const terminalBytes = new TextEncoder().encode('data: {"type":"response.completed","response":{"status":"completed","text":"雪☃"}}\n\n')

test('managed dsh refuses unmarked background before receipt or native dispatch even while its agent runs', async t => {
  const f = requestFixture(t, () => assert.fail('background transport forbidden'), () => false)
  f.authority.admit = () => assert.fail('background must not obtain a credential')
  await assert.rejects(drain(f.stream(async function* () { assert.fail('background native stream forbidden') }, { purpose: 'session-title' })),
    { code: 'auth/admission-required' })
  assert.deepEqual(f.diagnostics, [])
})

test('managed dsh raw observer and terminal observer preserve exact UTF-8 bytes across single-byte chunks', async t => {
  let offset = 0
  const f = requestFixture(t, async () => new Response(new ReadableStream({ pull(controller) {
    if (offset === terminalBytes.length) controller.close()
    else controller.enqueue(terminalBytes.subarray(offset, ++offset))
  } }), { headers: { 'content-type': 'text/event-stream' } }))
  await drain(f.stream(async function* () {
    const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST' })
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), terminalBytes)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }))
  assert.deepEqual(f.diagnostics, [])
})

test('managed dsh recognizes terminal SSE with CR, LF and split CRLF without changing bytes', async t => {
  for (const ending of ['\n\n', '\r\n\r\n', '\r\r', '\r\n\r', '\r\r\n', '\n\r']) {
    await t.test(JSON.stringify(ending), async t => {
      const text = 'data: {"type":"response.completed",\r\ndata: "response":{"status":"completed","text":"雪☃"}}' + ending
      const bytes = new TextEncoder().encode(text)
      const f = requestFixture(t, async () => new Response(new ReadableStream({ start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      } }), { headers: { 'content-type': 'text/event-stream' } }))
      await drain(f.stream(async function* () {
        const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST' })
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes)
        yield { type: 'finish', reason: { kind: 'stop' } }
      }))
      assert.deepEqual(f.diagnostics, [])
    })
  }
})

test('managed dsh refuses malformed, unterminated, mismatched and quota-only SSE without inventing completion', async t => {
  for (const text of ['data: not-json\r\r', 'data: {"type":"response.completed","response":{"status":"completed"}}\r',
    'data: {"type":"response.completed","response":{"status":"failed"}}\r\r',
    'data: {"type":"error","code":"subscription_sharing_usage_limit_exceeded"}\r\r']) {
    await t.test(text, async t => {
      const f = requestFixture(t, async () => new Response(text, { headers: { 'content-type': 'text/event-stream' } }))
      await assert.rejects(drain(f.stream(async function* () {
        await (await fetch('https://api.openai.com/v1/responses', { method: 'POST' })).text()
        yield { type: 'finish', reason: { kind: 'stop' } }
      })), { code: 'auth/request-failed' })
      assert.equal(f.diagnostics.length, 1)
      assert.equal(f.diagnostics[0].terminalSeen, false)
    })
  }
})

test('managed dsh raw observer propagates native cancellation and retains unknown settlement', async t => {
  let cancelled = false
  const prefix = new TextEncoder().encode('data: {"type":"response.created"}\n\n')
  const f = requestFixture(t, async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(prefix) },
    cancel() { cancelled = true } }), { headers: { 'content-type': 'text/event-stream' } }))
  await assert.rejects(drain(f.stream(async function* () {
    const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST' })
    const reader = response.body.getReader()
    assert.deepEqual((await reader.read()).value, prefix)
    await reader.cancel()
    yield { type: 'finish', reason: { kind: 'aborted' } }
  })), { code: 'auth/request-failed' })
  assert.equal(cancelled, true)
  assert.deepEqual(f.diagnostics, [{ sessionId: 'session', phase: 'stream', terminalSeen: false, httpStatus: 200, lastEventType: 'response.created' }])
})

test('managed dsh validates SSE when Content-Type is missing or differently cased', async t => {
  for (const contentType of [undefined, '', 'Text/Event-Stream; charset=utf-8']) await t.test(String(contentType), async t => {
    const f = requestFixture(t, async () => new Response(terminalBytes,
      contentType === undefined ? {} : { headers: { 'content-type': contentType } }))
    await drain(f.stream(async function* () {
      const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST' })
      assert.deepEqual(new Uint8Array(await response.arrayBuffer()), terminalBytes)
      yield { type: 'finish', reason: { kind: 'stop' } }
    }))
    assert.deepEqual(f.diagnostics, [])
  })
})

test('managed dsh retains quota diagnostics without a media type while preserving uncertainty', async t => {
  for (const contentType of [undefined, '', 'Text/Event-Stream; charset=utf-8']) await t.test(String(contentType), async t => {
    const code = 'subscription_sharing_usage_limit_exceeded'
    const bytes = new TextEncoder().encode(`data: ${JSON.stringify({ type: 'error', code, message: 'private-fixture-access' })}\n\n`)
    const f = requestFixture(t, async () => new Response(bytes,
      contentType === undefined ? {} : { headers: { 'content-type': contentType } }))
    await assert.rejects(drain(f.stream(async function* () {
      await (await fetch('https://api.openai.com/v1/responses', { method: 'POST' })).arrayBuffer()
      yield { type: 'finish', reason: { kind: 'stop' } }
    })), { code: 'auth/request-failed' })
    assert.deepEqual(f.diagnostics, [{ sessionId: 'session', phase: 'stream', terminalSeen: false,
      httpStatus: 200, failureStage: 'sse-terminal', lastEventType: 'error', providerCode: code }])
  })
})

test('managed dsh stream diagnostics distinguish local rejection without exposing provider data', async t => {
  const sse = text => new Response(new TextEncoder().encode(text), { headers: { 'content-type': 'text/event-stream' } })
  const cases = [
    ['missing body', () => new Response(null, { headers: { 'content-type': 'text/event-stream' } }), { failureStage: 'response-body' }],
    ['missing media type without terminal', () => new Response(new Uint8Array()), { failureStage: 'sse-terminal' }],
    ['HTML response', () => new Response(terminalBytes, { headers: { 'content-type': 'Text/HTML; charset=utf-8' } }), { failureStage: 'response-html' }],
    ['JSON response', () => new Response(terminalBytes, { headers: { 'content-type': 'application/json' } }), { failureStage: 'response-json' }],
    ['untyped JSON is not SSE', () => new Response(new TextEncoder().encode('{"type":"response.completed","response":{"status":"completed"}}')), { failureStage: 'sse-terminal' }],
    ['foreign media type', () => new Response(terminalBytes, { headers: { 'content-type': 'text/private-fixture' } }), { failureStage: 'response-media-type' }],
    ['malformed JSON', () => sse('data: private-fixture-access\n\n'), { failureStage: 'sse-json' }],
    ['oversized frame', () => sse('data: ' + 'x'.repeat(16 * 1024 * 1024)), { failureStage: 'sse-frame-size' }],
    ['mismatched terminal', () => sse('data: {"type":"response.completed","response":{"status":"failed"}}\n\n'), { failureStage: 'sse-terminal', lastEventType: 'response.completed' }],
    ['provider error', () => sse('data: {"type":"error","code":"private-fixture-access","message":"private-fixture-access"}\n\n'), { failureStage: 'sse-terminal', lastEventType: 'error' }],
    ['foreign event type', () => sse('data: {"type":"private-fixture-access"}\n\n'), { failureStage: 'sse-terminal', lastEventType: 'other' }],
  ]
  for (const [name, response, expected] of cases) await t.test(name, async t => {
    const f = requestFixture(t, async () => response())
    await assert.rejects(drain(f.stream(async function* () {
      await (await fetch('https://api.openai.com/v1/responses', { method: 'POST' })).arrayBuffer()
      yield { type: 'finish', reason: { kind: 'stop' } }
    })), { code: 'auth/request-failed' })
    assert.deepEqual(f.diagnostics, [{ sessionId: 'session', phase: 'stream', terminalSeen: false, httpStatus: 200, ...expected }])
    assert.equal(JSON.stringify(f.diagnostics).includes('private-fixture'), false)
  })
})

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

test('managed dsh requires durable mappings at installation', () => {
  assert.throws(() => installDshAuthentication({}, { isAgentLoopRequest: () => true, holdGate: async () => null }),
    { code: 'auth/arguments-invalid' })
})

for (const legacy of [false, true]) test(`dsh pins account before mint and preserves the seat (${legacy ? 'existing view' : 'new view'})`, async t => {
  const seat = { cwd: '/private-workspace', modelRoute: { provider: 'openai', model: 'fixture-model' } }
  const views = new Map(legacy ? [['session', seat]] : [])
  let f = requestFixture(t, () => assert.fail('unused transport'), undefined, async () => null, views)
  let current = await f.authority.binding()
  const identity = { clientId: current.clientId, subject: current.subject }
  let dispatched = 0, admitted = 0
  const configure = () => {
    f.authority.binding = async () => ({ ...current })
    f.authority.admit = async () => { admitted++; return { accessToken: 'private-access' } }
  }
  const turn = () => drain(f.stream(async function* () { dispatched++ }))
  configure()
  await turn()
  assert.deepEqual(views.get('session'), { ...(legacy ? seat : { cwd: seat.cwd }), accountIdentity: identity })
  current = { ...current, generation: 'second', registrationId: 'private-replacement-registration' }
  await turn()
  f.dispose()
  f = requestFixture(t, () => assert.fail('unused transport'), undefined, async () => null, views)
  configure()
  await turn()
  assert.equal(dispatched, 3)
  for (const field of ['subject', 'clientId']) {
    current = { ...current, ...identity, [field]: 'different-private-identity' }
    await assert.rejects(turn(), error => {
      assert.equal(error.code, 'auth/account-changed')
      assert.equal(error.message, 'The signed-in account changed. Start an explicit new session to continue.')
      const output = JSON.stringify({ error: { ...error, message: error.message, stack: error.stack }, logs: f.diagnostics })
      for (const secret of [identity.subject, identity.clientId, current[field], current.registrationId, seat.cwd]) assert.equal(output.includes(secret), false)
      return true
    })
    assert.equal(admitted, 3, 'mismatch cannot mint')
    assert.equal(dispatched, 3, 'mismatch cannot dispatch')
    assert.deepEqual(views.get('session').accountIdentity, identity)
  }
  await drain(f.stream(async function* () { dispatched++ }, { provider: 'other' }))
  assert.equal(dispatched, 4, 'API-key streams do not consult the pin')
})

test('dsh TOFU refuses missing cwd and failed persistence before mint', async t => {
  const f = requestFixture(t, () => assert.fail('unused transport'))
  f.authority.admit = () => assert.fail('no mint without a durable pin')
  const turn = () => drain(f.stream(async function* () { assert.fail('no dispatch') }))
  f.services.sessions.get = () => undefined
  await assert.rejects(turn(), { code: 'auth/admission-required' })
  f.services.sessions.get = () => ({ header: { cwd: '/work' } })
  f.mappings.rememberView = async () => { throw new Error('fixture write failed') }
  await assert.rejects(turn(), /fixture write failed/)
  assert.deepEqual([...f.views], [])
})

test('dsh controller and stream refuse an existing pin before credential work', async t => {
  const identity = { clientId: 'private-client', subject: 'private-subject-A' }
  const seat = { cwd: '/private-workspace', modelRoute: { provider: 'openai', model: 'fixture-model' }, accountIdentity: identity }
  const f = requestFixture(t, () => assert.fail('no transport'), undefined, async () => null, new Map([['session', seat]]))
  let preflights = 0, dispatched = 0, reads = 0
  f.authority.binding = async () => { reads++; return { ...identity, subject: 'private-subject-B', registrationId: 'private-registration' } }
  f.authority.preflight = async () => { preflights++ }
  f.authority.admit = () => assert.fail('no mint')
  f.services.agents.get = () => ({ status: 'idle' })
  f.services.sessionController = { create() {}, selectModel() {}, prompt: async () => { dispatched++ } }
  f.services.sessionQuery = { observeSession: async () => ({ header: {},
    projections: { values: { modelSelection: { next: seat.modelRoute } } }, [Symbol.dispose]() {} }) }
  const dispose = guardDshAdmission({ get: key => f.services[key] }, f.authority, f.mappings)
  const refusal = error => {
    assert.equal(error.code, 'auth/account-changed')
    assert.equal(error.message, 'The signed-in account changed. Start an explicit new session to continue.')
    const output = JSON.stringify({ ...error, message: error.message, stack: error.stack, logs: f.diagnostics })
    for (const secret of [identity.clientId, identity.subject, 'private-subject-B', 'private-registration', seat.cwd]) assert.equal(output.includes(secret), false)
    return true
  }
  try {
    await assert.rejects(f.services.sessionController.prompt({ sessionId: 'session' }), refusal)
    assert.equal(preflights, 0)
    assert.equal(dispatched, 0)
    f.services.agents.get = () => ({ status: 'running' })
    await assert.rejects(drain(f.stream(async function* () { assert.fail('no native dispatch') })), refusal)
    assert.equal(reads, 2)
    assert.deepEqual(f.views.get('session'), seat)
  } finally { dispose() }
})

test('dsh serializes first pins per session and refuses the different-account loser', async t => {
  const f = requestFixture(t, () => assert.fail('unused transport'))
  const identity = { clientId: 'private-client', subject: 'private-A' }
  let current = identity, reads = 0, admits = 0
  f.authority.binding = async () => { reads++; return { ...current } }
  f.authority.admit = async () => { admits++; return { accessToken: 'private-access' } }
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const remember = f.mappings.rememberView
  f.mappings.rememberView = async (id, value) => {
    if (id === 'session') { entered.resolve(); await release.promise }
    return remember(id, value)
  }
  const turn = sessionId => drain(f.stream(async function* () {}, { sessionId }))
  const first = turn('session')
  let second
  try {
    await entered.promise
    current = { ...identity, subject: 'private-B' }
    second = assert.rejects(turn('session'), error => {
      assert.equal(error.code, 'auth/account-changed')
      assert.equal(error.message, 'The signed-in account changed. Start an explicit new session to continue.')
      const output = JSON.stringify({ ...error, message: error.message, logs: f.diagnostics })
      for (const secret of [identity.clientId, identity.subject, current.subject, '/private-workspace']) assert.equal(output.includes(secret), false)
      return true
    })
    await turn('independent-session')
    assert.equal(reads, 2, 'waiting same-session stream must not read binding before its slot')
    assert.deepEqual(f.views.get('independent-session').accountIdentity, current)
    release.resolve()
    await first
    await second
    assert.equal(reads, 3)
    assert.equal(admits, 2, 'only first writer and independent session may mint')
    assert.deepEqual(f.views.get('session').accountIdentity, identity)
  } finally { release.resolve(); await first.catch(() => {}); await second }
})

test('dsh failed serialized binding leaves no view and releases the pin queue', async t => {
  const f = requestFixture(t, () => assert.fail('unused transport'))
  const binding = f.authority.binding
  f.authority.binding = async () => { throw new Error('fixture binding failure') }
  const turn = () => drain(f.stream(async function* () {}))
  await assert.rejects(turn(), /fixture binding failure/)
  assert.deepEqual([...f.views], [])
  f.authority.binding = binding
  await turn()
  assert.deepEqual(f.views.get('session').accountIdentity, { clientId: 'private-client', subject: 'private-subject' })
})

for (const existing of [false, true]) test(`dashboard switch: ${existing ? 'existing' : 'new'} dsh conversation uses its own pin`, async t => {
  const f = await switchingHost(t)
  const dsh = requestFixture(t, () => assert.fail('unexpected transport'), undefined, undefined, new Map(), f.host)
  const route = { provider: 'openai', model: 'fixture-model' }
  let dispatched = 0
  dsh.services.agentDefaultModel = { currentSelection: () => route }
  dsh.services.sessionController = { create() { dispatched++ }, selectModel() {}, prompt() { dispatched++ } }
  dsh.services.sessionQuery = { observeSession: async () => ({ header: {}, projections: { values: { modelSelection: { next: route } } }, [Symbol.dispose]() {} }) }
  t.after(guardDshAdmission({ get: key => dsh.services[key] }, f.host, dsh.mappings))
  const stream = () => drain(dsh.stream(async function* () { dispatched++ }))
  const admitted = existing ? await f.current() : await f.login('B')
  dsh.services.agents.get = () => undefined
  await dsh.services.sessionController.create({ sessionId: 'session' })
  dsh.services.agents.get = () => ({ status: 'running' })
  await stream()
  assert.equal(dispatched, 2)
  assert.equal((await f.resolved.mock.calls.at(-1).result).registrationId, admitted.registrationId)
  assert.deepEqual(dsh.views.get('session').accountIdentity, identityOf(admitted))
  await f.login(existing ? 'B' : 'C')
  const before = [f.preflights.length, f.resolved.mock.callCount()]
  dsh.services.agents.get = () => ({ status: 'idle' })
  await assert.rejects(dsh.services.sessionController.prompt({ sessionId: 'session' }), changedAccount)
  dsh.services.agents.get = () => ({ status: 'running' })
  await assert.rejects(stream(), changedAccount)
  assert.deepEqual([f.preflights.length, f.resolved.mock.callCount()], before)
  assert.equal(dispatched, 2)
  assert.deepEqual(dsh.views.get('session').accountIdentity, identityOf(admitted))
  assert.deepEqual(dsh.diagnostics, [])
})

test('dashboard switch: a cached dsh creation preflight cannot mask the new account', async t => {
  const f = await switchingHost(t)
  const calls = []
  const services = { sessionController: { create(request) { calls.push(request) }, prompt() {}, selectModel() {} },
    agentDefaultModel: { currentSelection: () => ({ provider: 'openai' }) } }
  t.after(guardDshAdmission({ get: key => services[key] }, f.host, { views: () => [] }))
  await services.sessionController.create({})
  const b = await f.login('B')
  await services.sessionController.create({})
  assert.equal(calls.length, 2)
  assert.equal(f.resolved.mock.callCount(), 2)
  assert.equal((await f.resolved.mock.calls[1].result).registrationId, b.registrationId)
})

test('managed create after dashboard logout refuses before dispatch, API-key prompt survives, sign-in restores create', async t => {
  const f = await fixture(t)
  await f.login()
  const admissions = await openHostAdmissions(f.directory, { createAuth: f.createAuth })
  const request = routes(f.directory, { createAuth: f.createAuth, openBrowser() {} })
  let creates = 0
  const services = { sessionController: { create() { creates++ }, prompt: () => 'native prompt', selectModel() {} },
    agentDefaultModel: { currentSelection: () => ({ provider: 'openai' }) },
    sessionQuery: { observeSession: async () => ({ header: {}, projections: { values: { modelSelection: { next: { provider: 'river' } } } }, [Symbol.dispose]() {} }) } }
  class RemoteError extends Error {
    constructor(code, message, details) { super(message); Object.assign(this, { code, details }) }
  }
  t.after(guardDshAdmission({ get: key => services[key] }, admissions, { views: () => [] }, async () => ({ RemoteError })))
  await request('logout', {})
  await assert.rejects(services.sessionController.create({}), { code: 'auth/login-required',
    message: 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。' })
  assert.equal(creates, 0)
  assert.equal(await services.sessionController.prompt({ sessionId: 'api-key-conversation' }), 'native prompt')
  await request('login', { consent: true })
  await services.sessionController.create({})
  assert.equal(creates, 1)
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

test('a chatgpt mount answers managed keys and the SIWC reference from one override', async () => {
  let dispose
  const credentials = { resolve: async reference => { throw new Error('native must not see ' + reference) } }
  const services = { credentials, agents: { get: () => ({ status: 'running' }) } }
  installDshAuthentication({ get: key => services[key], on: () => () => {}, effect: setup => { dispose = setup() } },
    { models: ['fixture-model'], isAgentLoopRequest: () => true,
      authority: { isConfigured: async () => true },
      environments: () => ({ RIVER_API_KEY: 'canonical-test-secret' }) })
  try {
    // The SIWC reference keeps its sentinel shape byte-identically.
    assert.deepEqual(await credentials.resolve(dshAccessReference),
      { value: 'pshermes-central-siwc', source: 'pshermes-central' })
    assert.deepEqual(await credentials.resolve('RIVER_API_KEY'),
      { value: 'canonical-test-secret', source: 'pshermes-central' })
    // A non-managed reference still delegates to the runtime's own resolver.
    await assert.rejects(credentials.resolve('UNMANAGED'), /native must not see UNMANAGED/)
  } finally { dispose() }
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

test('a natively stored value wins in the combined chatgpt override too', async () => {
  let dispose
  const credentials = storedCredentials()
  const services = { credentials, agents: { get: () => ({ status: 'running' }) } }
  installDshAuthentication({ get: key => services[key], on: () => () => {}, effect: setup => { dispose = setup() } },
    { models: ['fixture-model'], isAgentLoopRequest: () => true, authority: { isConfigured: async () => true },
      environments: () => ({ RIVER_API_KEY: 'canonical-test-secret' }) })
  try {
    credentials.values.set('RIVER_API_KEY', 'native-set')
    assert.deepEqual(await credentials.resolve('RIVER_API_KEY'), { value: 'native-set', source: 'file' })
    // The SIWC branch keeps its sentinel even though a stored value exists for other names.
    assert.deepEqual(await credentials.resolve(dshAccessReference),
      { value: 'pshermes-central-siwc', source: 'pshermes-central' })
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

test('the combined override falls back to the projection on the same unset race', async () => {
  let dispose
  const credentials = {
    resolve: async () => ({ value: 'stale-shell-key', source: 'env' }),
    describe: async () => ({ configured: true, source: 'file', writable: true }),
  }
  const services = { credentials, agents: { get: () => ({ status: 'running' }) } }
  installDshAuthentication({ get: key => services[key], on: () => () => {}, effect: setup => { dispose = setup() } },
    { models: ['fixture-model'], isAgentLoopRequest: () => true, authority: { isConfigured: async () => true },
      environments: () => ({ RIVER_API_KEY: 'canonical-test-secret' }) })
  try {
    assert.deepEqual(await credentials.resolve('RIVER_API_KEY'),
      { value: 'canonical-test-secret', source: 'pshermes-central' })
  } finally { dispose() }
})

test('a disposed chatgpt override delegates before answering anything, even under a later wrapper', async () => {
  let dispose
  const credentials = storedCredentials()
  const services = { credentials, agents: { get: () => ({ status: 'running' }) } }
  installDshAuthentication({ get: key => services[key], on: () => () => {}, effect: setup => { dispose = setup() } },
    { models: ['fixture-model'], isAgentLoopRequest: () => true, authority: { isConfigured: async () => true },
      environments: () => ({ RIVER_API_KEY: 'canonical-test-secret' }) })
  const ours = credentials.resolve
  // A wrapper installed afterwards sits above us, so the descriptor restore cannot reclaim the slot.
  const original = async reference => ({ value: 'native-after-dispose:' + reference, source: 'env' })
  credentials.values.set('RIVER_API_KEY', 'native-after-dispose')
  const wrapped = async function (reference, ...args) { return ours.call(this, reference, ...args) }
  const outer = async function (reference, ...args) {
    const answer = await wrapped.call(this, reference, ...args)
    return answer ?? original.call(this, reference, ...args)
  }
  credentials.resolve = outer
  dispose()
  // Still the wrapper's slot, so the disposed override must stop answering projected keys itself.
  assert.deepEqual(await credentials.resolve('RIVER_API_KEY'), { value: 'native-after-dispose', source: 'file' })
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
