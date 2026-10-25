import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createPiChanges} from '../src/pi-changes-service.js'

const write = {path: '/w/a.txt', before: 'a\n', after: 'b\n'}
const fakeSession = (id = 'session-pi-1', cwd = '/w') => {
  const events = []
  return {id, header: {cwd}, events,
    append(type, data) { const event = {seq: events.length + 1, type, data}; events.push(event); return event }}
}
const fakeStore = () => {
  const rows = new Map()
  const writes = []
  return {rows, writes,
    readTurn: (id, seq) => rows.get(`${id}:${seq}`),
    putTurn: async (id, seq, changes) => { writes.push(['put', `${id}:${seq}`]); rows.set(`${id}:${seq}`, changes) },
    forget: async id => { for (const key of [...rows.keys()]) if (key.startsWith(`${id}:`)) rows.delete(key) }}
}
const fakeNative = {summary: (id, seq) => id === 'session-native' ? {turn: seq, native: true} : undefined,
  diff: async id => id === 'session-native' ? {kind: 'binary', path: 'x', display: 'x'} : undefined}

test('an internally empty turn is never announced and stores nothing', async () => {
  const store = fakeStore()
  const changes = createPiChanges({store, native: fakeNative})
  const session = fakeSession()
  assert.equal(await changes.recordTurn({session, turn: 1, records: []}), false)
  assert.equal(session.events.length, 0)
  assert.deepEqual(store.writes, [])
})

test('evidence is stored before the event is appended and served by sequence', async () => {
  const store = fakeStore()
  const changes = createPiChanges({store, native: fakeNative})
  const session = fakeSession('session-pi-2')
  assert.equal(await changes.recordTurn({session, turn: 4, records: [write]}), true)
  assert.deepEqual(store.writes, [['put', 'session-pi-2:1']])
  assert.deepEqual(session.events.map(event => event.type), ['workspace/changes'])
  assert.deepEqual(session.events[0].data, {turn: 4})
  assert.equal(changes.summary('session-pi-2', 1).files[0].path, 'a.txt')
  assert.equal((await changes.diff('session-pi-2', 1, 0)).kind, 'text')
})

test('a reverted turn announces zero files and stores nothing', async () => {
  const store = fakeStore()
  const changes = createPiChanges({store, native: fakeNative})
  const session = fakeSession()
  const records = [write, {path: '/w/a.txt', before: 'b\n', after: 'a\n'}]
  assert.equal(await changes.recordTurn({session, turn: 2, records}), false)
  assert.equal(session.events.length, 0)
  assert.deepEqual(store.writes, [])
})

test('a store failure appends no event and leaves the turn usable', async () => {
  const store = fakeStore()
  store.putTurn = async () => { throw new Error('disk full') }
  const changes = createPiChanges({store, native: fakeNative})
  const session = fakeSession()
  assert.equal(await changes.recordTurn({session, turn: 3, records: [write]}), false)
  assert.equal(session.events.some(event => event.type === 'workspace/changes'), false)
})

test('other sessions keep delegating to the native observer', async () => {
  const changes = createPiChanges({store: fakeStore(), native: fakeNative})
  assert.deepEqual(changes.summary('session-native', 2), {turn: 2, native: true})
  assert.deepEqual(await changes.diff('session-native', 2, 0), {kind: 'binary', path: 'x', display: 'x'})
  assert.equal(changes.summary('session-pi-9', 1), undefined)
  await assert.rejects(changes.diff('session-pi-9', 1, 0, AbortSignal.abort()), {name: 'AbortError'})
})

