import { queuedMappings } from '../fixtures/queued-mappings.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createPiRuntime } from '../src/pi-runtime.js'
import { withPiFileObserver } from '../fixtures/pi-file-observer-client.mjs'

const provider = fileURLToPath(new URL('../fixtures/pi-change-fixture.js', import.meta.url))
const commands = fileURLToPath(new URL('../fixtures/pi-command-fixture.js', import.meta.url))

test('real Pi Stop ends a waiting extension command but keeps its outcome unknown', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 60_000,
}, async () => {
  await withPiFileObserver(async ({ cwd, rpc, notifications, events }) => {
    const state = await rpc.request('get_state')
    const id = 'session-pshermes-pi-command-stop'
    let saved = { storedId: state.sessionId, fingerprint: '', pending: false }
    const session = { header: { cwd }, append() { assert.fail('An extension command must not fabricate a model turn') } }
    const mappings = queuedMappings({ get: () => saved, put: async (_id, value) => { saved = structuredClone(value) } })
    const runtime = createPiRuntime({ sessions: { get: () => session }, sessionQuery: { readSession: async () => ({ events: [] }) } },
      { sessionId: id, modelRoute: { provider: 'pshermes-file-fixture', model: 'scripted', reasoningEffort: 'off' },
        efforts: ['off'] },
      { mappings, startPi: async () => rpc }, () => {})
    const stop = new AbortController()
    let run
    let timer
    try {
      run = runtime.runCommand('pshermes-fixture-wait', '', stop.signal).then(
        result => ({ result }), error => ({ error }))
      const deadline = Date.now() + 5000
      while (!notifications.some(record => record.message === 'Fixture command waiting') && Date.now() < deadline) await delay(10)
      assert.ok(notifications.some(record => record.message === 'Fixture command waiting'), 'the native handler must be running before Stop')
      assert.equal((await rpc.request('get_state')).isStreaming, false, 'native model idleness does not establish command completion')
      stop.abort()
      const outcome = await Promise.race([run, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Stop left the extension command waiting')), 5000)
      })])
      assert.match(outcome.error?.message ?? '', /unknown.*recovery/i)
      assert.equal((await runtime.readSettings()).recoveryRequired, true)
      assert.equal(saved.pending, true)
      assert.equal(saved.storedId, state.sessionId)
      assert.equal(events.some(event => event.type === 'agent_settled'), false)
      await assert.rejects(runtime.runCommand('pshermes-fixture-wait', ''), /unknown.*recovery/i)
    } finally {
      clearTimeout(timer)
      runtime.dispose()
      if (run) await run
    }
  }, { extensions: [provider, commands] })
})
