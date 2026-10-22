import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { apply, parts, sessionId } from '../fixtures/stream.mjs'

function host({ agent, live = true } = {}) {
  const events = []
  const frames = []
  const cleanup = []
  let submit
  const session = { id: sessionId, append(type, data, options) {
    const event = { seq: events.length, type, data, ...options }
    events.push(event)
    return event
  } }
  const ctx = {
    agents: { get: () => agent },
    sessions: { get: () => live ? session : undefined, flush: async () => {} },
    sessionQuery: { readSession: async () => ({ events: [...events] }) },
    effect: fn => { cleanup.push(fn()) },
    on: (name, listener) => { assert.equal(name, 'pshermes/prompt'); submit = listener },
    emit(subject, name, payload) {
      assert.equal(name, 'agent/assistant-stream')
      assert.equal(subject.session, session)
      assert.equal(payload.agent, subject)
      frames.push(payload.frame)
    },
  }
  apply(ctx)
  const attempt = { sessionId, request: { requestId: 'rpc-dummy', content: [{ type: 'text', text: 'stream please' }] } }
  return { events, frames, cleanup, submit, attempt }
}

async function finish(t) {
  for (const _part of parts) {
    t.mock.timers.tick(700)
    await setImmediate()
  }
}

test('publishes partial chunks before one durable reply, then settles without replacement', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { events, frames, submit, attempt } = host()
  const pending = submit(attempt)
  await setImmediate()
  assert.equal(frames[0].type, 'start')
  for (const [i, part] of parts.entries()) {
    assert.equal(events.some(e => e.type === 'assistant/message'), false)
    const texts = frames.filter(f => f.chunk?.type === 'text-delta').map(f => f.chunk.text)
    assert.deepEqual(texts, parts.slice(0, i + 1))
    assert.equal(texts.at(-1), part)
    t.mock.timers.tick(700)
    await setImmediate()
  }
  await pending
  const reply = events.find(e => e.type === 'assistant/message')
  assert.equal(events.filter(e => e.type === 'assistant/message').length, 1)
  assert.equal(reply.data.message.content[0].text, parts.join(''))
  assert.equal(reply.data.message.source.provider, 'pshermes-poc')
  const chunks = frames.filter(f => f.type === 'chunk')
  assert.deepEqual(chunks.map(f => f.index), chunks.map((_, i) => i))
  assert.deepEqual(reply.data.stream, chunks.map(({ time, chunk }) => ({ type: 'chunk', time, chunk })))
  assert.deepEqual(frames.map(f => f.revision), frames.map((_, i) => i + 1))
  assert.equal(frames.at(-1).outcome.seq, reply.seq)
  assert.equal(events.at(-1).data.reason.kind, 'completed')
  assert.equal(attempt.handled, true)
  assert.equal(events.some(e => typeof e.surfaceOp === 'object'), false)

  const next = submit({ ...attempt })
  await setImmediate()
  await finish(t)
  await next
  assert.deepEqual(events.filter(e => e.type === 'turn/start').map(e => e.data.turn), [1, 2])
  assert.deepEqual(frames.map(f => f.revision), frames.map((_, i) => i + 1))
})

test('cancellation settles the partial attempt, closes its turn and releases the busy guard', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { events, frames, cleanup, submit, attempt } = host()
  const controller = new AbortController()
  const pending = submit({ ...attempt, signal: controller.signal })
  const rejected = assert.rejects(pending, /abort/i)
  await setImmediate()
  await assert.rejects(submit(attempt), /already running/)
  controller.abort()
  await rejected
  assert.equal(events.at(-1).data.reason.kind, 'error')
  assert.equal(frames.at(-1).outcome.eventType, 'assistant/attempt')
  assert.equal(events.some(e => e.type === 'assistant/message'), false)
  const next = submit(attempt)
  await setImmediate()
  await finish(t)
  await next
  assert.equal(events.at(-1).data.reason.kind, 'completed')
  cleanup.forEach(dispose => dispose())
  await assert.rejects(submit(attempt), /abort/i)
})

test('ignores ordinary sessions and refuses native Agents, missing sessions and empty prompts', async () => {
  const h = host()
  await h.submit({ ...h.attempt, sessionId: 'ordinary-session' })
  assert.deepEqual(h.events, [])
  assert.deepEqual(h.frames, [])
  for (const [options, pattern] of [[{ agent: {} }, /native Agent/], [{ live: false }, /not live/]]) {
    const fixture = host(options)
    await assert.rejects(fixture.submit(fixture.attempt), pattern)
    assert.deepEqual(fixture.frames, [])
  }
  h.attempt.request.content[0].text = ' '
  await assert.rejects(h.submit(h.attempt), /non-whitespace/)
  assert.deepEqual(h.events, [])
})
