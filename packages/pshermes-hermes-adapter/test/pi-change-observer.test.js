import assert from 'node:assert/strict'
import {readFile, writeFile, mkdir, symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {withPiFileObserver} from '../fixtures/pi-file-observer-client.mjs'
import {changeMeta, turnChanges, failures} from '../src/pi-change-evidence.js'

const observer = fileURLToPath(new URL('../src/pi-change-extension.js', import.meta.url))
const fixture = fileURLToPath(new URL('../fixtures/pi-change-fixture.js', import.meta.url))

test('the production observer captures standard calls without replacing policy', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 90_000,
}, async () => {
  await withPiFileObserver(async ({cwd, events, notifications, rpc, run}) => {
    const state = await rpc.request('get_state')
    await rpc.request('set_auto_compaction', {enabled: false})
    const records = results => results.map(record => record.result.details?.pshermesChange)

    const basic = await run('basic')
    assert.equal(basic.length, 4, JSON.stringify(events))
    const captured = records(basic)
    assert(captured.every(record => record && record.nativeSessionId === state.sessionId))
    assert.equal(captured[0].before, null)
    assert.equal(captured[0].after, 'alpha\nbeta\nomega\n')
    assert.equal(captured[1].before, 'alpha\nbeta\nomega\n')
    assert.equal(captured[2].after, 'ALPHA\nbeta\nOMEGA\n')
    assert.equal(captured[3].before, captured[3].after)
    assert.equal(changeMeta(captured[3]), undefined, 'no-op carries no applied hunks')
    assert.deepEqual(turnChanges([captured[1]], {turn: 1, cwd}).summary.files.map(({added, deleted}) => ({added, deleted})), [{added: 1, deleted: 1}])
    assert.deepEqual(turnChanges([captured[2]], {turn: 1, cwd}).summary.files.map(({added, deleted}) => ({added, deleted})), [{added: 2, deleted: 2}])
    assert.equal(turnChanges(captured, {turn: 1, cwd}).summary.total, 1)
    assert.equal(turnChanges([captured[3]], {turn: 1, cwd}).summary.total, 0)
    assert.equal(basic[2].result.details.firstChangedLine, 1, 'native edit details survive observation')
    assert.match(basic[2].result.details.patch, /-alpha/)
    assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'ALPHA\nbeta\nOMEGA\n')

    const [denied] = await run('denied')
    assert.equal(denied.isError, true)
    assert.match(denied.result.content[0].text, /Fixture policy denial/)
    assert.equal(denied.result.details?.pshermesChange, undefined, 'policy denial never reaches capture')
    await assert.rejects(readFile(join(cwd, 'deny.txt')), {code: 'ENOENT'})

    const [redirected] = await run('redirect')
    assert.equal(redirected.result.details.pshermesChange.path, join(cwd, 'actual.txt'))

    const reverted = records(await run('revert'))
    assert.equal(turnChanges(reverted, {turn: 2, cwd}).summary.total, 0)
    assert.deepEqual(reverted.map(record => [record.before, record.after]), [
      ['ALPHA\nbeta\nOMEGA\n', 'temporary\nbeta\nOMEGA\n'],
      ['temporary\nbeta\nOMEGA\n', 'ALPHA\nbeta\nOMEGA\n'],
    ])

    await rpc.request('prompt', {message: '/pshermes-fixture-stats'})
    const stats = JSON.parse(notifications.findLast(record => record.method === 'notify').message)
    assert.equal(stats.networkRequests, 0)
    const extensionStarts = events.filter(record => record.type === 'tool_execution_start')
    assert(extensionStarts.length >= 8)
  }, {extensions: [observer, fixture], keepDefaultExtensions: true})
})

test('production capture failures and unsupported targets preserve native outcomes without guessed diffs', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 90_000,
}, async () => {
  await withPiFileObserver(async ({root, cwd, notifications, rpc, run}) => {
    await rpc.request('set_auto_compaction', {enabled: false})
    await writeFile(join(cwd, 'sample.txt'), 'unchanged\n')
    const [failed] = await run('failed')
    assert.equal(failed.isError, true)
    assert.equal(changeMeta(failed.result.details?.pshermesChange), undefined)
    assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'unchanged\n')
    await writeFile(join(cwd, 'binary.txt'), Buffer.from([65, 0, 66]))
    await writeFile(join(cwd, 'invalid.txt'), Buffer.from([0xc3, 0x28]))
    await writeFile(join(cwd, 'large.txt'), 'x'.repeat(1024 * 1024 + 1))
    await writeFile(join(cwd, 'capture-io.txt'), 'before\n')
    await mkdir(join(cwd, 'directory'))
    await mkdir(join(root, 'outside-dir'))
    await symlink(join(root, 'outside-dir'), join(cwd, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    const results = await run('limits')
    const records = results.map(result => result.result.details?.pshermesChange)
    assert.equal(results.length, 8)
    assert.deepEqual(results.map(result => result.isError), [false, false, false, false, false, true, false, false])
    assert.deepEqual(records.map(record => record?.reason), ['binary', 'size-limit', 'outside-workspace',
      'outside-workspace', 'capture-unavailable', 'not-regular', 'size-limit', 'capture-unavailable'])
    for (const record of records) {
      assert.equal(record.before, undefined)
      assert.equal(record.after, undefined)
      assert.equal(changeMeta(record), undefined)
    }
    assert.equal(turnChanges(records, {turn: 2, cwd}).summary.total, 0)
    assert.equal(failures(records, {cwd}).length, 8)
    assert.equal(await readFile(join(root, 'outside.txt'), 'utf8'), 'outside fixture write\n')
    assert.equal(await readFile(join(root, 'outside-dir', 'file.txt'), 'utf8'), 'junction fixture write\n')
    assert.equal(await readFile(join(cwd, 'capture-io.txt'), 'utf8'), 'write survives capture failure\n')
    await rpc.request('prompt', {message: '/pshermes-fixture-stats'})
    const stats = JSON.parse(notifications.findLast(record => record.method === 'notify').message)
    assert(stats.captureFailures >= 2, 'capture read fault was actually injected')
    assert.equal(stats.networkRequests, 0)
  }, {extensions: [observer, fixture]})
})

test('production evidence resets its turn budget while also respecting retained-history overhead', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 90_000,
}, async () => {
  await withPiFileObserver(async ({cwd, rpc, run}) => {
    await rpc.request('set_auto_compaction', {enabled: false})
    await writeFile(join(cwd, 'budget.txt'), 'x'.repeat(1024 * 1024))
    const results = await run('budget')
    assert.equal(results.length, 5)
    assert(results.every(result => !result.isError))
    const records = results.map(result => result.result.details.pshermesChange)
    for (const record of records.slice(0, 4)) {
      assert.equal(Buffer.byteLength(record.before), 1024 * 1024)
      assert.equal(Buffer.byteLength(record.after), 1024 * 1024)
    }
    assert.equal(records[4].reason, 'turn-limit')
    assert.equal(changeMeta(records[4]), undefined)
    assert.equal(turnChanges(records, {turn: 1, cwd}).summary.total, 0, 'the excluded final write invalidates this path net change')
    const [reset] = await run('budget-reset')
    assert.equal(reset.isError, false)
    assert.equal(reset.result.details.pshermesChange.reason, 'rpc-limit', 'turn budget resets, but retained prior evidence still occupies encoded history')
    assert.equal((await rpc.request('get_state')).isStreaming, false)
    await rpc.request('new_session')
    const [fresh] = await run('budget-reset')
    assert.equal(fresh.result.details.pshermesChange.reason, undefined)
    assert.equal(Buffer.byteLength(fresh.result.details.pshermesChange.after), 1024 * 1024)
  }, {extensions: [observer, fixture]})
})

test('production capture preserves same-file queue order, BOM/CRLF, EOF and literal unicode paths', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 90_000,
}, async () => {
  await withPiFileObserver(async ({cwd, events, rpc, run}) => {
    await rpc.request('set_auto_compaction', {enabled: false})
    const first = events.length
    const parallel = await run('parallel')
    assert.equal(parallel.length, 2)
    const records = parallel.map(result => result.result.details.pshermesChange)
    assert.deepEqual(records.map(record => [record.before, record.after]), [[null, 'one\n'], ['one\n', 'two\n']])
    const started = events.slice(first)
    assert(started.findLastIndex(record => record.type === 'tool_execution_start') < started.findIndex(record => record.type === 'tool_execution_end'))
    assert.deepEqual(turnChanges(records, {turn: 1, cwd}).summary.files, [{path: 'queue.txt', display: 'queue.txt', added: 1, deleted: 0}])
    await writeFile(join(cwd, 'crlf.txt'), '\ufefffirst\r\nsecond\r\n')
    await writeFile(join(cwd, 'no-newline.txt'), 'old')
    const text = await run('text')
    assert(text.every(result => !result.isError))
    assert.equal(text[0].result.details.pshermesChange.after, '\ufeffFIRST\r\nsecond\r\n')
    assert.equal(text[1].result.details.pshermesChange.after, 'new')
    assert.equal(await readFile(join(cwd, 'no-newline.txt'), 'utf8'), 'new')
    assert(changeMeta(text[0].result.details.pshermesChange).diffs[0].newText.includes('\r\n'))
    assert.equal(turnChanges(text.map(result => result.result.details.pshermesChange), {turn: 2, cwd}).summary.files.some(file => file.path === 'dir with space/報告書.md'), true)
  }, {extensions: [observer, fixture]})
})

test('an abort after a real applied write retains partial evidence without reporting native success', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 90_000,
}, async () => {
  await withPiFileObserver(async ({cwd, notifications, rpc, run}) => {
    await rpc.request('set_auto_compaction', {enabled: false})
    const [result] = await run('abort')
    assert.equal(result.isError, true)
    const record = result.result.details?.pshermesChange
    assert.equal(record?.before, null)
    assert.equal(record?.after, 'applied before abort\n')
    assert.equal(await readFile(join(cwd, 'abort-after.txt'), 'utf8'), 'applied before abort\n')
    assert.equal(record.partial, true)
    assert.equal(changeMeta(record).partial, true)
    assert.equal(turnChanges([record], {turn: 1, cwd}).diffs[0].partial, true)
    await rpc.request('prompt', {message: '/pshermes-fixture-stats'})
    const stats = JSON.parse(notifications.findLast(record => record.method === 'notify').message)
    assert.equal(stats.abortRequests, 1)
    assert.equal(stats.networkRequests, 0)
  }, {extensions: [observer, fixture]})
})

test('JSON escaping cannot make observation overflow the existing RPC record limit', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 90_000,
}, async () => {
  await withPiFileObserver(async ({cwd, notifications, rpc, run}) => {
    await rpc.request('set_auto_compaction', {enabled: false})
    await writeFile(join(cwd, 'encoded.txt'), '\u0001'.repeat(384 * 1024))
    const [result] = await run('encoded')
    assert.equal(result.isError, false)
    assert.equal(result.result.details.pshermesChange?.reason, 'rpc-limit')
    assert.equal(result.result.details.pshermesChange.before, undefined)
    assert.equal(result.result.details.pshermesChange.after, undefined)
    assert.equal(changeMeta(result.result.details.pshermesChange), undefined)
    assert.equal(typeof result.result.details.patch, 'string', 'the original native result is preserved')
    assert.equal((await readFile(join(cwd, 'encoded.txt'), 'utf8')).length, 384 * 1024)
    await rpc.request('prompt', {message: '/pshermes-fixture-stats'})
    const stats = JSON.parse(notifications.findLast(record => record.method === 'notify').message)
    assert.equal(stats.networkRequests, 0)
    assert(stats.encodedBytes.native + stats.encodedBytes.input + 1024 < 16_000_000, 'the native result and originating call fit without our evidence')
    assert(stats.encodedBytes.withEvidence + stats.encodedBytes.input > 16_000_000, 'evidence would overflow the aggregate agent_end record')
    assert(stats.encodedBytes.agentEnd < 16_000_000, 'the actual aggregate RPC record also fits')
    assert.equal(rpc.closed, false, 'an evidence exclusion must not break the native transport')
  }, {extensions: [observer, fixture]})
})

test('multiple encoded writes keep native execution and full history usable with or without observation', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 90_000,
}, async () => {
  for (const observed of [false, true]) {
    await withPiFileObserver(async ({cwd, rpc, events, run}) => {
      await rpc.request('set_auto_compaction', {enabled: false})
      const results = await run('encoded-batch')
      assert.equal(results.length, 2)
      assert(results.every(result => !result.isError))
      assert.equal(await readFile(join(cwd, 'encoded-batch.txt'), 'utf8'), '\u0002'.repeat(1024 * 1024))
      const history = await rpc.request('get_entries')
      assert(history.entries.length > 0)
      assert.equal(rpc.closed, false)
      if (observed) {
        assert(results.some(result => result.result.details.pshermesChange.reason === 'rpc-limit'))
        assert(Buffer.byteLength(JSON.stringify(history)) < 16_000_000, 'optional evidence must budget aggregate history, not just individual results')
        assert(Buffer.byteLength(JSON.stringify(events.findLast(event => event.type === 'agent_end'))) < 16_000_000)
      }
      assert.equal((await rpc.request('prompt', {message: '/pshermes-fixture-stats'})).disposition, 'handled')
    }, {extensions: observed ? [observer, fixture] : [fixture]})
  }
})
