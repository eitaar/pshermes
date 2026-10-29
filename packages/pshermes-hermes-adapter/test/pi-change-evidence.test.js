import assert from 'node:assert/strict'
import {test} from 'node:test'
import {nativeToolArgs, changeMeta, turnChanges, failures} from '../src/pi-change-evidence.js'

test('nativeToolArgs keeps Pi write and edit usable by the stock diff card', () => {
  assert.deepEqual(nativeToolArgs('write', {path: 'a.txt', content: 'x\n'}), {file_path: 'a.txt', content: 'x\n'})
  assert.deepEqual(nativeToolArgs('edit', {path: 'a.txt', edits: [{oldText: 'x', newText: 'y'}, {oldText: 'z', newText: 'w'}]}),
    {file_path: 'a.txt', old_string: 'x', new_string: 'y'})
  assert.equal(nativeToolArgs('bash', {command: 'ls'}), undefined)
  assert.equal(nativeToolArgs('write', {path: 'a.txt'}), undefined)
})

test('changeMeta reports applied hunks, never the requested replacement', () => {
  const meta = changeMeta({path: 'a.txt', before: null, after: 'one\ntwo\n'})
  assert.equal(meta.operation, 'create')
  assert.deepEqual(meta.diffs, [{path: 'a.txt', oldText: null, newText: 'one\ntwo\n'}])
  const multi = changeMeta({path: 'a.txt', before: 'a\nb\nc\nd\ne\n', after: 'A\nb\nc\nd\nE\n'})
  // Changes 5 lines apart merge into one native hunk under 3 context lines.
  assert.equal(multi.diffs.length, 1)
  assert.equal(multi.diffs[0].newText, 'A\nb\nc\nd\nE\n')
  assert.equal(changeMeta({path: 'a.txt', before: 'same\n', after: 'same\n'}), undefined)
  const split = changeMeta({path: 'a.txt', before: `1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n`, after: `X\n2\n3\n4\n5\n6\n7\n8\n9\nY\n`})
  assert.equal(split.diffs.length, 2, 'distant changes stay separate hunk cards')
  assert.equal(changeMeta({path: 'a.txt', before: 'x\n', after: 'y\n', reason: 'size-limit'}), undefined)
})

test('turnChanges compares first before with last after, so a revert is zero', () => {
  const records = [
    {path: '/w/a.txt', before: 'a\nb\n', after: 'a\nB\n'},
    {path: '/w/a.txt', before: 'a\nB\n', after: 'a\nb\n'},
    {path: '/w/new.txt', before: null, after: 'n\n'},
  ]
  const changes = turnChanges(records, {turn: 2, cwd: '/w'})
  assert.deepEqual(changes.summary, {turn: 2, cwd: '/w', total: 1, added: 1, deleted: 0,
    files: [{path: 'new.txt', display: 'new.txt', added: 1, deleted: 0}]})
  assert.equal(changes.diffs[0].hunks.length, 1)
})

test('an excluded call invalidates the whole path net change, not only that link', () => {
  const verified = {path: '/w/a.txt', before: 'a\n', after: 'b\n'}
  for (const reason of ['turn-limit', 'size-limit', 'binary', 'capture-unavailable']) {
    const excluded = {path: '/w/a.txt', reason}
    for (const records of [[verified, excluded], [excluded, verified]]) {
      const changes = turnChanges([...records, {path: '/w/ok.txt', before: null, after: 'known\n'}], {turn: 1, cwd: '/w'})
      assert.deepEqual(changes.summary.files, [{path: 'ok.txt', display: 'ok.txt', added: 1, deleted: 0}])
      assert.deepEqual(changes.coverage, [{path: 'a.txt', reason}])
    }
  }
})

test('a discontinuous or failed chain is reported, not merged', () => {
  const chain = [{path: '/w/a.txt', before: 'a\n', after: 'b\n'}, {path: '/w/a.txt', before: 'other\n', after: 'c\n'}]
  assert.deepEqual(failures(chain), [{path: 'a.txt', reason: 'intervening-change'}])
  assert.equal(turnChanges(chain, {turn: 1, cwd: '/w'}).summary.total, 0)
  assert.deepEqual(failures([{path: '/w/x.txt', before: undefined, after: undefined, reason: 'binary'}]), [{path: 'x.txt', reason: 'binary'}])
})
