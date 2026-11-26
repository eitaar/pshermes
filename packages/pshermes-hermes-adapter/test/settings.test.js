import { applyFixture } from '../fixtures/apply-lease.mjs'
import { queuedMappings } from '../fixtures/queued-mappings.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRuntime } from '../src/runtime.js'
import { historyFingerprint } from '../src/mapping.js'
import { admissionHoldMessage } from '../src/pending-holds.js'

function host({ saved = true, info = {}, savedMapping,
  modelRoute, onHistory, beforeCommit, onWriteQueued, holdGate, applyEngine, inheritedPending, efforts } = {}) {
  const listeners = new Set()
  const requests = []
  const history = { count: 0, messages: [] }
  const lifecycle = [], events = [], writes = []
  let mapping = savedMapping ?? (saved ? { storedId: 'stored', fingerprint: historyFingerprint(history), pending: false,
    } : undefined)
  let closed = false
  let nativeModel = modelRoute?.model
  let view = { cwd: '/work', modelRoute }
  const runtime = createRuntime({
    sessions: { get: () => ({ header: { cwd: '/work' }, append: (...args) => events.push(args) }), flush: async () => {} },
    sessionQuery: { readSession: async () => ({ events: [] }) },
    logger: () => ({ info() {}, error() {} }),
  }, { sessionId: 'view', modelRoute, efforts }, {
    holdGate, applyEngine, inheritedPending,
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
    const call = { runCommand: () => h.runtime.runCommand('status', ''),
      setModel: () => h.runtime.setModel({ model: 'other', provider: 'p', efforts: ['off'], reasoningEffort: 'off' }),
      setReasoning: () => h.runtime.setReasoning('off'), compact: () => h.runtime.compact() }
    const result = await call[operation]().catch(caught => caught)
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
  const argument = { setModel: { model: 'new', provider: 'river' }, setReasoning: 'off' }[op] ?? 'status'
  const operation = h.runtime[op](argument)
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
