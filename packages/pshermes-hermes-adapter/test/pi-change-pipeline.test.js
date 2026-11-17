import { queuedMappings } from '../fixtures/queued-mappings.mjs'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createRequire} from 'node:module'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {withPiFileObserver} from '../fixtures/pi-file-observer-client.mjs'
import {createPiRuntime} from '../src/pi-runtime.js'
import {createPiChanges} from '../src/pi-changes-service.js'

const observer = fileURLToPath(new URL('../src/pi-change-extension.js', import.meta.url))
const fixture = fileURLToPath(new URL('../fixtures/pi-change-fixture.js', import.meta.url))

test('real Pi observation reaches the runtime, installed Session events and retained turn evidence', {
  skip: !process.env.PSHERMES_PI_CLI || !process.env.PSHERMES_DSH_ENTRY,
  timeout: 90_000,
}, async () => {
  const require = createRequire(process.env.PSHERMES_DSH_ENTRY)
  const {Context} = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')))
  const {SessionStore} = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session')))
  const {assertReleasedV4Relationships} = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-format-v3-to-v4')))
  await withPiFileObserver(async ({cwd, rpc, notifications}) => {
    const ctx = new Context()
    const fiber = ctx.plugin(SessionStore)
    await fiber.await()
    let runtime
    let detach
    try {
      const state = await rpc.request('get_state')
      await rpc.request('set_auto_compaction', {enabled: false})
      const id = 'session-pshermes-pi-matrix'
      const session = ctx.sessions.prepare(id, {meta: {cwd, agentPreset: 'pshermes-pi-owned'}})
      detach = ctx.sessions.enter(session)
      ctx.sessions.announce(session)
      let mapping = {storedId: state.sessionId, fingerprint: '', pending: false}
      const retained = new Map()
      const storedBeforeAnnouncement = []
      const changes = createPiChanges({store: {
        readTurn: (id, seq) => retained.get(id + ':' + seq),
        putTurn: async (id, seq, value) => {
          storedBeforeAnnouncement.push(session.snapshotEvents().filter(event => event.type === 'workspace/changes').length)
          retained.set(id + ':' + seq, structuredClone(value))
        },
      }, native: {summary() {}, async diff() {}}})
      const route = {model: 'scripted', provider: 'pshermes-file-fixture', reasoningEffort: 'off'}
      runtime = createPiRuntime({sessions: {get: () => session, flush: async () => {}},
        sessionQuery: {readSession: async () => ({events: session.snapshotEvents()})}},
      {sessionId: id, modelRoute: route, efforts: ['off']},
      {mappings: queuedMappings({get: () => mapping, put: async (_id, value) => {mapping = structuredClone(value)}}),
        changes, startPi: async () => rpc}, () => {})
      const submit = message => runtime.submit({requestId: message, content: [{type: 'text', text: message}]})
      await submit('basic')
      let events = session.snapshotEvents()
      const calls = events.filter(event => event.type === 'tool/call')
      const results = events.filter(event => event.type === 'tool/result')
      assert.equal(calls.length, 4)
      assert.equal(results.filter(event => event.data.meta).length, 3)
      assert.equal(typeof JSON.parse(calls[0].data.arguments).file_path, 'string')
      assert.equal(JSON.parse(calls[3].data.arguments).file_path, undefined, 'no-op cannot trigger stock addition fallback')
      assert.match(results[3].data.message.content[0].text, /No file-content change/)
      const created = events.find(event => event.type === 'workspace/changes')
      assert.deepEqual(changes.summary(id, created.seq).files, [{path: 'sample.txt', display: 'sample.txt', added: 3, deleted: 0}])
      await submit('revert')
      assert.equal(session.snapshotEvents().filter(event => event.type === 'workspace/changes').length, 1)
      await submit('abort')
      events = session.snapshotEvents()
      const partial = events.findLast(event => event.type === 'tool/result')
      assert.equal(partial.data.message.isError, true)
      assert.equal(partial.data.meta.partial, true)
      assert.match(partial.data.message.content[0].text, /Partial file change/)
      const announcement = events.findLast(event => event.type === 'workspace/changes')
      assert.equal((await changes.diff(id, announcement.seq, 0)).partial, true)
      assert.equal(events.at(-1).data.reason.kind, 'aborted')
      assert.equal(mapping.pending, false)
      await submit('parallel')
      events = session.snapshotEvents()
      assert.doesNotThrow(() => assertReleasedV4Relationships({header: session.header, events, inheritedEventCount: 0},
        new Set(events.map(event => event.type))), 'native persistence must accept advertised and settled tool calls')
      for (const event of events.filter(event => event.type === 'assistant/message')) {
        for (const call of event.data.message.content.filter(part => part.type === 'tool-call')) {
          const streamed = event.data.stream.filter(record => record.chunk.type === 'tool-call-delta' && record.chunk.id === call.id)
            .map(record => record.chunk.argumentsDelta).join('')
          assert.equal(streamed, call.arguments, 'saved stream must advertise the same final arguments')
        }
      }
      await rpc.request('prompt', {message: '/pshermes-fixture-stats'})
      assert.equal(JSON.parse(notifications.findLast(record => record.method === 'notify').message).networkRequests, 0)
      assert.equal(storedBeforeAnnouncement.length, 3)
      assert.deepEqual(storedBeforeAnnouncement, [0, 1, 2],
        'every turn stores its evidence before that turn announces it: ' + JSON.stringify(storedBeforeAnnouncement))
    } finally {
      runtime?.dispose()
      detach?.()
      await fiber.dispose()
    }
  }, {extensions: [observer, fixture]})
})
