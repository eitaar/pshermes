import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {withPiFileObserver} from '../fixtures/pi-file-observer-client.mjs'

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
    assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'ALPHA\nbeta\nOMEGA\n')

    const [denied] = await run('denied')
    assert.equal(denied.isError, true)
    assert.match(denied.result.content[0].text, /Fixture policy denial/)
    assert.equal(denied.result.details?.pshermesChange, undefined, 'policy denial never reaches capture')
    await assert.rejects(readFile(join(cwd, 'deny.txt')), {code: 'ENOENT'})

    const [redirected] = await run('redirect')
    assert.equal(redirected.result.details.pshermesChange.path, join(cwd, 'actual.txt'))

    const reverted = records(await run('revert'))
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

  await withPiFileObserver(async ({cwd, run}) => {
    const [shadowed] = await run('shadow')
    assert.equal(shadowed.isError, false)
    assert.equal(shadowed.result.details?.pshermesChange, undefined, 'a shadowing write tool yields no evidence')
    assert.equal(await readFile(join(cwd, 'shadow.txt'), 'utf8'), 'shadowed\n')
  }, {extensions: [observer, fixture], keepDefaultExtensions: true, env: {PSHERMES_FIXTURE_SHADOW: '1'}})
})
