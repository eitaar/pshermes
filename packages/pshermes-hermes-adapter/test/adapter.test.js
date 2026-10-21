import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install } from '../src/index.js'

const sessionId = 'session-pshermes-poc'

function harness({ reply = 'hello from hermes', submitError = null, nativeAgent = undefined } = {}) {
  const events = []
  const requests = []
  const listeners = []
  let onEvent
  const session = {
    id: sessionId,
    append(type, data, options) {
      const event = { type, data, seq: events.length, ...options }
      events.push(event)
      return event
    },
  }
  const gateway = {
    onEvent(listener) { onEvent = listener },
    close() {},
    async request(method, params) {
      requests.push({ method, params })
      if (method === 'session.create') return { session_id: 'native-1' }
      if (method !== 'prompt.submit') throw new Error(`unexpected ${method}`)
      if (submitError !== null) throw new Error(submitError)
      setImmediate(() => {
        onEvent('message.delta', { text: reply.slice(0, 4) })
        onEvent('message.delta', { text: reply.slice(4) })
        onEvent('message.complete', { text: reply })
      })
      return { status: 'streaming' }
    },
  }
  const ctx = {
    logger: () => ({ info() {}, error() {} }),
    agents: { get: () => nativeAgent },
    sessions: { get: id => id === sessionId ? session : undefined, flush: async () => {} },
    sessionQuery: { readSession: async () => ({ events: [...events] }) },
    on: (_event, listener) => { listeners.push(listener) },
    effect: () => {},
  }
  install(ctx, { sessionId }, {
    startBackend: async () => ({ port: 1, stop() {} }),
    connectGateway: async () => gateway,
  })
  return { events, requests, listeners, ctx }
}

const attemptFor = text => ({
  sessionId,
  request: { sessionId, requestId: 'rpc-1', content: [{ type: 'text', text }] },
})

test('forwards the turn to Hermes and records its reply', async () => {
  const { events, requests, listeners } = harness({ reply: 'hermes says hi' })
  const attempt = attemptFor('こんにちは')
  await listeners[0](attempt)
  assert.equal(attempt.handled, true)
  assert.deepEqual(requests.map(r => r.method), ['session.create', 'prompt.submit'])
  assert.equal(requests[1].params.session_id, 'native-1')
  assert.equal(requests[1].params.text, 'こんにちは')
  const assistant = events.filter(e => e.type === 'assistant/message').at(-1)
  assert.equal(assistant.data.message.content[0].text, 'hermes says hi')
  assert.equal(assistant.data.message.source.provider, 'hermes')
  assert.equal(events.at(-1).type, 'turn/end')
})

test('reuses one Hermes session across turns', async () => {
  const { requests, listeners } = harness()
  await listeners[0](attemptFor('one'))
  await listeners[0](attemptFor('two'))
  assert.equal(requests.filter(r => r.method === 'session.create').length, 1)
  assert.equal(requests.filter(r => r.method === 'prompt.submit').length, 2)
})

test('a Hermes failure leaves the submission unhandled and writes nothing', async () => {
  const { events, listeners } = harness({ submitError: 'gateway down' })
  const attempt = attemptFor('boom')
  await assert.rejects(listeners[0](attempt), /gateway down/)
  assert.equal(attempt.handled, undefined)
  assert.deepEqual(events, [])
})

test('another session is ignored', async () => {
  const { listeners } = harness()
  const attempt = attemptFor('x')
  attempt.sessionId = 'session-other'
  await listeners[0](attempt)
  assert.equal(attempt.handled, undefined)
})

test('a native Agent on the target session is refused', async () => {
  const { listeners } = harness({ nativeAgent: { id: sessionId } })
  await assert.rejects(listeners[0](attemptFor('x')), /native Agent/)
})
