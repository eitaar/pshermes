import { queuedMappings } from '../fixtures/queued-mappings.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRuntime } from '../src/runtime.js'
import { historyFingerprint } from '../src/mapping.js'

function host({ saved = true, info = {}, savedMapping,
  modelRoute, onHistory, beforeCommit, onWriteQueued, applyEngine, inheritedPending, efforts } = {}) {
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
    applyEngine, inheritedPending,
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
