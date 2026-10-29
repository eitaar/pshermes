import assert from 'node:assert/strict'
import {test} from 'node:test'
import {openChangeStore} from '../src/pi-changes-store.js'

// The schema helpers come from the installed Host SDK, as in mapping.test.js.
if (process.env.PSHERMES_DSH_ENTRY) process.argv[1] = process.env.PSHERMES_DSH_ENTRY
const skip = !process.env.PSHERMES_DSH_ENTRY ? 'set PSHERMES_DSH_ENTRY' : false

const fake = () => {
  const tables = new Map()
  const backend = {async open(spec) {
    for (const name of Object.keys(spec.tables)) if (!tables.has(name)) tables.set(name, new Map())
    return {table: name => ({get: key => tables.get(name).get(key),
      put: async (key, value) => { tables.get(name).set(key, value) },
      entries: () => tables.get(name).entries(),
      delete: async key => { tables.get(name).delete(key) }}),
    close() {}}
  }}
  return backend
}

const changes = {summary: {turn: 3, cwd: '/w', files: [{path: 'a.txt', display: 'a.txt', added: 1, deleted: 1}], total: 1, added: 1, deleted: 1},
  diffs: [{kind: 'text', path: 'a.txt', display: 'a.txt', before: true, after: true, coarse: false,
    hunks: [{oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b']}]}]}

test('a turn is stored before it is announced and survives a store reopen', {skip}, async () => {
  const ctx = {storageDomain: fake()}
  const store = await openChangeStore(ctx)
  await store.putTurn('session-pi-1', 7, changes)
  assert.deepEqual(store.readTurn('session-pi-1', 7), changes)
  const reopened = await openChangeStore(ctx)
  assert.deepEqual(reopened.readTurn('session-pi-1', 7), changes)
  await store.forget('session-pi-1')
  assert.equal(reopened.readTurn('session-pi-1', 7), undefined)
})

test('oversized and malformed evidence is refused instead of truncated', {skip}, async () => {
  const store = await openChangeStore({storageDomain: fake()})
  const huge = {summary: changes.summary, diffs: [{...changes.diffs[0], hunks: [{oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-x'.repeat(9_000_000)]}]}]}
  // Either the per-side schema or the whole-record byte cap must refuse it.
  await assert.rejects(store.putTurn('s', 1, huge))
  await assert.rejects(store.putTurn('s', 2, {summary: {turn: 2}}))
  assert.equal(store.readTurn('s', 2), undefined, 'a refused turn is never half-stored')
})

test('partial applied-change evidence keeps its outcome across reopen', {skip}, async () => {
  const ctx = {storageDomain: fake()}
  const store = await openChangeStore(ctx)
  const partial = {...changes, diffs: [{...changes.diffs[0], partial: true}], coverage: [{path: 'big.txt', reason: 'size-limit'}]}
  await store.putTurn('partial', 4, partial)
  const reopened = await openChangeStore(ctx)
  assert.equal(reopened.readTurn('partial', 4).diffs[0].partial, true)
  assert.deepEqual(reopened.readTurn('partial', 4).coverage, [{path: 'big.txt', reason: 'size-limit'}])
})

test('one session turn does not collide with another', {skip}, async () => {
  const store = await openChangeStore({storageDomain: fake()})
  await store.putTurn('a', 1, changes)
  assert.equal(store.readTurn('a', 1)?.summary.total, 1)
  assert.equal(store.readTurn('a:1', 1), undefined, 'a colon in the session id must not merge keys')
  assert.equal(store.readTurn('a', 11), undefined)
})
