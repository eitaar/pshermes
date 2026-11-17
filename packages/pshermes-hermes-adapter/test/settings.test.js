import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRuntime } from '../src/runtime.js'
import { historyFingerprint } from '../src/mapping.js'

function host({ saved = true, info = {}, authentication } = {}) {
  const listeners = new Set()
  const requests = []
  const history = { count: 0, messages: [] }
  let closed = false
  const runtime = createRuntime({
    sessions: { get: () => ({ header: { cwd: '/work' } }) },
    sessionQuery: { readSession: async () => ({ events: [] }) },
    logger: () => ({ info() {}, error() {} }),
  }, { sessionId: 'view' }, {
    authentication,
    startBackend: async () => ({ port: 1, stop() {} }),
    connectGateway: async () => ({
      get closed() { return closed }, close() { closed = true },
      onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn) },
      async advertiseServerRequests() { return [] },
      onServerRequest() { return () => {} },
      respond() {},
      respondError() {},
      async request(method, params) {
        requests.push({ method, params })
        if (method === 'session.resume') return { session_id: 'native', stored_session_id: 'stored', info }
        if (method === 'session.history') return history
        throw new Error(`Settings must not invoke ${method}`)
      },
    }),
    mappings: { get: () => saved ? { storedId: 'stored', fingerprint: historyFingerprint(history), pending: false } : undefined },
  }, () => {})
  return { runtime, requests,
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
