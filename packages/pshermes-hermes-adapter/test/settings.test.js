import { applyFixture } from '../fixtures/apply-lease.mjs'
import { queuedMappings } from '../fixtures/queued-mappings.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRuntime } from '../src/runtime.js'
import { historyFingerprint } from '../src/mapping.js'
import { admissionHoldMessage } from '../src/pending-holds.js'

function host({ saved = true, info = {}, authentication, accountIdentity, savedMapping,
  modelRoute, managedAuthentication, onHistory, beforeCommit, onWriteQueued, holdGate, applyEngine, inheritedPending, efforts } = {}) {
  const listeners = new Set()
  const requests = []
  const history = { count: 0, messages: [] }
  const lifecycle = [], events = [], writes = []
  let mapping = savedMapping ?? (saved ? { storedId: 'stored', fingerprint: historyFingerprint(history), pending: false,
    ...(accountIdentity ? { accountIdentity } : {}) } : undefined)
  let closed = false
  let nativeModel = modelRoute?.model
  let view = { cwd: '/work', modelRoute }
  const runtime = createRuntime({
    sessions: { get: () => ({ header: { cwd: '/work' }, append: (...args) => events.push(args) }), flush: async () => {} },
    sessionQuery: { readSession: async () => ({ events: [] }) },
    logger: () => ({ info() {}, error() {} }),
  }, { sessionId: 'view', modelRoute, efforts }, {
    authentication, managedAuthentication, holdGate, applyEngine, inheritedPending,
    startBackend: async () => { lifecycle.push('startBackend'); return { port: 1, stop() {} } },
    connectGateway: async () => { lifecycle.push('connectGateway'); return {
      get closed() { return closed }, close() { closed = true },
      onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn) },
      async advertiseServerRequests() { return [] },
      onServerRequest() { return () => {} },
      respond() {},
      respondError() {},
      async request(method, params) {
        requests.push({ method, params })
        if (method === 'session.resume' || method === 'session.create') return { session_id: 'native', stored_session_id: 'stored', info }
        if (method === 'session.history') { await onHistory?.(view); return history }
        if (method === 'config.set') { if (params.key === 'model') nativeModel = params.value.split(' ')[0]; return {} }
        if (method === 'config.get') return { value: 'off' }
        if (method === 'session.active_list') return { sessions: [{ id: 'native', model: nativeModel }] }
        if (method === 'session.compress') return { compressed: true }
        if (method === 'slash.exec') return { output: 'command ran' }
        if (method === 'commands.catalog') return { pairs: [['/status', 'Status']] }
        throw new Error(`Settings must not invoke ${method}`)
      },
    } },
    mappings: queuedMappings({ get: () => mapping, put: async (_id, value) => { mapping = structuredClone(value); writes.push(mapping) },
      views: () => [['view', view]], rememberView: async (_id, value) => { view = structuredClone(value) } }, beforeCommit, onWriteQueued),
  }, () => {})
  return { runtime, requests, lifecycle, events, writes, mapping: () => mapping,
    event: (payload, ...ids) => { for (const listener of listeners) listener('session.info', payload, ids.length ? ids[0] : 'native') },
    disconnect: () => { closed = true },
  }
}

test('Hermes refuses central authentication before native start or input mutation', async () => {
  for (const saved of [false, true]) {
    const h = host({ saved, authentication: {
      binding: async () => ({ clientId: 'fixture-client', subject: 'fixture-subject', registrationId: 'fixture-registration', generation: 'first' }),
      preflight: async () => { throw new Error('auth/login-required') },
    } })
    try {
      await assert.rejects(h.runtime.submit({ content: [{ type: 'text', text: 'private input' }] }), /auth\/login-required/)
      assert.deepEqual(h.requests, [])
      assert.deepEqual(h.lifecycle, [])
      assert.deepEqual(h.events, [])
    } finally { h.runtime.dispose() }
  }
})

test('settings lazily resume an existing identity without sending, and return only allowlisted fields', async () => {
  const h = host({ info: { model: 'native-model', provider: 'provider', yolo: false, approval_mode: 'manual',
    reasoning_effort: 'high', system_prompt: 'secret', api_key: 'secret' } })
  try {
    const settings = await h.runtime.readSettings()
    assert.equal(settings.status, 'ready')
    assert.equal(settings.model, 'native-model')
    assert.equal(settings.yolo, false)
    assert.equal(settings.approvalMode, 'manual')
    assert.equal(settings.reasoningEffort, 'high')
    assert.ok(Number.isFinite(settings.observedAt))
    assert.doesNotMatch(JSON.stringify(settings), /secret|system_prompt|api_key/)
    assert.deepEqual(h.requests.map(r => r.method), ['session.resume', 'session.history'])
    assert.deepEqual(h.requests[0].params, { session_id: 'stored', lazy: true, inline_images: false })
  } finally { h.runtime.dispose() }
})

test('settings do not create a native conversation for an untouched view', async () => {
  const h = host({ saved: false })
  try {
    assert.deepEqual(await h.runtime.readSettings(), { status: 'not-started' })
    assert.deepEqual(h.requests, [])
  } finally { h.runtime.dispose() }
})

test('native info updates are session-scoped, unknown permission is not reported safe, disconnect clears certainty', async () => {
  const h = host({ info: { model: 'first' } })
  try {
    assert.equal((await h.runtime.readSettings()).yolo, null)
    h.event({ model: 'foreign', yolo: true }, 'another')
    h.event({ model: 'unscoped', yolo: true }, undefined)
    assert.equal((await h.runtime.readSettings()).model, 'first')
    h.event({ model: 'second', yolo: true, approval_mode: 'off' })
    const next = await h.runtime.readSettings()
    assert.equal(next.model, 'second')
    assert.equal(next.yolo, true)
    h.disconnect()
    assert.deepEqual(await h.runtime.readSettings(), { status: 'unavailable' })
  } finally { h.runtime.dispose() }
})

for (const warm of [false, true]) for (const operation of ['start', 'submit', 'compact', 'runCommand']) {
  test(`Hermes ${operation} refuses an account mismatch before credential work or dispatch (${warm ? 'warm' : 'cold'})`, async () => {
    const identity = { clientId: 'private-client', subject: 'private-subject-A' }
    let current = { ...identity, registrationId: 'private-registration', generation: 'first' }
    let reads = 0, preflights = 0
    const h = host({ accountIdentity: identity, authentication: {
      binding: async () => { reads++; return current }, preflight: async () => { preflights++ },
    } })
    try {
      if (warm) await h.runtime.readSettings()
      current = { ...current, subject: 'private-subject-B', generation: 'second' }
      const before = structuredClone({ preflights, lifecycle: h.lifecycle, requests: h.requests, events: h.events, mapping: h.mapping() })
      const readsBefore = reads
      await assert.rejects(operation === 'submit'
        ? h.runtime.submit({ content: [{ type: 'text', text: 'private input' }] })
        : operation === 'runCommand' ? h.runtime.runCommand('compress', '') : h.runtime[operation](), error => {
        assert.equal(error.code, 'auth/account-changed')
        assert.equal(error.message, 'The signed-in account changed. Start an explicit new session to continue.')
        const output = JSON.stringify({ ...error, message: error.message, stack: error.stack })
        for (const secret of [identity.clientId, identity.subject, current.subject, current.registrationId, '/work']) assert.equal(output.includes(secret), false)
        return true
      })
      assert.equal(reads, readsBefore + 1)
      assert.deepEqual({ preflights, lifecycle: h.lifecycle, requests: h.requests, events: h.events, mapping: h.mapping() }, before)
      assert.equal(h.requests.some(({ method }) => ['prompt.submit', 'session.compress', 'slash.exec'].includes(method)), false)
    } finally { h.runtime.dispose() }
  })
}

test('Hermes command-created conversations retain the identity admitted at startup', async () => {
  const identity = { clientId: 'fixture-client', subject: 'fixture-subject' }
  const h = host({ saved: false, authentication: { binding: async () => identity, preflight: async () => {} } })
  try {
    assert.equal(await h.runtime.runCommand('status', ''), 'command ran')
    assert.deepEqual(h.mapping().accountIdentity, identity)
  } finally { h.runtime.dispose() }
})

test('Hermes legacy pending discard preserves its TOFU pin across remount', async () => {
  const identity = { clientId: 'private-client-A', subject: 'private-subject-A' }
  const checkpoint = { turn: 1, text: 'retained prefix' }
  let current = { ...identity, registrationId: 'private-registration', generation: 'first' }
  let preflights = 0
  const authentication = { binding: async () => current, preflight: async () => { preflights++ } }
  let h = host({ authentication, savedMapping: {
    storedId: 'stored', fingerprint: 'unknown-history', pending: true, checkpoint,
  } })
  try {
    assert.deepEqual(await h.runtime.discard(), { discarded: true })
    const discarded = structuredClone(h.mapping())
    assert.deepEqual(discarded.accountIdentity, identity, 'discard must not restore the pre-admission snapshot')
    assert.equal(discarded.storedId, 'stored')
    assert.equal(discarded.pending, false)
    assert.equal('checkpoint' in discarded, false)
    assert.deepEqual(discarded.abandoned.checkpoint, checkpoint)
    assert.equal(discarded.abandoned.reason, 'abandoned by user')
    assert.equal(typeof discarded.abandoned.at, 'number')
    assert.equal(discarded.fingerprint, historyFingerprint({ messages: [] }))
    h.runtime.dispose()
    current = { ...current, subject: 'private-subject-B', generation: 'second' }
    h = host({ authentication, savedMapping: discarded })
    const beforePreflights = preflights
    for (const run of [() => h.runtime.runCommand('status', ''),
      () => h.runtime.submit({ content: [{ type: 'text', text: 'private input' }] })]) {
      await assert.rejects(run(), error => {
        assert.equal(error.code, 'auth/account-changed')
        assert.equal(error.message, 'The signed-in account changed. Start an explicit new session to continue.')
        const output = JSON.stringify({ ...error, message: error.message, stack: error.stack })
        for (const secret of [identity.clientId, identity.subject, current.subject, current.registrationId, '/work']) assert.equal(output.includes(secret), false)
        return true
      })
    }
    assert.equal(preflights, beforePreflights)
    assert.deepEqual(h.requests, [], 'no slash.exec or prompt.submit, nor native preparation')
    assert.deepEqual(h.lifecycle, [])
    assert.deepEqual(h.events, [])
    assert.deepEqual(h.writes, [])
    assert.deepEqual(h.mapping(), discarded)
  } finally { h.runtime.dispose() }
})

for (const queuedPin of [false, true]) test(`Hermes model switch preserves a pin acquired by overlapping settings admission (${queuedPin ? 'queued persistence' : 'completed persistence'})`, async () => {
  const identity = { clientId: 'private-client-A', subject: 'private-subject-A' }
  const apiRoute = { provider: 'api-key', model: 'original', reasoningEffort: 'off' }
  const managedRoute = { provider: 'openai', model: 'managed', reasoningEffort: 'off' }
  let current = { ...identity, registrationId: 'private-registration', generation: 'first' }
  let preflights = 0
  const authentication = { binding: async () => current, preflight: async () => { preflights++ } }
  const managedAuthentication = route => route?.provider === 'openai'
  const parked = Promise.withResolvers(), resume = Promise.withResolvers()
  let held = false, pinHeld = false
  const pinQueued = Promise.withResolvers(), releasePin = Promise.withResolvers(), fingerprintQueued = Promise.withResolvers()
  let settingsRead
  let h = host({ modelRoute: apiRoute, info: apiRoute, authentication, managedAuthentication,
    beforeCommit: async value => {
      if (queuedPin && value.accountIdentity && !pinHeld) {
        pinHeld = true
        pinQueued.resolve()
        await releasePin.promise
      }
    },
    onWriteQueued: () => { if (pinHeld) fingerprintQueued.resolve() },
    onHistory: async view => {
      if (!held && view.modelRoute.provider === 'openai') {
        held = true
        parked.resolve()
        await resume.promise
      }
    },
  })
  let switching
  try {
    switching = h.runtime.setModel({ ...managedRoute, efforts: ['off'] })
    await Promise.race([parked.promise, switching.then(() => assert.fail('switch must park after publishing its managed route'))])
    assert.equal(preflights, 0, 'initial API-key startup is not a managed admission')
    assert.equal(h.mapping().accountIdentity, undefined)
    settingsRead = h.runtime.readSettings()
    if (queuedPin) {
      await pinQueued.promise
      assert.equal(h.mapping().accountIdentity, undefined, 'pin is queued but not yet committed')
      resume.resolve()
      await Promise.race([fingerprintQueued.promise, switching.then(() => assert.fail('switch must queue its fingerprint write'))])
      releasePin.resolve()
    }
    await settingsRead
    assert(preflights > 0, 'overlapping readSettings performs managed admission')
    assert.deepEqual(h.mapping().accountIdentity, identity)
    resume.resolve()
    assert.deepEqual(await switching, managedRoute)
    assert.deepEqual(h.mapping().accountIdentity, identity, 'final model-switch write must preserve the concurrent TOFU pin')
    const savedMapping = structuredClone(h.mapping())
    assert.equal(savedMapping.storedId, 'stored')
    h.runtime.dispose()
    current = { ...current, subject: 'private-subject-B', generation: 'second' }
    h = host({ modelRoute: managedRoute, authentication, managedAuthentication, savedMapping })
    const beforePreflights = preflights
    for (const run of [() => h.runtime.runCommand('status', ''),
      () => h.runtime.submit({ content: [{ type: 'text', text: 'private input' }] })]) {
      await assert.rejects(run(), error => {
        assert.equal(error.code, 'auth/account-changed')
        assert.equal(error.message, 'The signed-in account changed. Start an explicit new session to continue.')
        const output = JSON.stringify({ ...error, message: error.message, stack: error.stack })
        for (const secret of [identity.clientId, identity.subject, current.subject, current.registrationId, '/work']) assert.equal(output.includes(secret), false)
        return true
      })
    }
    assert.equal(preflights, beforePreflights)
    assert.deepEqual(h.requests, [], 'no slash.exec, prompt.submit or native preparation')
    assert.deepEqual(h.lifecycle, [])
    assert.deepEqual(h.events, [])
    assert.deepEqual(h.writes, [])
    assert.deepEqual(h.mapping(), savedMapping)
  } finally {
    resume.resolve()
    releasePin.resolve()
    await settingsRead?.catch(() => {})
    await switching?.catch(() => {})
    h.runtime.dispose()
  }
})

// Direct runtime admissions must not depend on the Agent's composer gate.
for (const warm of [false, true]) for (const operation of ['compact', 'runCommand', 'setModel', 'setReasoning']) {
  test(`hermes pending hold refuses ${operation} before native requests (${warm ? 'warm' : 'cold'})`, async t => {
    const calls = []
    const holdGate = async name => { calls.push(name); return admissionHoldMessage({ hermes: 'credential' }, name) }
    const h = host({ holdGate, efforts: ['off'], modelRoute: { model: 'original', provider: 'p', reasoningEffort: 'off' },
      info: { model: 'original', provider: 'p', reasoning_effort: 'off' } })
    t.after(() => h.runtime.dispose())
    if (warm) { await h.runtime.readSettings() }
    const before = structuredClone(h.requests)
    const result = await (operation === 'runCommand' ? h.runtime.runCommand('status', '')
      : operation === 'setModel' ? h.runtime.setModel({ model: 'other', provider: 'p', efforts: ['off'], reasoningEffort: 'off' })
      : operation === 'setReasoning' ? h.runtime.setReasoning('off') : h.runtime.compact()).catch(error => error)
    assert.deepEqual(h.requests, before, 'no inference, configuration write, or startup request while held')
    assert.equal(result.message, admissionHoldMessage({ hermes: 'credential' }, 'hermes').message)
    assert.deepEqual(calls, ['hermes'])
  })
}

for (const legacy of [false, true]) test(`hermes auxiliary admissions work with ${legacy ? 'undefined holdGate' : 'no hold'}`, async t => {
  const calls = []
  const holdGate = legacy ? undefined : async name => { calls.push(name) }
  const h = host({ holdGate, efforts: ['off'], modelRoute: { model: 'original', provider: 'p', reasoningEffort: 'off' },
    info: { model: 'original', provider: 'p', reasoning_effort: 'off' } })
  t.after(() => h.runtime.dispose())
  assert.equal((await h.runtime.compact()).compacted, true)
  await h.runtime.runCommand('status', '')
  assert.equal((await h.runtime.setModel({ model: 'other', provider: 'p', efforts: ['off'], reasoningEffort: 'off' })).model, 'other')
  assert.deepEqual(await h.runtime.setReasoning('off'), { reasoningEffort: 'off' })
  const methods = h.requests.map(({ method }) => method)
  for (const method of Object.values({ compact: 'session.compress', runCommand: 'slash.exec', setModel: 'config.set', setReasoning: 'config.set' })) assert.ok(methods.includes(method), method)
  assert.deepEqual(calls, legacy ? [] : Array(4).fill('hermes'))
})

test('hermes pending hold leaves settings, command catalog and discard available', async t => {
  const calls = []
  const holdGate = async name => { calls.push(name); return admissionHoldMessage({ hermes: 'credential' }, name) }
  const h = host({ holdGate, efforts: ['off'], modelRoute: { model: 'original', provider: 'p', reasoningEffort: 'off' },
    info: { model: 'original', provider: 'p', reasoning_effort: 'off' } })
  t.after(() => h.runtime.dispose())
  await h.runtime.readSettings()
  assert.equal((await h.runtime.readSettings()).status, 'ready')
  assert.ok((await h.runtime.listCommands()).length > 0)
  h.mapping().pending = true
  assert.equal((await h.runtime.readSettings()).recoveryRequired, true)
  assert.deepEqual(await h.runtime.discard(), { discarded: true })
  assert.equal((await h.runtime.readSettings()).status, 'ready')
  assert.deepEqual(calls, [], 'inspection and recovery must not consult the pending hold')
  const methods = h.requests.map(({ method }) => method)
  assert.equal(methods.some(method => ['session.compress', 'slash.exec', 'prompt.submit'].includes(method)), false)
})

for (const unreadable of [false, true]) test(`hermes direct submit refuses ${unreadable ? 'unreadable pending state' : 'a credential hold'} as not dispatched`, async t => {
  const calls = []
  const hold = admissionHoldMessage({ hermes: 'credential' }, 'hermes')
  const failure = new Error('Pending state is unavailable')
  const holdGate = async name => { calls.push(name); if (unreadable) throw failure; return hold }
  const h = host({ holdGate })
  t.after(() => h.runtime.dispose())
  await assert.rejects(h.runtime.submit({ content: [{ type: 'text', text: 'hello' }] }), error => {
    assert.equal(error.message, unreadable ? failure.message : hold.message)
    assert.equal(error.notDispatched, true)
    return true
  })
  assert.deepEqual(h.requests, [])
  assert.deepEqual(calls, ['hermes'])
})

for (const op of ['setModel', 'setReasoning', 'compact', 'runCommand']) test(`apply lease: direct Hermes ${op} ${op === 'runCommand' ? 'protects' : 'does not lease'} the async hold check`, async t => {
  const f = await applyFixture(t); f.release()
  const barrier = Promise.withResolvers()
  const h = host({ applyEngine: f.engine, holdGate: () => barrier.promise, modelRoute: { model: 'old', provider: 'river' },
    efforts: ['off'], info: { model: 'old', provider: 'river' } })
  t.after(() => h.runtime.dispose())
  const operation = h.runtime[op](op === 'setModel' ? { model: 'new', provider: 'river' } : op === 'setReasoning' ? 'off' : 'status')
  const apply = await f.engine.requestApply()
  barrier.resolve(); await operation
  assert.equal(apply.ok, op !== 'runCommand'); assert.equal(f.restarts(), op === 'runCommand' ? 0 : 1)
  assert.equal((await f.engine.requestApply()).ok, true)
})

test('apply lease: cold Hermes settings return status without reconnecting; catalog waits', async t => {
  const f = await applyFixture(t)
  const h = host({ applyEngine: f.engine, info: { model: 'fixture' } })
  t.after(() => h.runtime.dispose())
  const apply = f.engine.requestApply(); await f.entered
  const status = await h.runtime.readSettings()
  const catalog = h.runtime.listCommands()
  await new Promise(setImmediate)
  const beforeRelease = [...h.lifecycle]
  f.release(); await apply
  assert.ok((await catalog).length)
  assert.deepEqual(beforeRelease, [])
  assert.equal(status.status, 'not-started')
})

test('apply lease: Hermes discard waits and excludes another apply until rebaseline commits', async t => {
  const f = await applyFixture(t)
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const h = host({ applyEngine: f.engine, savedMapping: { storedId: 'stored', pending: true },
    beforeCommit: async () => { entered.resolve(); await release.promise } })
  t.after(() => h.runtime.dispose())
  await h.runtime.start()
  const apply = f.engine.requestApply(); await f.entered
  const discard = h.runtime.discard()
  await new Promise(setImmediate)
  const beforeRelease = [...h.requests]
  f.release(); assert.equal((await apply).ok, true)
  await entered.promise
  const duringCommit = await f.engine.requestApply()
  release.resolve(); assert.deepEqual(await discard, { discarded: true })
  assert.deepEqual(beforeRelease, [])
  assert.equal(duringCommit.ok, false)
  assert.equal(f.restarts(), 1)
  assert.equal((await f.engine.requestApply()).ok, true)
})

test('apply lease: aborted Hermes startup before a client exists cannot leak active work', async t => {
  const f = await applyFixture(t); f.release()
  const entered = Promise.withResolvers(), abort = new AbortController()
  const h = host({ applyEngine: f.engine, saved: false, authentication: {
    binding: async () => ({}), preflight: ({ signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }); entered.resolve()
    }),
  } })
  t.after(() => h.runtime.dispose())
  const start = h.runtime.start(abort.signal)
  await entered.promise
  const apply = await f.engine.requestApply()
  abort.abort(); await assert.rejects(start, { name: 'AbortError' })
  assert.deepEqual(h.lifecycle, [])
  assert.equal(apply.ok, false)
  assert.equal((await f.engine.requestApply()).ok, true)
})

for (const op of ['readSettings', 'listCommands']) test(`warm Hermes ${op} neither vetoes nor waits for apply`, async t => {
  const f = await applyFixture(t)
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  let pause = false
  const h = host({ applyEngine: f.engine, saved: false, info: { model: 'warm' }, authentication: {
    binding: async () => ({}), preflight: async () => { if (pause) { entered.resolve(); await release.promise } },
  } })
  t.after(() => h.runtime.dispose())
  await h.runtime.listCommands()
  pause = true
  const inspection = h.runtime[op]()
  await entered.promise
  const apply = f.engine.requestApply()
  // If inspection vetoes apply there will be no prepare signal.
  const preparing = await Promise.race([apply.then(() => false), f.entered.then(() => true)])
  release.resolve(); await inspection
  const duringApply = await h.runtime[op]()
  f.release()
  assert.equal((await apply).ok, true)
  assert.equal(preparing, true)
  assert.ok(op === 'readSettings' ? duringApply.status === 'ready' : duringApply.length)
  assert.deepEqual(h.lifecycle, ['startBackend', 'connectGateway'])
})


test('Hermes consumes its inherited exemption only after discard commits', async t => {
  const inheritedPending = new Set(['view'])
  let failCommit = true
  const h = host({ inheritedPending, savedMapping: { storedId: 'stored', pending: true }, beforeCommit: () => {
    if (failCommit) throw new Error('commit failed')
  } })
  t.after(() => h.runtime.dispose())
  await assert.rejects(h.runtime.discard(), /commit failed/)
  assert.equal(h.mapping().pending, true)
  assert.equal(inheritedPending.has('view'), true)
  failCommit = false
  assert.deepEqual(await h.runtime.discard(), { discarded: true })
  assert.equal(h.mapping().pending, false)
  assert.equal(inheritedPending.has('view'), false)
})
