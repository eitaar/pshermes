import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../src/index.js'

const sessionId = 'session-pshermes-poc'

function host({ text = 'hello', agent = undefined, live = true } = {}) {
  const events = []
  const session = live
    ? { id: sessionId, append(type, data, options) { events.push({ type, data, ...options }) } }
    : undefined
  const listeners = []
  const ctx = {
    agents: { get: () => agent },
    sessions: { get: id => id === sessionId ? session : undefined, flush: async () => {} },
    sessionQuery: { readSession: async () => ({ events: [...events] }) },
    on: (_event, listener) => { listeners.push(listener) },
  }
  const attempt = { sessionId, request: { sessionId, requestId: 'rpc-1', content: [{ type: 'text', text }] } }
  ctx.on('pshermes/prompt', () => {})
  apply(ctx, { sessionId })
  return { ctx, events, listeners: listeners.slice(1), attempt }
}

test('claims its session, stores the exchange and reports handled', async () => {
  const { events, listeners, attempt } = host({ text: 'こんにちは' })
  await listeners[0](attempt)
  assert.equal(attempt.handled, true)
  assert.deepEqual(attempt.result, { accepted: true })
  assert.equal(events.find(e => e.type === 'user/message').data.content[0].text, 'こんにちは')
  assert.equal(events.find(e => e.type === 'assistant/message').data.message.content[0].text,
    'PoC echo (no LLM): こんにちは')
  assert.equal(events.at(-1).type, 'turn/end')
})

test('ignores another session entirely', async () => {
  const { listeners, attempt } = host()
  attempt.sessionId = 'session-other'
  await listeners[0](attempt)
  assert.equal(attempt.handled, undefined)
})

test('refuses a session that has a native Agent', async () => {
  const { listeners, attempt } = host({ agent: { id: sessionId } })
  await assert.rejects(listeners[0](attempt), /native Agent/)
  assert.equal(attempt.handled, undefined)
})

test('refuses when its session is not live', async () => {
  const { listeners, attempt } = host({ live: false })
  await assert.rejects(listeners[0](attempt), /not live/)
})

test('refuses an empty draft without writing events', async () => {
  const { events, listeners, attempt } = host({ text: '   ' })
  await assert.rejects(listeners[0](attempt), /non-whitespace/)
  assert.deepEqual(events, [])
})
