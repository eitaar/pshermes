import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInbox } from '../src/inbox.js'

const message = text => ({ id: 'm-' + text, role: 'user', source: { kind: 'user', rpcId: 'rpc-' + text },
  content: [{ type: 'text', text }] })

// An independent copy of dsh's inbox projection fold: the tests assert the event
// stream, not this module's own reader.
function durable() {
  const events = []
  const state = { 'next-turn': [], 'next-step': [] }
  const session = { append(type, data) {
    assert.equal(type, 'agent/inbox/spliced')
    events.push(structuredClone(data))
    state[data.target] = state[data.target].toSpliced(data.start, data.removedCount ?? 0, ...data.inserted)
    return { data }
  } }
  const inbox = createInbox({ session, read: () => state['next-turn'], label: 'Hermes' })
  return { inbox, events, state }
}

test('appending a queued message is one durable splice the projection folds', () => {
  const { inbox, events, state } = durable()
  inbox.append('next-turn', message('first'))
  inbox.append('next-turn', message('second'))
  assert.deepEqual(events, [
    { target: 'next-turn', start: 0, inserted: [message('first')] },
    { target: 'next-turn', start: 1, inserted: [message('second')] },
  ])
  assert.deepEqual(state['next-turn'].map(m => m.id), ['m-first', 'm-second'])
  assert.deepEqual(inbox.nextTurn.map(m => m.id), ['m-first', 'm-second'])
  assert.deepEqual(inbox.nextStep, [])
})

test('a claim removes the head without an outcome, and a user removal records canceled', () => {
  const { inbox, events } = durable()
  inbox.append('next-turn', message('first'))
  inbox.append('next-turn', message('second'))
  assert.deepEqual(inbox.claim(), message('first'))
  assert.deepEqual(events.at(-1), { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
  assert.equal(events.at(-1).outcome, undefined, 'a claimed message is not a user cancellation')
  assert.deepEqual(inbox.claim(), message('second'))
  assert.equal(events.at(-1).outcome, undefined, 'a claimed message is not a user cancellation')
  assert.equal(inbox.claim(), undefined, 'an empty queue claims nothing')
  inbox.append('next-turn', message('third'))
  inbox.remove('m-third')
  assert.deepEqual(events.at(-1), { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' })
  assert.deepEqual(inbox.nextTurn, [])
})

test('replacing keeps identity and refuses an item that is no longer pending', () => {
  const { inbox } = durable()
  inbox.append('next-turn', message('first'))
  inbox.replace('m-first', { ...message('first'), content: [{ type: 'text', text: 'edited' }] })
  assert.deepEqual(inbox.nextTurn, [{ ...message('first'), content: [{ type: 'text', text: 'edited' }] }])
  inbox.claim()
  assert.throws(() => inbox.replace('m-first', message('first')), /Hermes Agent has no queued message m-first/)
  assert.throws(() => inbox.remove('m-first'), /Hermes Agent has no queued message m-first/)
})

test('a duplicate id is refused before any event is written', () => {
  const { inbox, events } = durable()
  inbox.append('next-turn', message('first'))
  const before = events.length
  assert.throws(() => inbox.append('next-turn', message('first')), /"m-first" is already pending/)
  assert.equal(events.length, before)
})

test('clear cancels every pending message and splice normalizes its range', () => {
  const { inbox, events } = durable()
  inbox.append('next-turn', message('first'))
  inbox.append('next-turn', message('second'))
  assert.deepEqual(inbox.splice('next-turn', -1, 9, [message('third')]).map(m => m.id), ['m-second'])
  assert.deepEqual(inbox.nextTurn.map(m => m.id), ['m-first', 'm-third'])
  inbox.clear()
  assert.deepEqual(inbox.nextTurn, [])
  assert.equal(events.at(-1).outcome, 'canceled')
})
