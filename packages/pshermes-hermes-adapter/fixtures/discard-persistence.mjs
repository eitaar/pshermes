import assert from 'node:assert/strict'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createRuntime } from '../src/runtime.js'
import { createProjection } from '../src/projection.js'
import { openMappings, historyFingerprint } from '../src/mapping.js'
import { hostModule } from '../src/host-modules.js'

// Real Host SDK persistence in a caller-owned scratch root; no native backend is launched.
const [rootArg, mode, cut] = process.argv.slice(2)
const root = resolve(rootArg)
process.argv[1] = process.env.PSHERMES_DSH_ENTRY
const { Context } = await hostModule('@deepseek-ai/cordis')
const { Session, KNOWN_SESSION_EVENT_TYPES } = await hostModule('@deepseek-ai/dsh-session')
const persistence = await hostModule('@deepseek-ai/dsh-session-persistence-jsonl')
const { JsonStorageBackend } = await hostModule('@deepseek-ai/dsh-storage-json')
const { DomainFacility } = await hostModule('@deepseek-ai/dsh-storage-domain')
const { restoreReleasedV4Artifact } = await hostModule('@deepseek-ai/dsh-session-format-v3-to-v4')
const id = 'session-discard-persistence'
const prefix = { turn: 1, text: 'original abandoned prefix' }
await mkdir(root, { recursive: true })
const host = new Context()
const fiber = host.plugin(persistence, { root: join(root, 'sessions'), compression: 'zstd' })
await fiber.await()
const backend = new JsonStorageBackend(join(root, 'index'))
const facility = new DomainFacility({ storage: { backend: { get: () => backend } }, emit() {},
  logger: { warn: console.error, error: console.error } }, { backend: 'json' })
const mappings = await openMappings({ storageDomain: facility })
const pause = async stage => {
  if (cut !== stage) return
  process.send({ stage })
  await new Promise(() => { setInterval(() => {}, 1000) })
}
let handle
let session
let cursor
let runtime
const nativePath = join(root, 'native.json')
if (mode === 'seed') {
  session = Session.create(id, [], { version: 4, isSeeded: false, id, cwd: root,
    createdAt: Date.now(), agentPreset: 'pshermes-hermes-owned' })
  handle = await host.sessionPersistence.create(session.header)
  session.append('turn/start', { turn: 1 })
  session.append('user/message', { id: 'original', role: 'user', source: { kind: 'user', rpcId: 'original' },
    content: [{ type: 'text', text: 'original submission' }] }, { surfaceOp: 'append' })
  let seed
  if (['unresolved-tool', 'advertised-tool', 'prior-tool-result', 'mixed-advertised'].includes(cut)) {
    const projection = createProjection({ session, turn: 1, nativeSessionId: 'live-fixed', startTurn() {}, emit() {} })
    projection.accept('tool.start', { tool_id: 'unresolved', name: 'read', args: {} })
    const parallel = cut === 'prior-tool-result' || cut === 'mixed-advertised'
    if (parallel) projection.accept('tool.start', { tool_id: 'other', name: 'read', args: {} })
    projection.accept('tool.complete', { tool_id: 'unresolved', name: 'read', result: 'fixture result' })
    if (parallel) projection.accept('tool.complete', { tool_id: 'other', name: 'read', result: 'other fixture result' })
    const events = session.snapshotEvents()
    let stop = events.findLastIndex(event => event.type === 'tool/result')
    if (cut === 'advertised-tool') stop = events.findIndex(event => event.type === 'tool/call')
    if (cut === 'mixed-advertised') stop = events.findIndex(event => event.type === 'tool/result')
    seed = events.slice(0, stop)
  } else {
    session.append('step/start', { turn: 1, step: 1 })
    if (cut === 'closed-step') session.append('step/end', { turn: 1, step: 1 })
    seed = session.snapshotEvents()
  }
  await handle.append(seed)
  await handle.flush()
  await mappings.put(id, { storedId: 'native-fixed', fingerprint: historyFingerprint({ count: 0, messages: [] }),
    pending: true, checkpoint: prefix })
  await writeFile(nativePath, JSON.stringify([{ role: 'user', text: 'original submission' }]))
} else {
  handle = await host.sessionPersistence.open(id, 'write')
  const restored = await handle.read()
  session = Session.fromRestore(id, restored.events, handle.header, handle.inheritedEventCount, restored.eventState)
  cursor = restored.events.length
  let native
  try { native = JSON.parse(await readFile(nativePath, 'utf8')) }
  catch (cause) { throw new Error('Invalid scratch native history fixture', { cause }) }
  const listeners = new Set()
  const gateway = { onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn) }, close() {},
    // This fixture models a gateway that accepts the capability silently and asks nothing back.
    async advertiseServerRequests() {},
    onServerRequest() { return () => {} },
    async respond() {}, respondError() {},
    async request(method, params) {
      await appendFile(join(root, 'requests.jsonl'), JSON.stringify({ method, params }) + '\n')
      if (method === 'session.resume') return { session_id: 'live-fixed', stored_session_id: params.session_id, running: false }
      if (method === 'session.history') return { count: native.length, messages: structuredClone(native) }
      assert.equal(method, 'prompt.submit', 'discard must never submit/create/interrupt')
      native.push({ role: 'user', text: params.text })
      setImmediate(async () => {
        try {
          for (const listener of listeners) listener('message.delta', { text: 'new streamed prefix' }, 'live-fixed')
          native.push({ role: 'assistant', text: 'new completed reply' })
          await writeFile(nativePath, JSON.stringify(native))
          for (const listener of listeners) listener('message.complete', { text: 'new completed reply' }, 'live-fixed')
        } catch (error) { console.error(error); process.exit(1) }
      })
      return { status: 'streaming' }
    } }
  const ctx = { logger: () => ({ error() {}, info() {} }),
    sessions: { get: () => session, async flush() {
      await pause('before-flush')
      const events = session.snapshotEvents(cursor)
      if (cut === 'after-tool-result') {
        const resultIndex = events.findIndex(event => event.type === 'tool/result')
        if (resultIndex >= 0) {
          await handle.append(events.slice(0, resultIndex + 1))
          cursor += resultIndex + 1
          await handle.flush()
          await pause('after-tool-result')
        }
      }
      if (events.length) { await handle.append(events); cursor += events.length }
      await handle.flush()
      await pause('after-flush')
    } }, sessionQuery: { readSession: async () => ({ events: session.snapshotEvents() }) } }
  runtime = createRuntime(ctx, { sessionId: id }, { startBackend: async () => ({ port: 1, stop() {} }),
    connectGateway: async () => gateway, mappings: { ...mappings, async put(key, value) {
      if (!value.pending) await pause('before-index')
      await mappings.put(key, value)
      if (!value.pending) await pause('after-index')
    }, async update(key, mutate) {
      // Discard writes through update, so the index barriers must cover both write shapes.
      const next = mutate(mappings.get(key))
      if (!next?.pending) await pause('before-index')
      await mappings.update(key, () => next)
      if (!next?.pending) await pause('after-index')
    } } }, () => {})
  if (mode === 'discard') await runtime.discard()
  else if (mode === 'refuse-tool') {
    const before = session.snapshotEvents()
    await assert.rejects(runtime.discard(), /never recorded as started|reconciliation/)
    assert.equal(mappings.get(id).pending, true)
    assert.deepEqual(session.snapshotEvents(), before)
  } else {
    const previousResults = session.snapshotEvents().filter(event => event.type === 'tool/result')
    const calls = session.snapshotEvents().filter(event => event.type === 'tool/call')
    if (mappings.get(id).pending) {
      assert.equal((await runtime.readSettings()).recoveryRequired, true)
      await assert.rejects(runtime.submit({ content: [{ type: 'text', text: 'must not send' }] }), /unknown/)
      await runtime.discard()
    }
    if (calls.length > previousResults.length) {
      const results = session.snapshotEvents().filter(event => event.type === 'tool/result')
      assert.equal(results.length, calls.length)
      assert.deepEqual(results.slice(0, previousResults.length), previousResults, 'completed results must remain unchanged')
      const recovered = results.at(-1)
      assert.equal(recovered.data.error.code, 'TOOL_OUTCOME_UNKNOWN')
      assert.equal(recovered.data.message.isError, true)
      assert.match(recovered.data.message.content[0].text, /outcome is unknown/)
      assert.match(recovered.data.message.content[0].text, /Do not retry blindly/)
      assert.deepEqual(recovered.sourceEventSeqs, [calls.at(-1).seq])
    }
    const abandoned = (await runtime.readSettings()).discarded
    assert.deepEqual(abandoned.checkpoint, prefix)
    await runtime.submit({ requestId: 'fresh', content: [{ type: 'text', text: 'fresh input' }] })
    assert.deepEqual((await runtime.readSettings()).discarded, abandoned)
    assert.equal(mappings.get(id).checkpoint, undefined)
    assert.equal(mappings.get(id).storedId, 'native-fixed')
    assert.equal(mappings.get(id).pending, false)
    assert.equal(native.filter(message => message.role === 'user').length, 2, 'no original prompt replay')
  }
}
await handle.close()
const check = await host.sessionPersistence.open(id, 'read')
const artifact = await check.read()
restoreReleasedV4Artifact({ header: check.header, events: artifact.events, inheritedEventCount: check.inheritedEventCount },
  new Set(KNOWN_SESSION_EVENT_TYPES))
const turns = artifact.events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind)
if (mode === 'verify') assert.deepEqual(turns, ['aborted', 'completed'])
console.log(JSON.stringify({ mode, turns, pending: mappings.get(id).pending,
  prefix: mappings.get(id).abandoned?.checkpoint.text }))
await check.close()
runtime?.dispose()
await mappings.close()
await backend.close()
await fiber.dispose()
