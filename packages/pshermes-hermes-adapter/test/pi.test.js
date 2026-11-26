import { applyFixture, applyWiring } from '../fixtures/apply-lease.mjs'
import { queuedMappings } from '../fixtures/queued-mappings.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { PassThrough, Writable } from 'node:stream'
import { connectPi } from '../src/pi-rpc.js'
import { createPiRuntime, piHistoryFingerprint } from '../src/pi-runtime.js'
import { createProjection } from '../src/projection.js'
import { installConversations } from '../src/conversations.js'
import { createApplyEngine } from '../src/apply-engine.js'
import { admissionHoldMessage, readPending, setPending } from '../src/pending-holds.js'

for (const uncertain of [false, true]) {
  test(`Pi retains dispatched attachments after ${uncertain ? 'a lost acknowledgement' : 'completion'}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'pshermes-pi-retain-'))
    const previous = process.env.PSHERMES_UPLOADS_DIR
    process.env.PSHERMES_UPLOADS_DIR = root
    const h = host(undefined, {
      attachments: { async *readFileStream() { yield Buffer.from('keep') } },
      promptFailure: uncertain,
      ...(uncertain ? {} : { command() { setImmediate(() => h.end()); return { disposition: 'started' } } }),
    })
    try {
      const pending = h.runtime.submit({ requestId: 'retained', content: [
        { type: 'file', attachment: { attachmentId: 'f', name: 'note.txt', bytes: 4 } },
      ] })
      if (uncertain) await assert.rejects(pending, /lost prompt response/)
      else await pending
      const prompt = h.requests.find(([type]) => type === 'prompt')[1].message
      const path = /^- (.+)$/m.exec(prompt)[1]
      assert.equal(await readFile(path, 'utf8'), 'keep')
      assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 1, 'no automatic resend')
    } finally {
      h.runtime.dispose()
      if (previous === undefined) delete process.env.PSHERMES_UPLOADS_DIR
      else process.env.PSHERMES_UPLOADS_DIR = previous
      await rm(root, { recursive: true, force: true })
    }
  })
}

for (const legacy of [false, true]) test(`Pi pins the admitted account across turns and remounts (${legacy ? 'legacy TOFU' : 'new conversation'})`, async () => {
  const program = `
    import assert from 'node:assert/strict'
    import { mock } from 'node:test'
    import { queuedMappings } from ${JSON.stringify(new URL('../fixtures/queued-mappings.mjs', import.meta.url).href)}
    let opens = 0, bindings = 0, resolutions = 0, writes = 0, prompts = 0, mappingReads = 0
    let current = { generation: 'generation-1', registrationId: 'private-registration', clientId: 'private-client', subject: 'private-subject' }
    mock.module(${JSON.stringify(new URL('../src/central-auth.js', import.meta.url).href)}, { namedExports: {
      createCentralAuth: async () => {
        opens++
        return {
          binding: async () => { bindings++; return { ...current } },
          resolve: async ({ expectedGeneration }) => {
            resolutions++
            assert.equal(expectedGeneration, current.generation)
            return { generation: current.generation, registrationId: current.registrationId, accessToken: 'fixture-access', epoch: 0, expiresAt: Date.now() + 3600000 }
          },
        }
      },
    } })
    const { createPiRuntime } = await import(${JSON.stringify(new URL('../src/pi-runtime.js', import.meta.url).href)})
    const identity = { clientId: current.clientId, subject: current.subject }
    let saved = ${legacy ? "{ storedId: 'native-session', fingerprint: '', pending: false }" : 'undefined'}
    const mappings = queuedMappings({ get: () => { mappingReads++; return saved }, put: async (_id, value) => { writes++; saved = structuredClone(value) } })
    const ctx = { sessions: { get: () => ({ header: { cwd: '/work' } }) }, sessionQuery: { readSession: async () => ({ events: [] }) } }
    const config = { sessionId: 'pi-test', modelRegistryDir: '/private-registry', efforts: ['off'],
      modelRoute: { provider: 'openai', model: 'fixture' }, pi: { centralAuthentication: true } }
    const deps = { mappings, startPi: async args => {
      assert.deepEqual(JSON.parse(args.environment.PSHERMES_PI_EXPECTED_IDENTITY), identity,
        'only the conversation identity reaches the child, never registration or credentials')
      return {
      close() {}, onEvent: () => () => {},
      request: async type => {
        if (type === 'get_state') return { sessionId: saved.storedId, model: { provider: 'openai', id: 'fixture' }, thinkingLevel: 'off' }
        if (type === 'get_entries') return { entries: [], leafId: null }
        if (type === 'prompt') { prompts++; return { disposition: 'handled' } }
      },
    } } }
    const request = { content: [{ type: 'text', text: 'hello' }] }
    let runtime = createPiRuntime(ctx, config, deps, () => {})
    await runtime.start()
    assert.deepEqual(saved.accountIdentity, identity)
    await runtime.submit(request)
    assert.equal(prompts, 1)
    current.generation = 'generation-2'
    current.registrationId = 'private-replacement-registration'
    await runtime.submit(request)
    assert.equal(prompts, 2, 'same-account re-login stays usable')
    runtime.dispose()
    runtime = createPiRuntime(ctx, config, deps, () => {})
    await runtime.start()
    current.subject = 'different-private-subject'
    const before = { resolutions, writes, prompts }
    await assert.rejects(runtime.submit(request), error => {
      assert.equal(error.code, 'auth/account-changed')
      assert.equal(error.notDispatched, true)
      assert.equal(error.message, 'The signed-in account changed. Start an explicit new session to continue.')
      const serialized = JSON.stringify({ ...error, message: error.message, stack: error.stack })
      for (const secret of [identity.subject, current.subject, identity.clientId, current.registrationId, '/private-registry']) assert.equal(serialized.includes(secret), false)
      return true
    })
    assert.deepEqual({ resolutions, writes, prompts }, before, 'mismatch never calls preflight or dispatches')
    assert.deepEqual(saved.accountIdentity, identity)
    runtime.dispose()
    current = { ...current, subject: identity.subject, clientId: 'different-private-client' }
    runtime = createPiRuntime(ctx, config, deps, () => {})
    await assert.rejects(runtime.start(), { code: 'auth/account-changed' })
    assert.equal(resolutions, before.resolutions)
    runtime.dispose()

    const stop = new Error('stop before native startup')
    const beforeApiKey = { opens, bindings, resolutions, writes }
    const readsBeforeApiKey = mappingReads
    runtime = createPiRuntime(ctx, { ...config, pi: { centralAuthentication: false } },
      { mappings, startPi: async () => { throw stop } }, () => {})
    await assert.rejects(runtime.start(), error => error === stop)
    assert.deepEqual({ opens, bindings, resolutions, writes }, beforeApiKey, 'API-key admission never opens or reads the auth store or writes a pin')
    assert.equal(mappingReads, readsBeforeApiKey + 1, 'only startup reads the mapping; API-key admit returns without a read')
    runtime.dispose()
  `
  await promisify(execFile)(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', program], { timeout: 30000 })
})

const tick = () => new Promise(setImmediate)
function host(shared = { events: [], native: [], mappings: new Map(), views: new Map() }, options = {}) {
  const pendingChildren = options.pendingChildren ?? new Map()
  const id = 'session-pshermes-pi-test'
  const config = { sessionId: id, modelRoute: { model: 'glm', provider: 'river', reasoningEffort: 'off' },
    efforts: ['off', 'high'], ...(options.pi ? { pi: options.pi } : {}) }
  shared.views.set(id, { cwd: '/work', modelRoute: config.modelRoute })
  const frames = []
  const requests = []
  const listeners = new Set()
  const mappings = queuedMappings({ get: key => shared.mappings.get(key),
    put: async (key, value) => { if (options.writeBarrier && value.checkpoint) await options.writeBarrier; shared.mappings.set(key, structuredClone(value)) },
    views: () => [...shared.views], rememberView: async (key, value) => shared.views.set(key, structuredClone(value)) })
  let callbacks
  let closed = false
  let starts = 0
  let effort = 'off'
  let model = { id: 'glm', provider: 'river' }
  const state = () => ({ sessionId: mappings.get(id).storedId,
    model: options.wrongModel ? { id: 'wrong', provider: 'river' } : { ...model },
    thinkingLevel: effort, isStreaming: false, isCompacting: false, pendingMessageCount: 0 })
  const client = {
    get closed() { return closed },
    close() { if (!closed) { closed = true; callbacks.onExit(new Error('child lost')) } },
    async closeAndWait() { this.close(); await options.closeAndWait?.() },
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    respond: async response => requests.push(['ui', response]),
    async request(type, args) {
      if (closed) throw new Error('Pi RPC is closed')
      requests.push([type, args])
      if (type === 'get_state') return state()
      if (type === 'get_entries') return { entries: structuredClone(shared.native), leafId: shared.native.length ? String(shared.native.length) : null }
      if (type === 'get_commands') return { commands: [{ name: 'fix-tests', description: 'Fix failing tests', source: 'prompt' }, { name: 'skill:pdf', description: 'A skill', source: 'skill' }] }
      if (type === 'set_thinking_level') {
        // Only the model that was just switched rejects, so startup of the original stays valid.
        if (options.rejectThinkingLevel && model.id !== 'glm') throw new Error('thinking level was refused')
        if (options.rejectEffortFor?.includes(model.id) && args.level === 'off') throw new Error('unsupported thinking level')
        effort = args.level
        return
      }
      if (type === 'set_model') {
        if (options.rejectSetModel) throw new Error(`Model not found: ${args.provider}/${args.modelId}`)
        // A model the runtime accepts but does not apply is a separate failure from a rejected one.
        if (!options.stuckModel) model = { id: args.modelId, provider: args.provider }
        // The real RPC appends a native model-change entry, which changes the history fingerprint.
        if (options.setModelAddsEntry) shared.native.push({ type: 'model_change', id: String(shared.native.length + 1),
          parentId: shared.native.at(-1)?.id ?? null, model: args.modelId })
        return model
      }
      if (type === 'compact') {
        if (options.rejectCompact) throw new Error('compaction refused')
        shared.compacted = (shared.compacted ?? 0) + 1
        return { summary: 'compacted', tokensBefore: 100, tokensAfter: 10 }
      }
      if (type === 'clear_queue') return { steering: [], followUp: [] }
      if (type === 'abort') {
        if (options.command) return
        emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'aborted', content: [{ type: 'text', text: 'authoritative prefix' }] } })
        emit({ type: 'agent_settled', aborted: true }); return
      }
      if (type === 'prompt') {
        if (options.command) return options.command({ emit, onUI: callbacks.onUI })
        shared.native.push({ type: 'message', id: String(shared.native.length + 1), parentId: shared.native.at(-1)?.id ?? null, role: 'user', content: args.message })
        emit({ type: 'message_start', message: { role: 'user', content: args.message } })
        if (options.promptFailure) throw new Error('lost prompt response')
        return { disposition: 'started' }
      }
      throw new Error(type)
    },
  }
  const emit = event => { for (const listener of listeners) listener(event) }
  const session = { header: { cwd: '/work' }, append(type, data, extra) {
    const event = { seq: shared.events.length + 1, type, data, ...extra }; shared.events.push(event); return event
  } }
  const runtime = createPiRuntime({ sessions: { get: () => session, flush: async () => {} }, attachments: options.attachments,
    sessionQuery: { readSession: async () => ({ events: [...shared.events] }) } }, config, {
    mappings, pendingChildren, inheritedPending: options.inheritedPending, askUI: options.askUI, onError: options.onError, holdGate: options.holdGate, applyEngine: options.applyEngine,
    piSpawnGeneration: options.piSpawnGeneration, piSpawnVerified: options.piSpawnVerified,
    changes: options.changes, startPi: async args => { starts++; options.captureStart?.(args); if (options.startFailure) throw options.startFailure; closed = false; callbacks = args; return client },
  }, frame => frames.push({ ...frame, emittedAfterSeq: shared.events.length }))
  return { runtime, shared, frames, requests, mappings, id, emit, client, pendingChildren, starts: () => starts,
    ui: request => callbacks.onUI(request),
    submit: (signal) => runtime.submit({ requestId: 'r1', content: [{ type: 'text', text: 'hello' }], signal }),
    delta: text => emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } }),
    end(text = 'done', stopReason = 'stop') {
      shared.native.push({ type: 'message', id: String(shared.native.length + 1), parentId: shared.native.at(-1)?.id ?? null, role: 'assistant', content: text })
      emit({ type: 'message_end', message: { role: 'assistant', stopReason, content: [{ type: 'text', text }],
        ...(options.messageUsage ? { usage: options.messageUsage } : {}),
        ...(options.messageDurationMs === undefined ? {} : { durationMs: options.messageDurationMs }) } })
      emit({ type: 'agent_settled', aborted: stopReason === 'aborted' })
    },
  }
}
async function admitted(h) {
  for (let i = 0; i < 30; i++) { if (h.requests.some(([type]) => type === 'prompt')) return; await tick() }
  assert.fail('prompt was not admitted')
}

test('an admitted image travels as native Pi image input, not prompt text', async () => {
  const h = host(undefined, { attachments: { async readImage() { return { data: new Uint8Array([1, 2, 3]) } } } })
  try {
    const running = h.runtime.submit({ requestId: 'r1', content: [{ type: 'image', attachment: { attachmentId: 'a', mediaType: 'image/png', bytes: 3 } }] })
    await admitted(h)
    const prompt = h.requests.find(([type]) => type === 'prompt')[1]
    assert.deepEqual(prompt.images, [{ type: 'image', data: Buffer.from([1, 2, 3]).toString('base64'), mimeType: 'image/png' }])
    assert.equal(String(prompt.message).includes('base64'), false, 'the prompt text carries no image bytes')
    h.end()
    await running
  } finally { h.runtime.dispose() }
})

test('the Pi child inherits the registry directory so a bare Host launch still authenticates', async () => {
  const previous = process.env.PSHERMES_MODEL_CONFIG_DIR
  process.env.PSHERMES_MODEL_CONFIG_DIR = 'C:/registry'
  let seen
  const h = host(undefined, { captureStart: args => { seen = args } })
  try {
    await h.runtime.start()
    assert.equal(seen.environment.PSHERMES_MODEL_CONFIG_DIR, 'C:/registry')
  } finally {
    if (previous === undefined) delete process.env.PSHERMES_MODEL_CONFIG_DIR
    else process.env.PSHERMES_MODEL_CONFIG_DIR = previous
    h.runtime.dispose()
  }
})

test('Pi settings do not misclassify non-central startup failures or expose their diagnostics', async () => {
  for (const code of ['auth/request-uncertain', 'auth/private-fixture']) {
    const h = host(undefined, { startFailure: Object.assign(new Error('private transport diagnostic'), { code }) })
    try {
      await assert.rejects(h.runtime.start(), { code })
      const settings = await h.runtime.readSettings()
      assert.equal(settings.status, 'unavailable')
      assert.equal(settings.authenticationError, undefined, 'only the central admission boundary reports an authentication hold')
      assert.equal(settings.recoveryRequired, undefined, 'central uncertainty must not offer native-turn discard')
      assert.equal(JSON.stringify(settings).includes('private'), false)
      assert.equal(h.requests.some(([type]) => type === 'prompt'), false)
    } finally { h.runtime.dispose() }
  }
})

test('authoritative-only thinking keeps live stream block indexes stable', () => {
  const events = []
  const frames = []
  const projection = createProjection({ session: { append(type, data) { events.push({ type, data }); return { seq: events.length } } },
    turn: 1, nativeSessionId: 'pi-id', harness: 'pi', startTurn() {}, emit: frame => frames.push(frame) })
  projection.accept('message.delta', { text: 'draft' })
  projection.replaceContent([{ type: 'reasoning', text: 'final thinking' }, { type: 'text', text: 'final answer' }])
  projection.complete({ response_reused: true })
  const starts = new Map()
  for (const frame of frames) {
    if (frame.chunk?.type === 'block-start') starts.set(frame.chunk.index, frame.chunk.blockType)
    if (frame.chunk?.type === 'block-end') assert.equal(starts.get(frame.chunk.index), frame.chunk.block.type)
  }
  assert.equal(starts.size, 2)
})

test('Pi history tolerates late observation metadata but detects messages, branch moves and arbitrary custom state', () => {
  const entry = { id: 'a', type: 'message', parentId: null, message: { role: 'user', content: 'original' } }
  const original = { entries: [entry], leafId: 'a' }
  const custom = { id: 'b', parentId: 'a', type: 'custom', customType: 'om.observations.recorded', data: {} }
  assert.equal(piHistoryFingerprint(original), piHistoryFingerprint({ entries: [entry, custom], leafId: 'b' }))
  for (const changed of [
    { entries: [{ ...entry, message: { role: 'user', content: 'changed' } }], leafId: 'a' },
    { entries: [entry], leafId: null },
    { entries: [entry, { ...custom, customType: 'other' }], leafId: 'b' },
    { entries: [entry, { ...custom, type: 'custom_message', content: 'context' }], leafId: 'b' },
    { entries: [entry, { id: 'c', parentId: 'a', type: 'context_edit', targetId: 'a', replacement: null }], leafId: 'c' },
  ]) assert.notEqual(piHistoryFingerprint(original), piHistoryFingerprint(changed))
  assert.throws(() => piHistoryFingerprint({ entries: [], leafId: 'missing' }), /Incomplete/)
})

test('Plan Mode normalization preserves meaningful state, unknown fields and branch checks', () => {
  const entry = { id: 'a', type: 'message', parentId: null, message: { role: 'user', content: 'original' } }
  const original = { entries: [entry], leafId: 'a' }
  const idle = { id: 'b', parentId: 'a', type: 'custom', customType: 'plan-mode-state',
    data: { enabled: false, awaitingAction: false } }
  assert.equal(piHistoryFingerprint(original), piHistoryFingerprint({ entries: [entry, idle], leafId: 'b' }))
  for (const data of [
    { enabled: true, awaitingAction: false }, { enabled: false, awaitingAction: true },
    { enabled: false, awaitingAction: false, selectedToolNames: [] },
    { enabled: false, awaitingAction: false, savedPlan: { plan: 'Keep this plan' } },
    { enabled: false, awaitingAction: false, futureField: null }, {}, null,
  ]) assert.notEqual(piHistoryFingerprint(original), piHistoryFingerprint({ entries: [entry, { ...idle, data }], leafId: 'b' }))
  const active = { ...idle, data: { enabled: true, awaitingAction: false } }
  const activeHistory = { entries: [entry, active], leafId: 'b' }
  assert.notEqual(piHistoryFingerprint(activeHistory), piHistoryFingerprint({ entries: [entry, active,
    { ...idle, id: 'c', parentId: 'b' }], leafId: 'c' }), 'disabled must not hide an actual mode transition')
  assert.notEqual(piHistoryFingerprint(original), piHistoryFingerprint({ entries: [entry, idle], leafId: null }))
  assert.notEqual(piHistoryFingerprint(original), piHistoryFingerprint({ entries: [entry, { ...idle, type: 'custom_message' }], leafId: 'b' }))
  assert.throws(() => piHistoryFingerprint({ entries: [entry, { ...idle, parentId: 'b' }], leafId: 'b' }), /cyclic/)
})

test('Pi records admitted attachments on the user message so dsh renders them natively', async () => {
  const h = host(undefined, { attachments: { async readImage(ref) { return { ref, data: new Uint8Array([1, 2, 3]) } } } })
  try {
    const running = h.runtime.submit({ requestId: 'r1', content: [
      { type: 'text', text: 'look at this' },
      { type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } },
    ] })
    await admitted(h)
    const user = h.shared.events.find(event => event.type === 'user/message')
    assert.deepEqual(user.data.content.map(part => part.type), ['text', 'image'])
    h.end()
    await running
  } finally { h.runtime.dispose() }
})

test('Pi stays warm, commits authoritative text/reasoning/tools and resumes the exact native identity', async () => {
  const h = host()
  const run = h.submit(); await admitted(h)
  h.delta('partial')
  h.emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'draft reasoning' } })
  h.emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse', content: [
    { type: 'thinking', thinking: 'final reasoning' }, { type: 'text', text: 'using read' },
  ] } })
  h.emit({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'read', args: { path: 'README.md' } })
  h.emit({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'read', isError: true, result: { content: [{ type: 'text', text: 'denied' }] } })
  h.end('final answer'); await run
  assert.equal(h.mappings.get(h.id).pending, false)
  assert.ok(h.shared.events.some(event => event.type === 'assistant/message' && event.data.message.content.some(part => part.text === 'final reasoning')))
  assert.ok(h.shared.events.some(event => event.type === 'tool/result' && event.data.message.isError))
  assert.ok(h.shared.events.some(event => event.type === 'turn/end' && event.data.reason.kind === 'completed'))
  const again = h.submit(); await tick(); await tick(); h.end('second'); await again
  assert.equal(h.starts(), 1)
  const savedId = h.mappings.get(h.id).storedId
  const resumed = host(h.shared); await resumed.runtime.start()
  assert.equal(resumed.mappings.get(h.id).storedId, savedId)
  assert.equal(resumed.requests.some(([type]) => type === 'prompt'), false)
  h.runtime.dispose(); resumed.runtime.dispose()
})

test('idle Pi restoration tolerates the untouched Plan Mode shutdown snapshot without resending', async () => {
  const h = host()
  const run = h.submit(); await admitted(h)
  h.end(); await run
  const saved = structuredClone(h.mappings.get(h.id))
  h.runtime.dispose()
  h.shared.native.push({ type: 'custom', customType: 'plan-mode-state', id: '3', parentId: '2',
    data: { enabled: false, awaitingAction: false } })
  h.shared.native.push({ type: 'custom', customType: 'plan-mode-state', id: '4', parentId: '3',
    data: { enabled: false, awaitingAction: false } })
  const restored = host(h.shared)
  try {
    await restored.runtime.start()
    assert.equal((await restored.runtime.readSettings()).status, 'ready')
    assert.equal(restored.mappings.get(h.id).storedId, saved.storedId)
    assert.equal(restored.mappings.get(h.id).pending, false)
    assert.equal(restored.requests.some(([type]) => type === 'prompt'), false)
    assert.equal(h.shared.native.filter(entry => entry.role === 'user').length, 1)
  } finally { restored.runtime.dispose() }
})

test('idle Pi restoration accepts an unchanged pre-normalization fingerprint', async () => {
  const h = host()
  const run = h.submit(); await admitted(h)
  h.end(); await run
  h.runtime.dispose()
  h.shared.native.push({ type: 'custom', customType: 'plan-mode-state', id: '3', parentId: '2',
    data: { enabled: false, awaitingAction: false } })
  // Persisted by the old raw-entry comparison, before idle Plan Mode normalization.
  const fingerprint = 'aa164fd3baf024810a7551b38e5d019f4bc26a8a7e727f9aa6e75f814ff85450'
  await h.mappings.put(h.id, { ...h.mappings.get(h.id), fingerprint })
  const restored = host(h.shared)
  try {
    await restored.runtime.start()
    assert.equal((await restored.runtime.readSettings()).status, 'ready')
    assert.equal(restored.requests.some(([type]) => type === 'prompt'), false)
    assert.notEqual(restored.mappings.get(h.id).fingerprint, fingerprint)
    assert.equal(restored.mappings.get(h.id).pending, false)
  } finally { restored.runtime.dispose() }
})

test('legacy Pi snapshots also restore after another untouched Plan Mode shutdown', async () => {
  const h = host()
  const run = h.submit(); await admitted(h)
  h.end(); await run
  h.runtime.dispose()
  h.shared.native.push({ type: 'custom', customType: 'plan-mode-state', id: '3', parentId: '2',
    data: { enabled: false, awaitingAction: false } })
  await h.mappings.put(h.id, { ...h.mappings.get(h.id),
    fingerprint: 'aa164fd3baf024810a7551b38e5d019f4bc26a8a7e727f9aa6e75f814ff85450' })
  h.shared.native.push({ type: 'custom', customType: 'plan-mode-state', id: '4', parentId: '3',
    data: { enabled: false, awaitingAction: false } })
  const restored = host(h.shared)
  try {
    await restored.runtime.start()
    assert.equal((await restored.runtime.readSettings()).status, 'ready')
    assert.equal(restored.requests.some(([type]) => type === 'prompt'), false)
    assert.equal(restored.mappings.get(h.id).pending, false)
  } finally { restored.runtime.dispose() }
})

test('idle Plan Mode compatibility never admits actual custom state changes or clears their guard', async () => {
  const h = host()
  const run = h.submit(); await admitted(h)
  h.end(); await run
  h.runtime.dispose()
  const saved = structuredClone(h.mappings.get(h.id))
  for (const data of [{ enabled: true, awaitingAction: false },
    { enabled: false, awaitingAction: false, pendingImplementationRuntime: { version: 1, thinkingLevel: 'high' } }]) {
    const shared = structuredClone(h.shared)
    shared.native.push({ type: 'custom', customType: 'plan-mode-state', id: '3', parentId: '2', data })
    const restored = host(shared)
    try {
      await assert.rejects(restored.runtime.start(), /canonical history changed/)
      assert.equal((await restored.runtime.readSettings()).recoveryRequired, true)
      assert.deepEqual(restored.mappings.get(h.id), saved)
      assert.equal(restored.requests.some(([type]) => type === 'prompt' || type === 'set_thinking_level'), false)
    } finally { restored.runtime.dispose() }
  }
})

test('live terminal chunks never follow their durable assistant settlement', async () => {
  const h = host()
  const run = h.submit(); await admitted(h)
  h.delta('prefix'); await tick()
  h.end('answer'); await run
  const settled = h.shared.events.find(event => event.type === 'assistant/message')
  assert.ok(h.frames.filter(frame => frame.type === 'chunk').every(frame => frame.emittedAfterSeq < settled.seq),
    'late live chunks cause native conversation Context non-appended Match failures')
  h.runtime.dispose()
})

test('Pi checkpoints are durable before visible deltas and an exit preserves uncertainty without fabricated completion', async () => {
  let release
  const barrier = new Promise(resolve => { release = resolve })
  const h = host(undefined, { writeBarrier: barrier })
  const run = h.submit(); await admitted(h)
  h.delta('survives')
  await tick()
  assert.equal(h.frames.length, 0)
  release(); await tick()
  assert.equal(h.mappings.get(h.id).checkpoint.text, 'survives')
  assert.ok(h.frames.some(frame => frame.type === 'chunk'))
  h.client.close(); await assert.rejects(run, /child lost/)
  assert.equal(h.mappings.get(h.id).pending, true)
  assert.equal(h.shared.events.some(event => event.type === 'turn/end'), false)
  assert.equal(h.shared.events.some(event => event.type === 'assistant/message'), false)
  const settings = await h.runtime.readSettings()
  assert.equal(settings.recoveryRequired, true)
  assert.equal(settings.checkpoint.text, 'survives')
  const restored = host(h.shared)
  await assert.rejects(restored.submit(), /unknown/)
  assert.equal(restored.starts(), 0)
  h.runtime.dispose(); restored.runtime.dispose()
})

test('Pi bounds only its cached preview while preserving large live and completed output', async () => {
  const h = host()
  const text = 'x'.repeat(1_000_001)
  const run = h.submit().catch(error => error)
  await admitted(h)
  try {
    h.delta(text)
    await tick()
    const checkpoint = h.mappings.get(h.id).checkpoint
    assert(checkpoint.text.length <= 1_000_000)
    assert.match(checkpoint.text, /Cached preview truncated/)
    assert.equal(h.client.closed, false)
    assert.equal(h.frames.find(frame => frame.chunk?.type === 'text-delta').chunk.text, text)
    h.end(text)
    await run
    assert.equal(h.shared.events.find(event => event.type === 'assistant/message').data.message.content[0].text, text)
    assert.equal(h.mappings.get(h.id).pending, false)
  } finally { h.runtime.dispose(); await run }
})

test('Pi Stop clears queues before abort, preserves final prefix and records aborted, not failed', async () => {
  const h = host()
  const controller = new AbortController()
  const run = h.submit(controller.signal); await admitted(h)
  h.delta('short prefix'); controller.abort(); await run
  assert.deepEqual(h.requests.filter(([type]) => ['clear_queue', 'abort'].includes(type)).map(([type]) => type), ['clear_queue', 'abort'])
  assert.equal(h.shared.events.find(event => event.type === 'turn/end').data.reason.kind, 'aborted')
  assert.equal(h.shared.events.find(event => event.type === 'assistant/message').data.message.content[0].text, 'authoritative prefix')
  assert.equal(h.mappings.get(h.id).pending, false)
  h.runtime.dispose()
})

test('Pi model/history mismatch and an unknown prompt response never fall back or resend', async () => {
  const wrong = host(undefined, { wrongModel: true })
  await assert.rejects(wrong.submit(), /selected model/)
  assert.equal(wrong.requests.some(([type]) => type === 'prompt'), false)
  wrong.runtime.dispose()
  const h = host(undefined, { promptFailure: true })
  await assert.rejects(h.submit(), /lost prompt response/)
  assert.equal(h.mappings.get(h.id).pending, true)
  await assert.rejects(h.submit(), /unknown/)
  assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 1)
  h.runtime.dispose()
})

test('Pi provider failures settle as errors and do not claim successful completion', async () => {
  const h = host()
  const run = h.submit(); await admitted(h)
  h.end('', 'error'); await run
  assert.equal(h.shared.events.find(event => event.type === 'turn/end').data.reason.kind, 'error')
  assert.equal(h.mappings.get(h.id).pending, false)
  h.runtime.dispose()
})

test('Pi provider error stays failed when an extension aborts the loop at agent_end', async () => {
  const h = host()
  try {
    const run = h.submit(); await admitted(h)
    h.emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'Managed ChatGPT request failed', content: [] } })
    h.emit({ type: 'agent_settled', aborted: true })
    await run
    const reason = h.shared.events.find(event => event.type === 'turn/end').data.reason
    assert.equal(reason.kind, 'error', 'native loop abort after provider failure is not a user Stop')
    assert.equal(reason.error.message, 'Managed ChatGPT request failed')
    assert.equal(h.mappings.get(h.id).pending, false, 'native settlement remains separate from central request uncertainty')
  } finally { h.runtime.dispose() }
})

test('Pi effort changes cannot bless divergent history or bypass the recovery gate', async () => {
  const h = host()
  await h.runtime.start()
  const saved = structuredClone(h.mappings.get(h.id))
  const setters = h.requests.filter(([type]) => type === 'set_thinking_level').length
  h.shared.native.push({ type: 'message', id: '1', parentId: null, role: 'user', content: 'external input' })
  await assert.rejects(h.runtime.setReasoning('high'), /history|recovery/)
  assert.equal(h.requests.filter(([type]) => type === 'set_thinking_level').length, setters)
  assert.deepEqual(h.mappings.get(h.id), saved)
  assert.equal(h.shared.views.get(h.id).modelRoute.reasoningEffort, 'off')
  assert.equal((await h.runtime.readSettings()).recoveryRequired, true)
  h.shared.native.length = 0
  await assert.rejects(h.runtime.setReasoning('high'), /recovery/)
  await assert.rejects(h.submit(), /unknown|recovery/)
  assert.equal(h.requests.some(([type]) => type === 'prompt'), false)
  h.runtime.dispose()
})

for (const model of ['plan@registration/a', 'cmdc/deepseek-v4.1-flash']) test(`selecting a discovered effort rebinds ${model} in the same Pi session`, async () => {
  const h = host(undefined, { pi: { localModels: true }, setModelAddsEntry: true })
  try {
    await h.runtime.start()
    await h.runtime.setModel({ model, provider: 'pshermes', efforts: ['off'] })
    let stale = true
    const request = h.client.request.bind(h.client)
    h.client.request = async (type, args) => {
      if (type === 'pshermes/pi-models') return [{ id: model, levels: ['high'] }]
      if (type === 'get_state') {
        const state = await request(type, args)
        state.model.reasoning = !stale
        return state
      }
      if (type === 'set_model') {
        assert.deepEqual(args, { provider: 'pshermes', modelId: model }); stale = false
      }
      if (stale && type === 'set_thinking_level') return request(type, { level: 'off' })
      return request(type, args)
    }
    assert.deepEqual(await h.runtime.setReasoning('high', ['high']), { reasoningEffort: 'high' })
    assert.equal(h.shared.views.get(h.id).modelRoute.model, model)
    assert.equal(h.starts(), 1)
  } finally { h.runtime.dispose() }
})

test('Pi effort changes stay session-scoped, while dialogs require an explicit valid response', async () => {
  const h = host(); await h.runtime.start()
  await h.runtime.setReasoning('high')
  assert.equal(h.shared.views.get(h.id).modelRoute.reasoningEffort, 'high')
  await assert.rejects(h.runtime.setReasoning('medium'), /Unsupported/)
  h.ui({ id: 'd1', method: 'select', title: 'Permission', options: ['Allow', 'Block'] })
  assert.equal((await h.runtime.readSettings()).dialogs.length, 1)
  assert.equal(h.requests.some(([type]) => type === 'ui'), false)
  await assert.rejects(h.runtime.respondUI({ id: 'd1', value: 'unlisted', cancelled: false }), /invalid/)
  await h.runtime.respondUI({ id: 'd1', value: 'Block', cancelled: false })
  assert.equal((await h.runtime.readSettings()).dialogs.length, 0)
  await assert.rejects(h.runtime.respondUI({ id: 'd1', cancelled: true }), /available/)
  assert.equal(h.requests.filter(([type]) => type === 'ui').length, 1)
  h.runtime.dispose()
})

test('Pi native question answers use the existing RPC response once, with no automatic approval', async () => {
  const asked = []
  let answer
  const h = host(undefined, { askUI: (dialog, signal) => {
    asked.push({ dialog, signal })
    return new Promise(resolve => { answer = resolve })
  } })
  await h.runtime.start()
  h.ui({ id: 'native', method: 'select', title: 'Choose', options: ['A', 'B'] })
  await tick()
  assert.equal(asked.length, 1)
  assert.equal(h.requests.some(([type]) => type === 'ui'), false)
  answer({ cancelled: false, value: 'B' })
  await tick()
  assert.deepEqual(h.requests.filter(([type]) => type === 'ui'), [['ui', { id: 'native', value: 'B' }]])
  assert.equal(asked[0].signal.aborted, true, 'answer closes the native question lifetime')
  await assert.rejects(h.runtime.respondUI({ id: 'native', cancelled: true }), /available/)
  h.ui({ id: 'custom', method: 'select', title: 'Choose', options: ['A', 'B'] })
  await tick()
  answer({ cancelled: false, value: 'Typed alternative' })
  await tick()
  assert.deepEqual(h.requests.filter(([type]) => type === 'ui').at(-1), ['ui', { id: 'custom', value: 'Typed alternative' }])
  h.runtime.dispose()
})

test('Pi questions close on timeout, child loss and disposal without a late answer', async () => {
  for (const end of ['timeout', 'exit', 'dispose']) {
    let signal
    let answer
    const h = host(undefined, { askUI: (_dialog, lifetime) => {
      signal = lifetime
      return new Promise(resolve => { answer = resolve })
    } })
    await h.runtime.start()
    h.ui({ id: 'pending', method: 'input', title: 'Enter', ...(end === 'timeout' ? { timeout: 10 } : {}) })
    await tick()
    if (end === 'timeout') await new Promise(resolve => setTimeout(resolve, 25))
    else if (end === 'exit') h.client.close()
    else h.runtime.dispose()
    assert.equal(signal.aborted, true, end)
    answer({ cancelled: false, value: 'too late' })
    await tick()
    assert.equal(h.requests.some(([type]) => type === 'ui'), false, end)
    h.runtime.dispose()
  }
})

test('Stop dismisses a native Pi question and sends cancellation, never an approval', async () => {
  let signal
  const h = host(undefined, { askUI: (_dialog, lifetime) => { signal = lifetime; return new Promise(() => {}) } })
  const stop = new AbortController()
  const run = h.submit(stop.signal)
  await admitted(h)
  h.ui({ id: 'stop', method: 'confirm', title: 'Allow?' })
  await tick()
  stop.abort()
  await run
  assert.equal(signal.aborted, true)
  assert.deepEqual(h.requests.find(([type]) => type === 'ui'), ['ui', { id: 'stop', cancelled: true }])
  assert.equal(h.mappings.get(h.id).pending, false)
  h.runtime.dispose()
})

test('unavailable native question service reports failure and cancels rather than approving', async () => {
  const errors = []
  const h = host(undefined, { askUI: async () => { throw new Error('NO_PROVIDER') }, onError: error => errors.push(error) })
  await h.runtime.start()
  h.ui({ id: 'missing', method: 'confirm', title: 'Allow?' })
  await tick()
  assert.match(errors[0].message, /NO_PROVIDER/)
  assert.deepEqual(h.requests.find(([type]) => type === 'ui'), ['ui', { id: 'missing', cancelled: true }])
  h.runtime.dispose()
})

test('Pi keeps long and silent turns alive until native completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const h = host()
  const run = h.submit().catch(error => error)
  await admitted(h)
  try {
    t.mock.timers.tick(120_000)
    h.ui({ id: 'first', method: 'confirm', title: 'Approve?' })
    t.mock.timers.tick(900_000)
    await tick()
    assert.equal(h.client.closed, false, 'waiting for a human must not exhaust the turn budget')
    await h.runtime.respondUI({ id: 'first', confirmed: true, cancelled: false })
    t.mock.timers.tick(200_000)
    h.ui({ id: 'second', method: 'input', title: 'Details?' })
    t.mock.timers.tick(900_000)
    await tick()
    assert.equal(h.client.closed, false)
    await h.runtime.respondUI({ id: 'second', cancelled: true })
    t.mock.timers.tick(279_999)
    await tick()
    assert.equal(h.client.closed, false)
    t.mock.timers.tick(86_400_000)
    await tick()
    assert.equal(h.client.closed, false, 'elapsed time is not evidence of failed execution')
    h.end('long task completed')
    await run
    assert.equal(h.starts(), 1)
    assert.equal(h.mappings.get(h.id).pending, false)
    assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 1)
  } finally { h.runtime.dispose(); await run }
})

test('Pi question expiry remains effective without terminating the surrounding turn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const h = host()
  const run = h.submit().catch(error => error)
  await admitted(h)
  try {
    t.mock.timers.tick(60_000)
    h.ui({ id: 'first', method: 'confirm', title: 'Approve?' })
    h.ui({ id: 'last', method: 'input', title: 'Details?', timeout: 1_800_000 })
    await assert.rejects(h.runtime.respondUI({ id: 'first', cancelled: false }), /invalid/)
    t.mock.timers.tick(900_000)
    await tick()
    assert.equal(h.client.closed, false)
    await h.runtime.respondUI({ id: 'first', confirmed: true, cancelled: false })
    t.mock.timers.tick(899_999)
    await tick()
    assert.equal(h.client.closed, false, 'answering one question must not resume while another is open')
    t.mock.timers.tick(1)
    await tick()
    assert.deepEqual((await h.runtime.readSettings()).dialogs, [])
    await assert.rejects(h.runtime.respondUI({ id: 'last', value: 'late', cancelled: false }), /no longer available/)
    t.mock.timers.tick(86_400_000)
    await tick()
    assert.equal(h.client.closed, false)
    h.end('completed after question expiry')
    await run
    assert.equal(h.mappings.get(h.id).pending, false)
  } finally { h.runtime.dispose(); await run }
})

test('Pi completes native question waits and later long turns without a deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let answer
  const h = host(undefined, { askUI: () => new Promise(resolve => { answer = resolve }) })
  const run = h.submit().catch(error => error)
  await admitted(h)
  try {
    t.mock.timers.tick(500_000)
    h.ui({ id: 'approval', method: 'confirm', title: 'Proceed?' })
    await tick()
    t.mock.timers.tick(1_800_000)
    await tick()
    assert.equal(h.client.closed, false)
    answer({ confirmed: true, cancelled: false })
    await tick()
    assert.deepEqual(h.requests.find(([type]) => type === 'ui'), ['ui', { id: 'approval', confirmed: true }])
    t.mock.timers.tick(99_999)
    h.end('completed after approval')
    await run
    assert.equal(h.mappings.get(h.id).pending, false)
    const next = h.submit().catch(error => error)
    for (let i = 0; i < 30 && h.requests.filter(([type]) => type === 'prompt').length < 2; i++) await tick()
    assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 2)
    t.mock.timers.tick(86_400_000)
    await tick()
    assert.equal(h.client.closed, false)
    h.end('second long task completed')
    await next
    assert.equal(h.mappings.get(h.id).pending, false)
  } finally { h.runtime.dispose(); await run }
})

test('Pi discard keeps an unknown prefix, closes the turn and re-allows the same native session', async () => {
  const shared = { events: [], native: [], mappings: new Map(), views: new Map() }
  const first = host(shared)
  const run = first.submit().catch(() => {})
  await admitted(first)
  first.delta('partial pi prefix')
  await tick()
  const crashed = structuredClone(shared)
  first.runtime.dispose()
  await run
  const second = host(crashed, { pendingChildren: first.pendingChildren })
  try {
    assert.equal((await second.runtime.readSettings()).recoveryRequired, true)
    await assert.rejects(second.runtime.setReasoning('high'), /recovery/)
    await second.runtime.discard()
    const saved = crashed.mappings.get(second.id)
    assert.equal(saved.pending, false)
    assert.equal(saved.abandoned.reason, 'abandoned by user')
    assert.deepEqual(saved.abandoned.checkpoint, { turn: 1, text: 'partial pi prefix' })
    assert.equal(saved.checkpoint, undefined)
    assert.deepEqual(crashed.events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind), ['aborted'])
    assert.equal(crashed.events.some(event => event.type === 'assistant/message'), false)
    const nativeId = saved.storedId
    const after = await second.runtime.readSettings()
    assert.equal(after.recoveryRequired, undefined)
    assert.deepEqual(after.discarded.checkpoint, { turn: 1, text: 'partial pi prefix' })
    const again = second.submit()
    await admitted(second)
    second.delta('fresh pi prefix')
    await tick()
    assert.deepEqual((await second.runtime.readSettings()).discarded.checkpoint, { turn: 1, text: 'partial pi prefix' })
    second.end('fresh answer')
    await again
    assert.equal(crashed.mappings.get(second.id).storedId, nativeId)
    assert.deepEqual(crashed.events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind), ['aborted', 'completed'])
    assert.deepEqual(crashed.mappings.get(second.id).abandoned.checkpoint, { turn: 1, text: 'partial pi prefix' })
    await assert.rejects(second.runtime.discard(), /unknown-outcome/)
  } finally { second.runtime.dispose() }
})

test('Pi discard reconnects after a live child loss without replay and preserves its checkpoint', async () => {
  const h = host()
  const run = h.submit().catch(error => error)
  await admitted(h)
  h.delta('saved before child loss')
  await tick()
  const nativeId = h.mappings.get(h.id).storedId
  const native = structuredClone(h.shared.native)
  h.client.close()
  await run
  try {
    assert.equal((await h.runtime.readSettings()).recoveryRequired, true)
    await h.runtime.discard()
    assert.equal(h.starts(), 2)
    assert.equal(h.mappings.get(h.id).storedId, nativeId)
    assert.equal(h.mappings.get(h.id).pending, false)
    assert.deepEqual(h.mappings.get(h.id).abandoned.checkpoint, { turn: 1, text: 'saved before child loss' })
    assert.deepEqual(h.shared.native, native)
    assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 1)
    assert.equal(h.shared.events.filter(event => event.type === 'turn/end').length, 1)
  } finally { h.runtime.dispose() }
})

test('Pi discard recovers after a rejected normal startup without sending a prompt', async () => {
  const h = host(undefined, { pendingChildren: new Map([['native-id', async () => {}]]) })
  h.shared.mappings.set(h.id, { storedId: 'native-id', fingerprint: '', pending: true })
  try {
    await assert.rejects(h.runtime.listCommands(), /Previous Pi outcome is unknown/)
    assert.equal(h.starts(), 0)
    await h.runtime.discard()
    assert.equal(h.starts(), 1)
    assert.equal(h.mappings.get(h.id).storedId, 'native-id')
    assert.equal(h.mappings.get(h.id).pending, false)
    assert.equal(h.requests.some(([type]) => type === 'prompt'), false)
  } finally { h.runtime.dispose() }
})

test('Pi discard verifies the reconnected model before closing or clearing the unknown turn', async () => {
  const options = {}
  const h = host(undefined, options)
  const run = h.submit().catch(error => error)
  await admitted(h)
  h.delta('keep this prefix')
  await tick()
  h.client.close()
  await run
  const saved = structuredClone(h.mappings.get(h.id))
  const events = structuredClone(h.shared.events)
  options.wrongModel = true
  try {
    await assert.rejects(h.runtime.discard(), /identity, selected model or idle state/)
    assert.equal(h.starts(), 2)
    assert.deepEqual(h.mappings.get(h.id), saved)
    assert.deepEqual(h.shared.events, events)
    assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 1)
    options.wrongModel = false
    await h.runtime.discard()
    assert.equal(h.starts(), 3)
    assert.equal(h.mappings.get(h.id).pending, false)
  } finally { h.runtime.dispose() }
})

test('Pi discard never fabricates tool evidence, and refuses a call that only an assistant message advertised', async () => {
  const shared = { events: [], native: [], mappings: new Map(), views: new Map() }
  const first = host(shared)
  const run = first.submit().catch(() => {})
  await admitted(first)
  first.emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'text', text: 'using read' }] } })
  first.emit({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'read', args: { path: 'README.md' } })
  await tick(); await tick()
  const crashed = structuredClone(shared)
  first.runtime.dispose()
  await run
  const second = host(crashed, { pendingChildren: first.pendingChildren })
  try {
    // Pi records tool calls only at settlement, so a crash mid-tool leaves no local evidence.
    await second.runtime.discard()
    assert.equal(crashed.events.some(event => event.type === 'tool/result'), false)
    assert.equal(crashed.mappings.get(second.id).pending, false)
    assert.deepEqual(crashed.events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind), ['aborted'])
  } finally { second.runtime.dispose() }
})

test('Pi discard refuses a call that only an assistant message advertised', { skip: !process.env.PSHERMES_DSH_ENTRY }, async () => {
  const original = process.argv[1]
  process.argv[1] = process.env.PSHERMES_DSH_ENTRY
  const shared = { events: [], native: [], mappings: new Map(), views: new Map() }
  const first = host(shared)
  const run = first.submit().catch(() => {})
  await admitted(first)
  const crashed = structuredClone(shared)
  first.runtime.dispose()
  await run
  const advertised = crashed
  advertised.events.push({ seq: 900, type: 'turn/start', data: { turn: 1 } }, { seq: 901, type: 'step/start', data: { turn: 1, step: 1 } },
    { seq: 902, type: 'assistant/message', data: { turn: 1, step: 1,
      message: { id: 'm', role: 'assistant', content: [{ type: 'tool-call', id: 'pi:1:never', name: 'read', arguments: '{}' }] } } })
  advertised.mappings.set(first.id, { ...advertised.mappings.get(first.id), pending: true, abandoned: undefined })
  const third = host(advertised, { pendingChildren: first.pendingChildren })
  try {
    await assert.rejects(third.runtime.discard(), /never recorded as started|reconciliation/)
    assert.equal(advertised.events.filter(event => event.type === 'tool/result').length, 0)
    assert.equal(advertised.mappings.get(first.id).pending, true)
  } finally { third.runtime.dispose(); process.argv[1] = original }
})

test('Pi discard refuses without an unknown outcome or while a turn is running', async () => {
  const h = host()
  try {
    await assert.rejects(h.runtime.discard(), /unknown-outcome/)
    const run = h.submit().catch(() => {})
    await admitted(h)
    await assert.rejects(h.runtime.discard(), /busy|running/)
    h.end('done')
    await run
    assert.equal(h.mappings.get(h.id).pending, false)
  } finally { h.runtime.dispose() }
})

test('Pi deletion never starts a cold child and waits for a warm child to actually exit', async () => {
  const cold = host()
  await cold.runtime.prepareDeletion()
  assert.equal(cold.starts(), 0)
  await assert.rejects(cold.submit(), /disposed|delet/)
  const warm = host()
  await warm.runtime.start()
  let release
  warm.client.closeAndWait = () => new Promise(resolve => { release = () => { warm.client.close(); resolve() } })
  let finished = false
  const stopping = warm.runtime.prepareDeletion().then(() => { finished = true })
  await tick()
  assert.equal(finished, false)
  await assert.rejects(warm.submit(), /disposed|delet/)
  release()
  await stopping
  assert.equal(finished, true)
  assert.equal(warm.starts(), 1)
})

test('Pi RPC closeAndWait does not equate a closed transport with process exit', async () => {
  const child = new EventEmitter()
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough()
  child.kill = () => {}
  const client = connectPi(child)
  let exited = false
  const stopping = client.closeAndWait().then(() => { exited = true })
  await tick()
  assert.equal(client.closed, true)
  assert.equal(exited, false)
  child.emit('exit', 0)
  await stopping
  await client.closeAndWait()
  assert.equal(exited, true)
})

test('Pi transport preserves Unicode separators and correlates out-of-order responses; exit rejects pending requests', async () => {
  const child = new EventEmitter()
  child.stdout = new PassThrough(); child.stderr = new PassThrough()
  const sent = []
  child.stdin = new Writable({ write(data, _encoding, callback) { sent.push(JSON.parse(data.toString())); callback() } })
  child.kill = () => child.emit('exit', 1)
  const events = []
  const client = connectPi(child, { timeoutMs: 1000 })
  client.onEvent(event => events.push(event))
  const a = client.request('get_state'); const b = client.request('get_messages'); await tick()
  child.stdout.write(JSON.stringify({ type: 'response', id: sent[1].id, success: true, data: 'b' }) + '\r\n')
  const event = JSON.stringify({ type: 'message_update', text: 'a\u2028b\u2029c' }) + '\n'
  child.stdout.write(event.slice(0, 12)); child.stdout.write(event.slice(12))
  child.stdout.write(JSON.stringify({ type: 'response', id: sent[0].id, success: true, data: 'a' }) + '\n')
  assert.equal(await a, 'a'); assert.equal(await b, 'b')
  assert.equal(events[0].text, 'a\u2028b\u2029c')
  const pending = client.request('get_state'); child.emit('exit', 1)
  await assert.rejects(pending, /exited/)
})

test('Pi accepts large valid RPC records without treating a display budget as native failure', async () => {
  const child = new EventEmitter()
  child.stdout = new PassThrough(); child.stderr = new PassThrough()
  child.stdin = new Writable({ write(_data, _encoding, callback) { callback() } })
  let kills = 0
  child.kill = () => { kills++; child.emit('exit', 1) }
  const events = []
  const client = connectPi(child)
  client.onEvent(record => events.push(record))
  const text = 'x'.repeat(16_000_001)
  const line = JSON.stringify({type: 'message_update', text})
  for (let offset = 0; offset < line.length; offset += 64 * 1024) child.stdout.write(line.slice(offset, offset + 64 * 1024))
  child.stdout.write('\n' + JSON.stringify({type: 'agent_settled'}) + '\n')
  try {
    assert.equal(client.closed, false)
    assert.equal(kills, 0)
    assert.equal(events[0].text.length, text.length)
    assert.equal(events[1].type, 'agent_settled')
    child.stdout.write('not valid JSON\n')
    assert.equal(client.closed, true, 'malformed protocol must still fail closed')
    assert.equal(kills, 1)
  } finally { child.emit('exit', 1) }
})

test('Pi prompt acknowledgement can wait for a long native command while control requests stay bounded', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const child = new EventEmitter()
  child.stdout = new PassThrough(); child.stderr = new PassThrough()
  const sent = []
  child.stdin = new Writable({ write(data, _encoding, callback) { sent.push(JSON.parse(data.toString())); callback() } })
  child.kill = () => child.emit('exit', 1)
  const questions = []
  const client = connectPi(child, { onUI: question => questions.push(question) })
  const prompt = client.request('prompt', { message: '/long-command' }).catch(error => error)
  const control = client.request('get_state').catch(error => error)
  try {
    await tick()
    child.stdout.write(JSON.stringify({ type: 'extension_ui_request', id: 'question', method: 'confirm' }) + '\n')
    t.mock.timers.tick(86_400_000)
    await tick()
    assert.match((await control).message, /get_state timed out/)
    assert.equal(client.closed, false)
    assert.equal(questions.length, 1)
    child.stdout.write(JSON.stringify({ type: 'response', id: sent[0].id, success: true, data: { disposition: 'handled' } }) + '\n')
    assert.deepEqual(await prompt, { disposition: 'handled' })
    const interrupted = client.request('prompt', { message: '/other-command' })
    child.emit('exit', 1)
    await assert.rejects(interrupted, /exited/)
  } finally { child.emit('exit', 1); await prompt }
})

test('Pi owner endpoints preserve preset identity and reject forged dialog responses', async () => {
  const routes = new Map(); const views = new Map(); const published = []; const mounted = []; const replies = []
  const ctx = {
    effect: setup => setup(), connection: { fetch: { register: route => { routes.set(route.path, route); return () => {} } } },
    workspaceRegistry: { get: id => id === 'work' ? { path: '/work' } : undefined },
    sessionPersistence: { stat: async () => true },
    pshermesSessions: { publish: async (_ctx, view) => { published.push(view); return { dispose() {} } } },
    logger: () => ({ error() {} }),
  }
  const service = await installConversations(ctx, {}, {
    harness: 'pi', catalog: [{ model: 'glm', provider: 'river', reasoning: { efforts: [{ id: 'off' }] } }],
    defaultEntry: { model: 'glm', provider: 'river' },
    mappings: { views: () => [...views], rememberView: async (id, view) => views.set(id, view) },
    mount: async config => mounted.push(config), respondUI: async (id, input) => { replies.push([id, input]); return true },
  })
  const post = (path, body) => routes.get('/api/pshermes/pi/' + path).fetch(new Request('http://localhost/api/pshermes/pi/' + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  const response = await post('sessions', { workspaceId: 'work' }); assert.equal(response.status, 201)
  const { sessionId } = await response.json(); assert.match(sessionId, /^session-pshermes-pi-/)
  assert.equal(published[0].agentPreset, 'pshermes-pi-owned')
  assert.deepEqual(mounted[0].modelRoute, { model: 'glm', provider: 'river', reasoningEffort: 'off' })
  assert.equal((await post('ui-response', { sessionId: 'native', id: 'd', cancelled: true })).status, 400)
  assert.equal((await post('ui-response', { sessionId, id: 'd', cancelled: true, cwd: '/secret' })).status, 400)
  assert.equal(replies.length, 0)
  assert.equal((await post('ui-response', { sessionId, id: 'd', cancelled: true })).status, 200)
  assert.equal(routes.has('/api/pshermes/hermes/wordmark.svg'), false)
  const routed = await service.create('work', { model: 'glm', provider: 'river', reasoningEffort: 'high' })
  assert.match(routed.sessionId, /^session-pshermes-model-pi-/, 'model-driven Pi retains the pshermes mode label')
  assert.equal(published.at(-1).agentPreset, 'pshermes-pi-owned')
})

test('Pi receives skill instructions in the prompt while the display message keeps the typed text', async () => {
  const h = host()
  const run = h.runtime.submit({ requestId: 'r1', content: [{ type: 'text', text: '/alpha hello' }],
    instructions: ['<skill_content name="alpha">\nAlpha instructions.\n</skill_content>'], gestures: ['alpha'] })
  await admitted(h)
  const [, args] = h.requests.find(([type]) => type === 'prompt')
  assert.equal(args.message, '<skill_content name="alpha">\nAlpha instructions.\n</skill_content>\n\nhello')
  h.end('done'); await run
  const displayed = h.shared.events.filter(event => event.type === 'user/message')
  assert.equal(displayed.length, 2, 'the native skill link requires a separate skill-invocation context')
  assert.equal(displayed[0].data.content[0].text, '/alpha hello')
  assert.deepEqual(displayed[1].data.source, { kind: 'skill-invocation', name: 'alpha', form: 'instructions' })
  assert.equal(displayed[1].data.role, 'user')
  assert.equal(displayed[1].data.content[0].text, '<skill_content name="alpha">\nAlpha instructions.\n</skill_content>')
  assert.equal(displayed[1].surfaceOp, 'append')
  assert.ok(displayed[1].seq < h.shared.events.find(e => e.type === 'step/start').seq,
    'context must precede the first assistant step so Chat associates it with the user bubble')
  h.runtime.dispose()
})

test('Pi publishes its own command catalog and runs one through the prompt path', async () => {
  const h = host()
  assert.deepEqual(await h.runtime.listCommands(), [{ name: 'fix-tests', description: 'Fix failing tests' }])
  const run = h.runtime.runCommand('fix-tests', ' only the unit tests')
  await admitted(h)
  const [, args] = h.requests.find(([type]) => type === 'prompt')
  assert.equal(args.message, '/fix-tests only the unit tests')
  h.end('done')
  assert.deepEqual(await run, { kind: 'success', text: '/fix-tests completed; Pi returned no text (terminal-only UI is not available over RPC).' })
  h.runtime.dispose()
})
test('Pi Stop ends an unacknowledged command without claiming completion or replaying it', async () => {
  let finishCommand
  const h = host(undefined, { command: () => new Promise(resolve => { finishCommand = resolve }) })
  const controller = new AbortController()
  let outcome
  const run = h.runtime.runCommand('waiting', '', controller.signal).then(
    result => { outcome = { result } }, error => { outcome = { error } })
  try {
    await admitted(h)
    controller.abort()
    await tick()
    assert.ok(outcome?.error, 'Stop must end the command wait even when native abort emits no settlement')
    assert.match(outcome.error.message, /unknown.*recovery/i)
    assert.equal((await h.runtime.readSettings()).recoveryRequired, true)
    assert.equal(h.mappings.get(h.id).pending, true)
    assert.equal(h.shared.events.length, 0, 'a cancelled extension command is not a completed model turn')
    await assert.rejects(h.submit(), /unknown.*recovery/i)
    finishCommand({ disposition: 'handled' })
    await tick()
    assert.equal(h.mappings.get(h.id).pending, true, 'a late command response cannot clear uncertainty')
    assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 1)
    await h.runtime.discard()
    assert.equal((await h.runtime.readSettings()).recoveryRequired, undefined)
    assert.equal(h.mappings.get(h.id).pending, false)
    assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 1, 'discard must not replay the command')
  } finally { h.runtime.dispose(); await run }
})

test('Pi command results include native notifications, status, widgets and custom messages', async () => {
  const h = host(undefined, { command({ onUI, emit }) {
    onUI({ id: 'n', method: 'notify', message: 'Native status: enabled', notifyType: 'info' })
    onUI({ id: 's', method: 'setStatus', statusKey: 'test', statusText: '\u001b[32mHealthy\u001b[0m' })
    onUI({ id: 'w', method: 'setWidget', widgetKey: 'test', widgetLines: ['First line', 'Second line'] })
    emit({ type: 'message_end', message: { role: 'custom', content: [{ type: 'text', text: 'Custom command result' }] } })
    emit({ type: 'message_end', message: { role: 'custom', display: false, content: 'Private extension context' } })
    return { disposition: 'handled' }
  } })
  try {
    assert.deepEqual(await h.runtime.runCommand('status', ''), { kind: 'success',
      text: 'Native status: enabled\n\nHealthy\n\nFirst line\nSecond line\n\nCustom command result' })
    assert.equal(h.mappings.get(h.id).pending, false)
    assert.equal((await h.runtime.readSettings()).dialogs.length, 0, 'notifications are not reply-required dialogs')
    assert.equal(h.shared.events.some(e => e.type === 'assistant/message'), false, 'command output is not a fabricated assistant reply')
  } finally { h.runtime.dispose() }
})

test('Pi labels truncated command output and still reports errors arriving after the cap', async () => {
  for (const isError of [false, true]) {
    const h = host(undefined, { command: ({ onUI }) => {
      onUI({method: 'notify', message: 'x'.repeat(100_000)})
      onUI({method: 'notify', message: 'IMPORTANT-TAIL', notifyType: isError ? 'error' : 'info'})
      return {disposition: 'handled'}
    } })
    try {
      const result = await h.runtime.runCommand('large-output', '')
      assert.equal(result.kind, isError ? 'error' : 'success')
      assert.match(result.text, /Command output truncated/)
      assert.equal(result.text.startsWith('x'.repeat(100_000)), true)
      assert.equal(result.text.includes('IMPORTANT-TAIL'), false)
      assert.equal(h.mappings.get(h.id).pending, false)
    } finally { h.runtime.dispose() }
  }
})

test('Pi only labels command output truncated when visible text exceeds the cap', async () => {
  for (const size of [100_000, 100_001]) {
    const h = host(undefined, { command: ({ onUI }) => {
      onUI({ method: 'notify', message: `\u001b[32m${'x'.repeat(size)}\u001b[0m` })
      return { disposition: 'handled' }
    } })
    try {
      assert.deepEqual(await h.runtime.runCommand('large-output', ''), { kind: 'success',
        text: 'x'.repeat(100_000) + (size > 100_000 ? '\n\n[Command output truncated after 100,000 characters.]' : '') })
      assert.equal(h.mappings.get(h.id).pending, false)
    } finally { h.runtime.dispose() }
  }
})

test('Pi extension failures and error notifications become visible command errors without poisoning the next input', async () => {
  for (const type of ['extension_error', 'notify']) {
    const h = host(undefined, { command({ onUI, emit }) {
      if (type === 'extension_error') emit({ type, error: 'This command requires terminal UI', event: 'command' })
      else onUI({ id: 'bad', method: 'notify', notifyType: 'error', message: 'This command requires terminal UI' })
      return { disposition: 'handled' }
    } })
    try {
      assert.deepEqual(await h.runtime.runCommand('broken', ''), { kind: 'error', text: 'This command requires terminal UI' })
      assert.equal(h.mappings.get(h.id).pending, false)
      assert.equal(h.client.closed, false)
    } finally { h.runtime.dispose() }
  }
})

test('Pi write results become native diff metadata with native arguments', async () => {
  const h = host()
  const run = h.submit()
  await admitted(h)
  h.emit({ type: 'tool_execution_start', toolCallId: 't9', toolName: 'write', args: { path: 'n.txt', content: 'a\n' } })
  h.emit({ type: 'tool_execution_end', toolCallId: 't9', toolName: 'write', isError: false,
    result: { content: [{ type: 'text', text: 'Wrote n.txt' }], details: { pshermesChange: { nativeSessionId: 'pi-id', toolCallId: 't9', path: '/work/n.txt', before: null, after: 'a\n' } } } })
  h.end()
  await run
  const call = h.shared.events.find(event => event.type === 'tool/call')
  assert.deepEqual(JSON.parse(call.data.arguments), {file_path: '/work/n.txt', content: 'a\n'})
  const result = h.shared.events.find(event => event.type === 'tool/result')
  assert.equal(result.data.meta.operation, 'create')
  assert.deepEqual(result.data.meta.diffs, [{path: '/work/n.txt', oldText: null, newText: 'a\n'}])
  assert.equal(result.data.message.content[0].text, 'Wrote n.txt')
})

test('unverified and no-op Pi writes cannot trigger argument-derived addition counts', async () => {
  for (const record of [undefined, {path: '/work/n.txt', before: 'a\n', after: 'a\n'},
    {path: '/work/n.txt', reason: 'size-limit'}, {path: '/work/n.txt', reason: 'binary'}]) {
    const h = host()
    try {
      const run = h.submit(); await admitted(h)
      const args = {path: 'n.txt', content: 'a\n'}
      h.emit({type: 'tool_execution_start', toolCallId: 't1', toolName: 'write', args})
      h.emit({type: 'tool_execution_end', toolCallId: 't1', toolName: 'write', isError: false,
        result: {content: [{type: 'text', text: 'Native write completed'}], details: record ? {pshermesChange: record} : undefined}})
      h.end(); await run
      assert.deepEqual(JSON.parse(h.shared.events.find(event => event.type === 'tool/call').data.arguments), args,
        'without verified hunks, do not enable the stock write argument fallback')
      const result = h.shared.events.find(event => event.type === 'tool/result').data
      assert.equal(result.meta, undefined)
      assert.equal(result.message.isError, undefined, 'capture exclusions are not native tool failures')
      assert.match(result.message.content[0].text, /Native write completed/)
      assert.match(result.message.content[0].text, record && !record.reason ? /No file-content change/ : /evidence unavailable/)
    } finally {h.runtime.dispose()}
  }
})

test('a Pi newline-only write stays verified without enabling a guessed addition card', async () => {
  const h = host()
  try {
    const run = h.submit(); await admitted(h)
    h.emit({type: 'tool_execution_start', toolCallId: 'eof', toolName: 'write', args: {path: 'n.txt', content: 'a\n'}})
    h.emit({type: 'tool_execution_end', toolCallId: 'eof', toolName: 'write', isError: false,
      result: {content: [{type: 'text', text: 'Native write completed'}], details: {pshermesChange: {path: '/work/n.txt', before: 'a', after: 'a\n'}}}})
    h.end(); await run
    assert.deepEqual(JSON.parse(h.shared.events.find(event => event.type === 'tool/call').data.arguments), {path: 'n.txt', content: 'a\n'})
    assert.equal(h.mappings.get(h.id).pending, false)
  } finally {h.runtime.dispose()}
})

test('failed Pi tools keep their error status while proven applied evidence is labelled partial', async () => {
  const h = host()
  try {
    const run = h.submit(); await admitted(h)
    h.emit({type: 'tool_execution_start', toolCallId: 'partial', toolName: 'write', args: {path: 'n.txt', content: 'applied\n'}})
    h.emit({type: 'tool_execution_end', toolCallId: 'partial', toolName: 'write', isError: true,
      result: {content: [{type: 'text', text: 'Native operation aborted'}], details: {pshermesChange: {path: '/work/n.txt', before: null, after: 'applied\n', partial: true}}}})
    h.end('Stopped', 'aborted'); await run
    const result = h.shared.events.find(event => event.type === 'tool/result').data
    assert.equal(result.message.isError, true)
    assert.equal(result.meta.partial, true)
    assert.match(result.message.content[0].text, /Native operation aborted/)
    assert.match(result.message.content[0].text, /Partial file change/)
    assert.equal(h.shared.events.at(-1).data.reason.kind, 'aborted')
  } finally {h.runtime.dispose()}
})

test('a generic Pi tool keeps its arguments and records no meta', async () => {
  const h = host()
  const run = h.submit()
  await admitted(h)
  h.emit({ type: 'tool_execution_start', toolCallId: 't8', toolName: 'read', args: { path: 'README.md' } })
  h.emit({ type: 'tool_execution_end', toolCallId: 't8', toolName: 'read', isError: false, result: { content: [{ type: 'text', text: 'ok' }] } })
  h.end()
  await run
  const call = h.shared.events.find(event => event.type === 'tool/call')
  assert.deepEqual(JSON.parse(call.data.arguments), {path: 'README.md'})
  assert.equal(h.shared.events.find(event => event.type === 'tool/result').data.meta, undefined)
})

test('observed Pi changes reach the turn recorder before the turn closes', async () => {
  const recorded = []
  const h = host(undefined, {changes: {recordTurn: async input => { recorded.push(input) }}})
  const run = h.submit()
  await admitted(h)
  h.emit({ type: 'tool_execution_start', toolCallId: 't7', toolName: 'write', args: { path: 'n.txt', content: 'a\n' } })
  h.emit({ type: 'tool_execution_end', toolCallId: 't7', toolName: 'write', isError: false,
    result: { content: [{ type: 'text', text: 'Wrote n.txt' }], details: { pshermesChange: { path: '/work/n.txt', before: null, after: 'a\n' } } } })
  h.end()
  await run
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0].turn, 1)
  assert.deepEqual(recorded[0].records, [{ path: '/work/n.txt', before: null, after: 'a\n' }])
  assert.equal(h.shared.events.at(-1).type, 'turn/end', 'evidence is recorded before the turn closes')
})

test('steering sends the native steer behavior and keeps the user message durable', async () => {
  const h = host()
  try {
    const running = h.submit()
    await admitted(h)
    // The native boundary may arrive before the prompt acknowledgement resolves.
    const steering = h.runtime.steer({ requestId: 'steer-1', content: [{ type: 'text', text: 'correct this' }] })
    h.emit({ type: 'message_start', message: { role: 'user' } })
    await steering
    const [, prompt] = h.requests.filter(([type]) => type === 'prompt').at(-1)
    assert.equal(prompt.streamingBehavior, 'steer')
    assert.equal(prompt.message, 'correct this')
    await tick()
    const steered = h.shared.events.filter(event => event.type === 'user/message').at(-1)
    assert.equal(steered.data.source.rpcId, 'steer-1')
    assert.equal(steered.data.content[0].text, 'correct this')
    h.end()
    await running
    await assert.rejects(h.runtime.steer({ requestId: 'late', content: [{ type: 'text', text: 'x' }] }), /no admitted turn/)
  } finally { h.runtime.dispose() }
})

test('a recovery-required refusal is tagged as not dispatched so the queue survives', async () => {
  const h = host()
  h.shared.mappings.set(h.id, { storedId: 'native-id', fingerprint: '', pending: true })
  try {
    const error = await h.runtime.submit({ requestId: 'r1', content: [{ type: 'text', text: 'hello' }] }).catch(caught => caught)
    assert.match(error.message, /recovery required, no resend/)
    assert.equal(error.notDispatched, true)
    assert.equal(h.requests.some(([type]) => type === 'prompt'), false)
  } finally { h.runtime.dispose() }
})

test('an unreadable attachment batch is tagged as not dispatched', async () => {
  const h = host(undefined, { attachments: { async readImage() { throw new Error('image is too large') } } })
  try {
    const error = await h.runtime.submit({ requestId: 'r1',
      content: [{ type: 'image', attachment: { attachmentId: 'a', mediaType: 'image/png', bytes: 3 } }] }).catch(caught => caught)
    assert.equal(error.message, 'image is too large')
    assert.equal(error.notDispatched, true)
    assert.equal(h.requests.some(([type]) => type === 'prompt'), false)
  } finally { h.runtime.dispose() }
})

test('a live Pi model change is applied, verified and persisted on the view', async () => {
  const h = host(undefined, { currentModel: undefined })
  try {
    await h.runtime.start()
    const selected = await h.runtime.setModel({ model: 'glm-air', provider: 'river',
      reasoningEffort: 'high', efforts: ['off', 'high'] })
    assert.deepEqual(selected, { model: 'glm-air', provider: 'river', reasoningEffort: 'high' })
    assert.deepEqual(h.requests.find(([type]) => type === 'set_model')[1], { provider: 'river', modelId: 'glm-air' })
    assert.equal(h.shared.views.get(h.id).modelRoute.model, 'glm-air')
    assert.equal(h.shared.views.get(h.id).modelRoute.provider, 'river')
    assert.equal(h.shared.views.get(h.id).modelRoute.reasoningEffort, 'high')
  } finally { h.runtime.dispose() }
})

test('Pi refuses a model change the runtime cannot apply, and keeps the view on the observed model', async () => {
  const rejected = host(undefined, { rejectSetModel: true })
  try {
    await rejected.runtime.start()
    await assert.rejects(rejected.runtime.setModel({ model: 'glm-air', provider: 'river', efforts: ['off'] }), /not found/i)
    assert.equal(rejected.shared.views.get(rejected.id).modelRoute.model, 'glm')
  } finally { rejected.runtime.dispose() }

  const stuck = host(undefined, { stuckModel: true })
  try {
    await stuck.runtime.start()
    await assert.rejects(stuck.runtime.setModel({ model: 'glm-air', provider: 'river', efforts: ['off'] }), /was not confirmed|not preserved/i)
    assert.equal(stuck.shared.views.get(stuck.id).modelRoute.model, 'glm', 'an unconfirmed switch never reaches the view')
    assert.equal((await stuck.runtime.readSettings()).recoveryRequired, true,
      'a runtime that keeps an unknown model requires reconciliation instead of pretending')
  } finally { stuck.runtime.dispose() }
})

test('Pi refuses a model change while a turn runs or an unknown outcome is pending', async () => {
  const h = host()
  try {
    await h.runtime.start()
    const running = h.submit()
    await admitted(h)
    await assert.rejects(h.runtime.setModel({ model: 'glm-air', provider: 'river', efforts: ['off'] }), /busy|running/i)
    h.end()
    await running
    assert.equal(h.requests.some(([type]) => type === 'set_model'), false, 'a refused change sends no native switch')
  } finally { h.runtime.dispose() }

  const unknown = host()
  try {
    unknown.shared.mappings.set(unknown.id, { storedId: 'native-id', fingerprint: '', pending: true })
    await assert.rejects(unknown.runtime.setModel({ model: 'glm-air', provider: 'river', efforts: ['off'] }),
      /recovery is required/)
    assert.equal(unknown.requests.some(([type]) => type === 'set_model'), false)
  } finally { unknown.runtime.dispose() }
})

test('a Pi model change that fails after the native switch still leaves the view on the model it runs', async () => {
  const h = host(undefined, { rejectThinkingLevel: true })
  try {
    await h.runtime.start()
    await assert.rejects(h.runtime.setModel({ model: 'glm-air', provider: 'river', efforts: ['off'] }), /thinking level/)
    // Native already runs glm-air; a view naming the old model would fail every later verification.
    assert.equal(h.shared.views.get(h.id).modelRoute.model, 'glm-air')
    assert.equal(h.shared.views.get(h.id).modelRoute.provider, 'river')
    assert.equal((await h.runtime.readSettings()).selectedModel, 'glm-air')
  } finally { h.runtime.dispose() }
})

test('switching to a managed route closes the child built for the previous route', async () => {
  const h = host(undefined, { pi: { centralAuthenticationProvider: 'openai' } })
  try {
    await h.runtime.start()
    const failure = await h.runtime.setModel({ model: 'gpt-6.1-sol', provider: 'openai', efforts: ['off'] })
      .catch(error => error)
    // Without a configured registry this test cannot authenticate, but the stale child must be gone.
    assert.ok(failure instanceof Error, 'the managed route needs credentials this test does not provide')
    assert.equal(h.client.closed, true, 'a child built for the API-key route is never reused for the managed one')
    assert.equal(h.shared.views.get(h.id).modelRoute.provider, 'openai')
  } finally { h.runtime.dispose() }
})

for (const confirmed of [true, false]) test(`Pi auth-changing switch across apply waits for ${confirmed ? 'confirmed' : 'unverifiable'} predecessor exit`, async t => {
  const f = await applyFixture(t)
  const verified = [], exit = Promise.withResolvers(), retiring = Promise.withResolvers(), waiting = Promise.withResolvers()
  const pi = { centralAuthenticationProvider: 'openai' }
  const waitForApply = f.engine.waitForApply
  t.mock.method(f.engine, 'waitForApply', () => { waiting.resolve(); return waitForApply() })
  const h = host(undefined, { pi, applyEngine: f.engine, piSpawnGeneration: () => f.engine.piGeneration,
    piSpawnVerified: async gen => { verified.push(gen); await f.engine.piSpawnVerified(gen) },
    closeAndWait: async () => { retiring.resolve(); if (!await exit.promise) throw new Error('unknown exit') } })
  await h.runtime.start()
  let apply
  const updateView = h.mappings.updateView
  h.mappings.updateView = async (...args) => {
    await updateView(...args)
    await setPending(f.directory, 'pi', 'model')
    apply = f.engine.requestApply()
    await f.entered
  }
  const switching = h.runtime.setModel({ model: 'target', provider: 'openai', efforts: ['off'] })
  try {
    await Promise.race([waiting.promise, switching.then(() => assert.fail('switch did not wait for apply'))])
    // The published replacement route uses an API key; no real credentials needed at spawn.
    delete pi.centralAuthenticationProvider
    f.release()
    assert.equal((await apply).ok, true)
    await Promise.race([retiring.promise, switching.then(() => assert.fail('replacement ran without confirmed exit'))])
    assert.equal(h.starts(), 1)
    assert.deepEqual(verified, [0])
    assert.equal((await readPending(f.directory)).holds.pi, 'model')
    exit.resolve(confirmed)
    if (confirmed) {
      assert.equal((await switching).model, 'target')
      assert.equal(h.starts(), 2)
      assert.deepEqual(verified, [0, 1])
      assert.equal((await readPending(f.directory)).holds.pi, 'none')
    } else {
      await assert.rejects(switching, /Pi child exit could not be verified/)
      assert.equal((await h.runtime.readSettings()).recoveryRequired, true)
      await assert.rejects(h.submit(), /recovery required/)
      pi.centralAuthenticationProvider = 'openai'
      await assert.rejects(h.runtime.setModel({ model: 'glm', provider: 'river' }), /recovery is required/)
      assert.equal(h.starts(), 1)
      assert.deepEqual(verified, [0])
      assert.equal((await readPending(f.directory)).holds.pi, 'model')
    }
  } finally { f.release(); exit.resolve(false); await switching.catch(() => {}); h.runtime.dispose() }
})

test('a managed-route restart already holds a target-valid effort, never the replaced model’s', async () => {
  const h = host(undefined, { pi: { centralAuthenticationProvider: 'openai' }, rejectEffortFor: ['gpt-6.1-sol'] })
  try {
    await h.runtime.start()
    const failure = await h.runtime.setModel({ model: 'gpt-6.1-sol', provider: 'openai',
      efforts: ['high'], reasoningEffort: 'high' }).catch(error => error)
    // The target rejects `off`; a restart that still carried the old effort would fail on startup,
    // and would retain the rejected start promise for every later call.
    assert.doesNotMatch(String(failure?.message), /unsupported thinking level/)
    assert.equal(h.shared.views.get(h.id).modelRoute.reasoningEffort, 'high')
    assert.equal(h.shared.views.get(h.id).modelRoute.model, 'gpt-6.1-sol')
  } finally { h.runtime.dispose() }
})

test('a managed-route restart accepts the history its own switch already changed', async () => {
  const h = host(undefined, { pi: { centralAuthenticationProvider: 'openai' }, setModelAddsEntry: true })
  try {
    await h.runtime.start()
    const before = h.shared.mappings.get(h.id).fingerprint
    await h.runtime.setModel({ model: 'gpt-6.1-sol', provider: 'openai', efforts: ['off'] }).catch(() => {})
    // set_model appended a native entry, so the checkpoint must follow it before the restart;
    // otherwise that restart compares the new history with the pre-switch fingerprint and refuses.
    assert.notEqual(h.shared.mappings.get(h.id).fingerprint, before)
    assert.equal(h.shared.native.at(-1).type, 'model_change')
  } finally { h.runtime.dispose() }
})

test('a failed managed-route admission is recoverable instead of poisoning every later call', async () => {
  const h = host(undefined, { pi: { centralAuthenticationProvider: 'openai' } })
  try {
    await h.runtime.start()
    const failure = await h.runtime.setModel({ model: 'gpt-6.1-sol', provider: 'openai', efforts: ['off'] })
      .catch(error => error)
    // No registry is configured, so the managed child can never be admitted here.
    assert.ok(failure instanceof Error)
    const settings = await h.runtime.readSettings()
    assert.equal(settings.status, 'unavailable', 'the owner sees the failed admission')
    // Switching back to the route the child can start must work without a reload.
    const back = await h.runtime.setModel({ model: 'glm-air', provider: 'river', efforts: ['off'] }).catch(error => error)
    assert.equal(back?.model, 'glm-air', String(back?.message ?? ''))
    assert.equal((await h.runtime.readSettings()).selectedModel, 'glm-air')
  } finally { h.runtime.dispose() }
})


test('a history mismatch is not repairable by only changing the route', async () => {
  // The guard requires send()'s failure: a native edit after a settled turn.
  const shared = { events: [], native: [], mappings: new Map(), views: new Map() }
  const h = host(shared)
  const run = h.submit(); await admitted(h)
  h.end('first'); await run
  h.runtime.dispose()
  // The fake derives leafId from the entry count, so the new entry must be that leaf.
  shared.native.push({ type: 'custom', id: String(shared.native.length + 1),
    parentId: String(shared.native.length), customType: 'other', data: {} })
  const restored = host(shared, { pi: { centralAuthenticationProvider: 'openai' } })
  try {
    // Both gates refuse the same edit; a start-time refusal is equally unrepairable by route.
    const blocked = await restored.runtime.start().catch(error => error)
    assert.match(String(blocked?.message), /canonical history changed/)
    assert.equal((await restored.runtime.readSettings()).recoveryRequired, true)
    // Crossing the credential boundary must not be mistaken for a failed admission.
    const across = await restored.runtime.setModel({ model: 'gpt-6.1-sol', provider: 'openai', efforts: ['off'] })
      .catch(error => error)
    assert.ok(across instanceof Error, 'a history mismatch is never a route-only repair')
    assert.equal((await restored.runtime.readSettings()).recoveryRequired, true)
  } finally { restored.runtime.dispose() }
})

test('the reported system prompt is exposed as observed context, not inferred', async () => {
  let seen
  const h = host(undefined, { captureStart: args => { seen = args } })
  try {
    await h.runtime.start()
    assert.equal((await h.runtime.readSettings()).nativeContext, undefined, 'nothing is claimed before Pi reports')
    // Exactly what the child extension sends over IPC.
    seen.onContext({ type: 'pshermes/pi-context', systemPrompt: 'You are Pi.', toolNames: ['read'], capturedAt: 1, truncated: false })
    const settings = await h.runtime.readSettings()
    assert.equal(settings.nativeContext.systemPrompt, 'You are Pi.')
    assert.deepEqual(settings.nativeContext.toolNames, ['read'])
    assert.equal(settings.nativeContext.truncated, false)
  } finally { h.runtime.dispose() }
})

test('the rendered system prompt is recorded so Trajectory can show what Pi sent', async () => {
  let seen
  const h = host(undefined, { captureStart: args => { seen = args } })
  try {
    await h.runtime.start()
    seen.onContext({ type: 'pshermes/pi-context', systemPrompt: 'You are Pi.', toolNames: ['read'], capturedAt: 1, truncated: false })
    const run = h.submit(); await admitted(h)
    h.end('done'); await run
    const system = h.shared.events.filter(event => event.type === 'system/message')
    assert.equal(system.length, 1, 'the turn records the system prompt Pi rendered')
    assert.equal(system[0].data.message.content[0].text, 'You are Pi.')
    assert.equal(system[0].data.turn, 1)
    // The owner's message still follows it, so the surface order stays truthful.
    const order = h.shared.events.filter(event => ['system/message', 'user/message'].includes(event.type)).map(event => event.type)
    assert.deepEqual(order, ['system/message', 'user/message'])
  } finally { h.runtime.dispose() }
})

test('a turn without a reported prompt records no system node rather than inventing one', async () => {
  const h = host()
  try {
    await h.runtime.start()
    const run = h.submit(); await admitted(h)
    h.end('done'); await run
    assert.equal(h.shared.events.some(event => event.type === 'system/message'), false)
  } finally { h.runtime.dispose() }
})

test('Pi’s own usage rides the settlement as the buckets dsh folds', async () => {
  const h = host(undefined, { messageUsage: { input: 30075, output: 11, cacheRead: 4, cacheWrite: 2, totalTokens: 30086 }, messageDurationMs: 2480 })
  try {
    const run = h.submit(); await admitted(h)
    h.end('done'); await run
    const settled = h.shared.events.filter(event => event.type === 'assistant/message').at(-1)
    assert.deepEqual(settled.data.usage, { inputTokens: 30075, outputTokens: 11,
      cacheReadTokens: 4, cacheWriteTokens: 2 })
    // Pi measured the call itself, so the duration is native and labelled as such.
    assert.deepEqual(settled.data.timing, { durationMs: 2480, durationSource: 'native' })
  } finally { h.runtime.dispose() }
})

test('a Pi attempt that reports no usage leaves the field off the settlement', async () => {
  const h = host()
  try {
    const run = h.submit(); await admitted(h)
    h.end('done'); await run
    const settled = h.shared.events.filter(event => event.type === 'assistant/message').at(-1)
    assert.equal('usage' in settled.data, false, 'unknown usage is never reported as zero')
  } finally { h.runtime.dispose() }
})

test('Pi’s own retry is announced where dsh closes the usage slot', async () => {
  const h = host()
  try {
    const run = h.submit(); await admitted(h)
    // Pi reports its retry decision; pshermes only forwards it and adds no retry of its own.
    h.emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 500, errorMessage: 'overloaded' })
    h.end('recovered'); await run
    const retry = h.shared.events.filter(event => event.type === 'llm/retry-started').at(-1)
    assert.ok(retry, 'a retry event reaches the durable log')
    assert.equal(retry.data.turn, 1)
  } finally { h.runtime.dispose() }
})

test('manual compaction refuses a turn whose outcome is unknown', async () => {
  const h = host()
  try {
    const run = h.submit(); await admitted(h)
    // A running turn has already written pending, so the unknown-outcome guard speaks first.
    await assert.rejects(h.runtime.compact(), /unknown-outcome turn|busy or disposed/)
    h.end('done'); await run
  } finally { h.runtime.dispose() }
})

test('manual compaction refuses a disposed Pi', async () => {
  const h = host()
  await h.runtime.start()
  h.runtime.dispose()
  await assert.rejects(h.runtime.compact(), /busy or disposed/)
})

test('manual compaction asks Pi for it and reconciles the fingerprint from a verified read', async () => {
  const h = host()
  try {
    await h.runtime.start()
    h.shared.compacted = 0
    const result = await h.runtime.compact()
    assert.equal(h.shared.compacted, 1, 'Pi was asked to compact')
    assert.equal(result.compacted, true)
    assert.equal((await h.runtime.readSettings()).recoveryRequired, undefined)
  } finally { h.runtime.dispose() }
})

test('a compaction Pi refused leaves the view needing reconciliation, not silently rebaselined', async () => {
  const h = host(undefined, { rejectCompact: true })
  try {
    await h.runtime.start()
    await assert.rejects(h.runtime.compact(), /compaction refused/)
  } finally { h.runtime.dispose() }
})

test('the turn end says whether its usage total is complete', async () => {
  const h = host(undefined, { messageUsage: { input: 10, output: 2 } })
  try {
    const run = h.submit(); await admitted(h)
    h.end('done'); await run
    const end = h.shared.events.filter(event => event.type === 'turn/end').at(-1)
    assert.deepEqual(end.data.usageAccounting, { attributed: 1, unattributed: 0, complete: true })
  } finally { h.runtime.dispose() }
})

test('a turn with no attributed attempt reports an incomplete total, never zero', async () => {
  const h = host()
  try {
    const run = h.submit(); await admitted(h)
    h.end('done'); await run
    const end = h.shared.events.filter(event => event.type === 'turn/end').at(-1)
    assert.deepEqual(end.data.usageAccounting, { attributed: 0, unattributed: 1, complete: false })
  } finally { h.runtime.dispose() }
})

test('the recorded system prompt carries a producer-owned source kind', async () => {
  let seen
  const h = host(undefined, { captureStart: args => { seen = args } })
  try {
    await h.runtime.start()
    seen.onContext({ type: 'pshermes/pi-context', systemPrompt: 'You are a coding assistant.', capturedAt: 1, truncated: false })
    const run = h.submit(); await admitted(h)
    h.end('done'); await run
    const system = h.shared.events.find(event => event.type === 'system/message')
    assert.ok(system, 'a system node was recorded')
    // dsh's v4 decoder refuses a message with no source.kind, and refuses kind 'plugin';
    // a stored log without one makes the whole session unreadable on the next Host start.
    assert.equal(system.data.message.source?.kind, 'system-prompt')
  } finally { h.runtime.dispose() }
})

test('compaction waits for a startup already in progress instead of failing', async () => {
  const h = host(undefined, { slowStart: 30 })
  try {
    // readSettings() is what opens Pi in the background; compaction must not race it.
    void h.runtime.readSettings()
    const result = await h.runtime.compact()
    assert.equal(result.compacted, true)
  } finally { h.runtime.dispose() }
})

test('compaction refuses when native history changed outside the view', async () => {
  const h = host()
  try {
    await h.runtime.start()
    // An external history change must be reconciled before compaction, never absorbed by it.
    h.shared.native.push({ type: 'message', id: String(h.shared.native.length + 1),
      parentId: h.shared.native.at(-1)?.id ?? null, role: 'user', content: 'external' })
    await assert.rejects(h.runtime.compact(), /history changed|reconciliation required/)
    assert.equal((await h.runtime.readSettings()).recoveryRequired, true)
  } finally { h.runtime.dispose() }
})

test('the recorded system prompt sits inside an open step, not between turn and step', async () => {
  let seen
  const h = host(undefined, { captureStart: args => { seen = args } })
  try {
    await h.runtime.start()
    seen.onContext({ type: 'pshermes/pi-context', systemPrompt: 'You are Pi.', capturedAt: 1, truncated: false })
    const run = h.submit(); await admitted(h)
    h.end('done'); await run
    // dsh's v4 decoder refuses a message that does not match an open turn and step, so the
    // system node must come after step/start or the whole stored log is unreadable.
    const order = h.shared.events.filter(event => ['turn/start', 'step/start', 'system/message', 'user/message'].includes(event.type)).map(event => event.type)
    assert.equal(order[0], 'turn/start')
    assert.ok(order.indexOf('step/start') < order.indexOf('system/message'),
      `system/message must follow an open step, got ${order.join(',')}`)
  } finally { h.runtime.dispose() }
})

test('Pi reports successful spawn verification with the generation captured before spawning', async () => {
  let generation = 1
  const verified = []
  const h = host(undefined, { piSpawnGeneration: () => generation,
    captureStart: () => { generation = 2 }, piSpawnVerified: async value => { verified.push(value) } })
  try {
    await h.runtime.start()
    assert.deepEqual(verified, [1], 'activation uses the generation captured at spawn, not a later edit')
    await h.runtime.start()
    assert.deepEqual(verified, [1, 2], 'a stale child must re-verify on the current generation')
    await h.runtime.start()
    assert.deepEqual(verified, [1, 2], 'reusing the same current child is not another activation')
    assert.ok(h.requests.some(([type]) => type === 'get_entries'))
  } finally { h.runtime.dispose() }
})

for (const recovery of ['turn-after-fresh-child', 'settings']) test(`Pi restarts a stale child after credential apply via ${recovery}`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-pi-generation-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pi = { environment: { KEY: 'old-credential' } }
  const engine = createApplyEngine({ directory, snapshot: { activate() {}, swap(fresh) { pi.environment = fresh.environments.pi } }, deps: {
    isIdle: async () => true,
    prepare: async () => ({ environments: { hermes: {}, pi: { KEY: 'new-credential' } },
      writes: [{ file: join(directory, 'dsh.yml'), content: 'staged configuration' }] }),
    publish: async () => {}, restartHermesBackend: async () => ({ ok: true }),
  } })
  const spawned = [], used = [], verified = []
  let activeKey, closed = 0
  const options = { pi, piSpawnGeneration: () => engine.piGeneration,
    piSpawnVerified: async generation => { verified.push(generation); await engine.piSpawnVerified(generation) },
    captureStart: args => { activeKey = args.environment.KEY; spawned.push(activeKey) },
    closeAndWait: async () => { closed++ },
    command: () => { used.push(activeKey); return { disposition: 'handled' } },
  }
  const a = host(undefined, options)
  const b = host(undefined, { pi, piSpawnGeneration: options.piSpawnGeneration, piSpawnVerified: options.piSpawnVerified })
  try {
    await a.submit()
    await setPending(directory, 'pi', 'credential')
    assert.equal((await engine.requestApply()).ok, true)
    assert.equal((await readPending(directory)).holds.pi, 'credential')
    if (recovery === 'turn-after-fresh-child') {
      await b.runtime.start()
      assert.equal((await readPending(directory)).holds.pi, 'none')
    } else {
      assert.equal((await a.runtime.readSettings()).status, 'starting')
      await a.runtime.start()
      assert.equal((await readPending(directory)).holds.pi, 'none', 'settings can release the hold without a turn')
      assert.equal(used.length, 1, 'settings never dispatches work')
    }
    await a.submit()
    assert.deepEqual(used, ['old-credential', 'new-credential'])
    assert.deepEqual(spawned, ['old-credential', 'new-credential'])
    assert.equal(closed, 1, 'old child exit verified before replacement')
    assert.equal(verified.at(-1), engine.piGeneration)
    await a.submit()
    assert.equal(a.starts(), 2, 'unchanged-generation warm turn does not restart')
  } finally { a.runtime.dispose(); b.runtime.dispose() }
})

test('Pi stale restart waits for the old process exit before spawning or admitting', async () => {
  let generation = 1
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const h = host(undefined, { piSpawnGeneration: () => generation,
    closeAndWait: async () => { entered.resolve(); await release.promise }, command: () => ({ disposition: 'handled' }) })
  let turn
  try {
    await h.runtime.start()
    generation++
    turn = h.submit()
    await tick()
    assert.equal(h.requests.some(([type]) => type === 'prompt'), false)
    await entered.promise
    assert.equal(h.starts(), 1)
    assert.equal((await h.runtime.readSettings()).status, 'starting')
    const sameOpening = h.runtime.start()
    release.resolve()
    await Promise.all([turn, sameOpening])
    assert.equal(h.starts(), 2)
    assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 1)
  } finally { release.resolve(); await turn?.catch(() => {}); h.runtime.dispose() }
})

test('Pi refuses a generation change during admission without leaving a pending turn', async () => {
  let generation = 1
  const h = host(undefined, { piSpawnGeneration: () => generation,
    captureStart: () => { generation = 2 }, command: () => ({ disposition: 'handled' }) })
  try {
    await assert.rejects(h.submit(), error => {
      assert.equal(error.notDispatched, true)
      assert.match(error.message, /configuration changed before admission/)
      return true
    })
    assert.equal(h.requests.some(([type]) => type === 'prompt'), false)
    assert.equal(h.mappings.get(h.id).pending, false)
    await h.submit()
    assert.equal(h.starts(), 2)
    assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 1)
  } finally { h.runtime.dispose() }
})

test('Pi refuses replacement after unconfirmed startup cleanup until process termination is verified', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-pi-cleanup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let terminated = false, confirmations = 0
  const verified = []
  const engine = createApplyEngine({ directory, snapshot: { activate() {}, swap() {} }, deps: {
    isIdle: async () => true, prepare: async () => ({ environments: { hermes: {} },
      writes: [{ file: join(directory, 'dsh.yml'), content: 'staged configuration' }] }),
    publish: async () => {}, restartHermesBackend: async () => ({ ok: true }),
  } })
  const options = { piSpawnGeneration: () => engine.piGeneration,
    piSpawnVerified: async generation => { verified.push(generation); await engine.piSpawnVerified(generation) },
    startFailure: Object.assign(new AggregateError([new Error('private admission'), new Error('private cleanup')],
      'Pi admission and child cleanup failed'), { code: 'pi/cleanup-unconfirmed', confirmStopped: async () => {
      confirmations++
      if (!terminated) throw new Error('private process state')
    } }),
  }
  const h = host(undefined, options)
  try {
    await assert.rejects(h.runtime.start(), error => {
      assert.equal(error.message, 'The previous Pi child could not be confirmed stopped; no prompt sent')
      assert.equal(error.notDispatched, true)
      assert.equal(JSON.stringify({ ...error, message: error.message, stack: error.stack }).includes('private'), false)
      return true
    })
    options.startFailure = undefined
    await setPending(directory, 'pi', 'credential')
    assert.equal((await engine.requestApply()).ok, true)
    await h.runtime.readSettings()
    await assert.rejects(h.runtime.start(), error => {
      assert.equal(error.message, 'The previous Pi child could not be confirmed stopped; no prompt sent')
      assert.equal(error.notDispatched, true)
      return true
    })
    assert.equal(h.starts(), 1, 'missing returned client is not proof of child exit')
    assert.deepEqual(verified, [])
    assert.equal((await readPending(directory)).holds.pi, 'credential')
    terminated = true
    await h.runtime.readSettings()
    await h.runtime.start()
    assert.ok(confirmations >= 2)
    assert.equal(h.starts(), 2)
    assert.deepEqual(verified, [engine.piGeneration])
    assert.equal((await readPending(directory)).holds.pi, 'none')
  } finally { h.runtime.dispose() }
})

test('Pi startup recovers through settings when apply switches API-key admission to managed authentication', async () => {
  const program = `
    import assert from 'node:assert/strict'
    import { mock } from 'node:test'
    import { queuedMappings } from ${JSON.stringify(new URL('../fixtures/queued-mappings.mjs', import.meta.url).href)}
    const identity = { clientId: 'private-client', subject: 'private-subject' }
    const binding = { ...identity, generation: 'auth-generation', registrationId: 'private-registration' }
    mock.module(${JSON.stringify(new URL('../src/central-auth.js', import.meta.url).href)}, { namedExports: {
      createCentralAuth: async () => ({ binding: async () => binding,
        resolve: async () => ({ generation: binding.generation, registrationId: binding.registrationId,
          accessToken: 'private-token', epoch: 0, expiresAt: Date.now() + 3600000 }) }),
    } })
    const { createPiRuntime } = await import(${JSON.stringify(new URL('../src/pi-runtime.js', import.meta.url).href)})
    const { authError } = await import(${JSON.stringify(new URL('../src/central-auth-store.js', import.meta.url).href)})
    let generation = 0, saved
    let pi = { centralAuthentication: false, environment: { KEY: 'old-private-token' } }
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), spawned = [], verified = []
    const mappings = queuedMappings({ get: () => saved, put: async (_id, value) => { saved = structuredClone(value) } })
    const runtime = createPiRuntime({ sessions: { get: () => ({ header: { cwd: '/private-work' } }) },
      sessionQuery: { readSession: async () => { entered.resolve(); await release.promise; return { events: [] } } } },
      { sessionId: 'fixture-session', modelRegistryDir: '/private-registry', efforts: ['off'],
        modelRoute: { provider: 'openai', model: 'fixture' }, get pi() { return pi } },
      { mappings, piSpawnGeneration: () => generation, piSpawnVerified: async value => verified.push(value),
        startPi: async args => {
          spawned.push(args)
          if (args.centralAuthentication && !args.environment.PSHERMES_PI_EXPECTED_IDENTITY) throw authError('account-changed')
          return { close() {}, request: async type => {
            if (type === 'get_state') return { sessionId: saved.storedId, model: { provider: 'openai', id: 'fixture' }, thinkingLevel: 'off' }
            if (type === 'get_entries') return { entries: [], leafId: null }
          } }
        } }, () => {})
    try {
      const opening = runtime.start()
      await entered.promise
      pi = { centralAuthentication: true, environment: { CURRENT: 'managed' } }
      generation++
      release.resolve()
      let refusal
      await assert.rejects(opening, error => { refusal = error; return true })
      await runtime.readSettings()
      await runtime.start()
      assert.equal((await runtime.readSettings()).status, 'ready', 'settings must retry rather than retain a rejected current-generation opening')
      assert.equal(refusal.message, 'Pi configuration changed during startup; retry on the current configuration')
      assert.equal(spawned.length, 1, 'the incoherent attempt must be refused before spawning')
      assert.equal(spawned[0].centralAuthentication, true)
      assert.deepEqual(JSON.parse(spawned[0].environment.PSHERMES_PI_EXPECTED_IDENTITY), identity)
      assert.equal(spawned[0].environment.CURRENT, 'managed')
      assert.equal(spawned[0].environment.KEY, undefined)
      assert.deepEqual(saved.accountIdentity, identity)
      assert.deepEqual(verified, [generation])
      for (const secret of [...Object.values(identity), binding.registrationId, 'private-token', '/private-registry']) {
        assert.equal(JSON.stringify({ message: refusal.message, stack: refusal.stack }).includes(secret), false)
      }
    } finally { release.resolve(); runtime.dispose() }
  `
  await promisify(execFile)(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', program], { timeout: 30000 })
})

test('Pi keeps an unchanged-generation warm child for ordinary turns', async () => {
  const verified = []
  const h = host(undefined, { piSpawnGeneration: () => 1,
    piSpawnVerified: async generation => verified.push(generation), command: () => ({ disposition: 'handled' }) })
  try {
    await h.submit()
    await h.submit()
    assert.equal(h.starts(), 1)
    assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 2)
    assert.deepEqual(verified, [1])
  } finally { h.runtime.dispose() }
})

for (const failure of ['exit', 'history']) test(`Pi stale restart refuses on unverifiable ${failure}`, async () => {
  let generation = 1
  const verified = []
  const h = host(undefined, { piSpawnGeneration: () => generation,
    piSpawnVerified: async value => verified.push(value),
    closeAndWait: async () => { if (failure === 'exit') throw new Error('private unsafe child diagnostics') },
    command: () => ({ disposition: 'handled' }) })
  try {
    await h.runtime.start()
    generation++
    if (failure === 'history') h.shared.native.push({ id: '1', parentId: null, type: 'message', content: 'external mutation' })
    await assert.rejects(h.submit(), error => {
      assert.equal(error.notDispatched, true)
      assert.match(error.message, failure === 'exit' ? /Pi child exit could not be verified; no prompt sent/ : /history changed/)
      assert.equal(error.message.includes('private'), false)
      return true
    })
    assert.deepEqual(verified, [1], 'failed restart cannot release a hold')
    assert.equal(h.requests.some(([type]) => type === 'prompt'), false)
    assert.equal(h.starts(), failure === 'exit' ? 1 : 2)
  } finally { h.runtime.dispose() }
})

test('Pi never reports activation when spawn identity verification fails', async () => {
  const h = host(undefined, { wrongModel: true, piSpawnGeneration: () => 1,
    piSpawnVerified: async () => assert.fail('unverified child must not clear a hold') })
  try { await assert.rejects(h.runtime.start(), /identity/) }
  finally { h.runtime.dispose() }
})

test('Pi submission owns deferred image preparation before a managed model switch', async () => {
  const program = `
    import assert from 'node:assert/strict'
    import { mock } from 'node:test'
    import { queuedMappings } from ${JSON.stringify(new URL('../fixtures/queued-mappings.mjs', import.meta.url).href)}
    let current = { clientId: 'private-client', subject: 'private-A', registrationId: 'private-registration', generation: 'first' }
    let resolutions = 0
    mock.module(${JSON.stringify(new URL('../src/central-auth.js', import.meta.url).href)}, { namedExports: {
      createCentralAuth: async () => ({ binding: async () => ({ ...current }), resolve: async () => {
        resolutions++
        return { generation: current.generation, registrationId: current.registrationId,
          accessToken: 'private-access', epoch: 0, expiresAt: Date.now() + 3600000 }
      } }),
    } })
    const { createPiRuntime } = await import(${JSON.stringify(new URL('../src/pi-runtime.js', import.meta.url).href)})
    let saved, view = { cwd: '/work' }, model = { id: 'original', provider: 'api-key' }, prompts = 0
    const pins = [], requests = []
    let retirements = 0
    const mappings = queuedMappings({ get: () => saved,
      put: async (_id, value) => { saved = structuredClone(value); pins.push(saved.accountIdentity) },
      views: () => [['session', view]], rememberView: async (_id, value) => { view = value } })
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    const ctx = { sessions: { get: () => ({ header: { cwd: '/work' }, append() {} }), flush: async () => {} },
      sessionQuery: { readSession: async () => ({ events: [] }) },
      attachments: { readImage: async () => { entered.resolve(); await release.promise; return { data: new Uint8Array([1]) } } } }
    const config = { sessionId: 'session', modelRegistryDir: '/private-registry', efforts: ['off'],
      modelRoute: { provider: 'api-key', model: 'original', reasoningEffort: 'off' }, pi: { centralAuthenticationProvider: 'openai' } }
    const deps = { mappings, startPi: async () => ({ close() {}, closeAndWait: async () => { retirements++ }, onEvent: () => () => {}, request: async (type, args) => {
      requests.push(type)
      if (type === 'get_state') return { sessionId: saved.storedId, model, thinkingLevel: 'off' }
      if (type === 'get_entries') return { entries: [], leafId: null }
      if (type === 'set_model') model = { id: args.modelId, provider: args.provider }
      if (type === 'prompt') { prompts++; return { disposition: 'handled' } }
    } }) }
    let runtime = createPiRuntime(ctx, config, deps, () => {})
    await runtime.start()
    const submission = runtime.submit({ content: [{ type: 'text', text: 'hello' },
      { type: 'image', attachment: { bytes: 1, mediaType: 'image/png', attachmentId: 'image' } }] })
    const target = { provider: 'openai', model: 'managed', reasoningEffort: 'off', efforts: ['off'] }
    try {
      await entered.promise
      await assert.rejects(runtime.setModel(target), /busy/)
      assert.equal(requests.includes('set_model'), false)
      release.resolve()
      await submission
      await runtime.setModel(target)
      assert.equal(retirements, 1)
      const identity = { clientId: current.clientId, subject: current.subject }
      assert.deepEqual(saved.accountIdentity, identity)
      const pinned = pins.findIndex(pin => pin !== undefined)
      assert(pinned >= 0)
      for (const pin of pins.slice(pinned)) assert.deepEqual(pin, identity)
      runtime.dispose()
      current = { ...current, subject: 'private-B', generation: 'second' }
      runtime = createPiRuntime(ctx, config, deps, () => {})
      const before = { resolutions, prompts, writes: pins.length }
      await assert.rejects(runtime.submit({ content: [{ type: 'text', text: 'refused' }] }), error => {
        assert.equal(error.code, 'auth/account-changed')
        assert.equal(error.message, 'The signed-in account changed. Start an explicit new session to continue.')
        const output = JSON.stringify({ ...error, message: error.message, stack: error.stack })
        for (const secret of [identity.clientId, identity.subject, current.subject, current.registrationId, '/private-registry']) assert.equal(output.includes(secret), false)
        return true
      })
      assert.deepEqual({ resolutions, prompts, writes: pins.length }, before)
      assert.deepEqual(saved.accountIdentity, identity)
    } finally { release.resolve(); await submission.catch(() => {}); runtime.dispose() }
  `
  await promisify(execFile)(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', program], { timeout: 30000 })
})

for (const failure of ['image-error', 'empty', 'already-aborted', 'aborted-during-image']) test(`Pi releases submission ownership after ${failure}`, async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const controller = new AbortController()
  const h = host(undefined, { attachments: { readImage: async () => {
    entered.resolve()
    if (failure === 'image-error') throw new Error('fixture image failed')
    await release.promise
    return { data: new Uint8Array([1]) }
  } } })
  try {
    if (failure === 'already-aborted') controller.abort()
    const input = h.runtime.submit({ signal: controller.signal, content: failure === 'empty' ? [] : [
      { type: 'text', text: 'hello' }, { type: 'image', attachment: { bytes: 1, mediaType: 'image/png' } },
    ] })
    if (failure === 'aborted-during-image') { await entered.promise; controller.abort(); release.resolve() }
    if (failure === 'empty') await assert.rejects(input, /message has no content/)
    else if (failure === 'image-error') await assert.rejects(input, /fixture image failed/)
    else await input
    await h.runtime.setModel({ model: 'other', provider: 'river', efforts: ['off'] })
    assert.equal(h.requests.some(([type]) => type === 'set_model'), true)
  } finally { release.resolve(); h.runtime.dispose() }
})

// Direct runtime admissions must not depend on the Agent's composer gate.
for (const warm of [false, true]) for (const operation of ['compact', 'runCommand', 'setModel', 'setReasoning']) {
  test(`pi pending hold refuses ${operation} before native requests (${warm ? 'warm' : 'cold'})`, async t => {
    const calls = []
    const holdGate = async name => { calls.push(name); return admissionHoldMessage({ pi: 'credential' }, name) }
    const h = host(undefined, { holdGate, command: () => ({ disposition: 'handled' }) })
    t.after(() => h.runtime.dispose())
    if (warm) { await h.runtime.start() }
    const before = structuredClone(h.requests)
    const result = await (operation === 'runCommand' ? h.runtime.runCommand('status', '')
      : operation === 'setModel' ? h.runtime.setModel({ model: 'other', provider: 'river', efforts: ['off'], reasoningEffort: 'off' })
      : operation === 'setReasoning' ? h.runtime.setReasoning('off') : h.runtime.compact()).catch(error => error)
    assert.deepEqual(h.requests, before, 'no inference, configuration write, or startup request while held')
    assert.equal(result.message, admissionHoldMessage({ pi: 'credential' }, 'pi').message)
    assert.deepEqual(calls, ['pi'])
  })
}

for (const legacy of [false, true]) test(`pi auxiliary admissions work with ${legacy ? 'undefined holdGate' : 'no hold'}`, async t => {
  const calls = []
  const holdGate = legacy ? undefined : async name => { calls.push(name) }
  const h = host(undefined, { holdGate, command: () => ({ disposition: 'handled' }) })
  t.after(() => h.runtime.dispose())
  assert.equal((await h.runtime.compact()).compacted, true)
  await h.runtime.runCommand('status', '')
  assert.equal((await h.runtime.setModel({ model: 'other', provider: 'river', efforts: ['off'], reasoningEffort: 'off' })).model, 'other')
  assert.deepEqual(await h.runtime.setReasoning('off'), { reasoningEffort: 'off' })
  const methods = h.requests.map(([type]) => type)
  for (const method of Object.values({ compact: 'compact', runCommand: 'prompt', setModel: 'set_model', setReasoning: 'set_thinking_level' })) assert.ok(methods.includes(method), method)
  assert.deepEqual(calls, legacy ? [] : Array(4).fill('pi'))
})

test('pi pending hold leaves settings, command catalog and discard available', async t => {
  const calls = []
  const holdGate = async name => { calls.push(name); return admissionHoldMessage({ pi: 'credential' }, name) }
  const h = host(undefined, { holdGate, command: () => ({ disposition: 'handled' }) })
  t.after(() => h.runtime.dispose())
  await h.runtime.start()
  assert.equal((await h.runtime.readSettings()).status, 'ready')
  assert.ok((await h.runtime.listCommands()).length > 0)
  h.pendingChildren.set(h.mappings.get(h.id).storedId, h.client.closeAndWait.bind(h.client))
  await h.mappings.update(h.id, current => ({ ...current, pending: true }))
  assert.equal((await h.runtime.readSettings()).recoveryRequired, true)
  assert.deepEqual(await h.runtime.discard(), { discarded: true })
  assert.equal((await h.runtime.readSettings()).status, 'ready')
  assert.deepEqual(calls, [], 'inspection and recovery must not consult the pending hold')
  const methods = h.requests.map(([type]) => type)
  assert.equal(methods.some(method => ['compact', 'prompt'].includes(method)), false)
})

for (const unreadable of [false, true]) test(`pi direct submit refuses ${unreadable ? 'unreadable pending state' : 'a credential hold'} as not dispatched`, async t => {
  const calls = []
  const hold = admissionHoldMessage({ pi: 'credential' }, 'pi')
  const failure = new Error('Pending state is unavailable')
  const holdGate = async name => { calls.push(name); if (unreadable) throw failure; return hold }
  const h = host(undefined, { holdGate, command: () => ({ disposition: 'handled' }) })
  t.after(() => h.runtime.dispose())
  await assert.rejects(h.runtime.submit({ content: [{ type: 'text', text: 'hello' }] }), error => {
    assert.equal(error.message, unreadable ? failure.message : hold.message)
    assert.equal(error.notDispatched, true)
    return true
  })
  assert.deepEqual(h.requests, [])
  assert.deepEqual(calls, ['pi'])
})

test('apply lease: a previously admitted turn finishes before any restart', async t => {
  const f = await applyFixture(t)
  f.release()
  const h = host(undefined, { applyEngine: f.engine })
  t.after(() => h.runtime.dispose())
  const turn = h.submit()
  await admitted(h)
  const result = await f.engine.requestApply()
  h.end(); await turn
  assert.equal(result.ok, false)
  assert.equal(f.restarts(), 0)
  assert.equal((await f.engine.requestApply()).ok, true)
})

for (const phase of ['prepare', 'publish', 'restart', 'idle', 'second apply']) {
  test(`apply lease: ${phase} exit leaves admission usable`, async t => {
    const f = await applyFixture(t, phase === 'second apply' ? 'prepare' : phase, phase !== 'second apply')
    const h = host(undefined, { applyEngine: f.engine, command: () => ({ disposition: 'handled' }) })
    t.after(() => h.runtime.dispose())
    const first = f.engine.requestApply()
    await f.entered
    if (phase === 'second apply') assert.deepEqual(await f.engine.requestApply(), { ok: false, error: 'Configuration apply is already running' })
    const outcome = await h.submit().then(() => undefined, e => e)
    let released = false
    const waiting = f.engine.waitForApply().then(() => { released = true })
    await tick()
    assert.equal(released, false, 'waiter cannot proceed while the owner is still applying')
    f.release()
    const result = await first
    await waiting
    if (phase === 'restart') assert.equal(result.perRuntime.hermes, 'failed')
    else assert.equal(result.ok, phase === 'second apply')
    assert.equal(outcome?.notDispatched, true)
    assert.match(outcome.message, /wait for the apply to finish/i)
    assert.deepEqual(h.requests, [])
    await h.submit()
    assert.equal(h.requests.filter(([type]) => type === 'prompt').length, 1)
    await f.engine.waitForApply()
  })
}

test('apply lease: legacy admission and warm inspection work while managed turn refusal precedes the hold', async t => {
  const f = await applyFixture(t)
  const h = host(undefined, { applyEngine: f.engine, holdGate: () => ({ message: 'apply configuration' }) })
  const legacy = host(undefined, { command: () => ({ disposition: 'handled' }) })
  t.after(() => { h.runtime.dispose(); legacy.runtime.dispose() })
  await h.runtime.start()
  const apply = f.engine.requestApply(); await f.entered
  await legacy.submit()
  assert.equal((await h.runtime.readSettings()).status, 'ready')
  assert.ok((await h.runtime.listCommands()).length)
  const before = [...h.requests]
  const error = await h.submit().catch(e => e)
  f.release(); await apply
  assert.match(error.message, /wait for the apply to finish/i)
  assert.deepEqual(h.requests, before)
  await assert.rejects(h.submit(), /apply configuration/)
})

test('apply lease: cold settings return immediately without scheduling a Pi spawn', async t => {
  const f = await applyFixture(t)
  const h = host(undefined, { applyEngine: f.engine })
  t.after(() => h.runtime.dispose())
  const apply = f.engine.requestApply(); await f.entered
  const status = await h.runtime.readSettings()
  f.release(); await apply; await tick()
  assert.equal(status.status, 'not-started')
  assert.equal(h.starts(), 0)
})

test('apply lease: deferred cold catalog verifies the published Pi generation and clears its hold', async t => {
  const f = await applyFixture(t)
  await setPending(f.directory, 'pi', 'model')
  const h = host(undefined, { applyEngine: f.engine, piSpawnGeneration: () => f.engine.piGeneration,
    piSpawnVerified: generation => f.engine.piSpawnVerified(generation) })
  t.after(() => h.runtime.dispose())
  const apply = f.engine.requestApply(); await f.entered
  const catalog = h.runtime.listCommands()
  await tick()
  const startsBeforeRelease = h.starts()
  f.release()
  assert.equal((await apply).perRuntime.pi, 'applied-at-next-spawn')
  assert.ok((await catalog).length)
  assert.equal((await readPending(f.directory)).holds.pi, 'none')
  assert.deepEqual(f.activated, ['hermes', 'pi'])
  assert.equal(startsBeforeRelease, 0)
  assert.equal(h.starts(), 1)
})

test('apply lease: Pi discard waits even through failed apply then recovers', async t => {
  const f = await applyFixture(t, 'publish', true)
  const h = host(undefined, { applyEngine: f.engine })
  t.after(() => h.runtime.dispose())
  await h.runtime.start()
  h.pendingChildren.set(h.mappings.get(h.id).storedId, h.client.closeAndWait.bind(h.client))
  await h.mappings.update(h.id, current => ({ ...current, pending: true }))
  const apply = f.engine.requestApply(); await f.entered
  const discard = h.runtime.discard(); await tick()
  const beforeRelease = h.starts()
  f.release(); assert.equal((await apply).ok, false)
  assert.deepEqual(await discard, { discarded: true })
  assert.equal(beforeRelease, 1); assert.equal(h.starts(), 2)
})

for (const failure of [false, true]) test(`apply lease: startup blocks apply and releases on ${failure ? 'pre-client throw' : 'verification'}`, async t => {
  const f = await applyFixture(t); f.release()
  const h = host(undefined, { applyEngine: f.engine, startFailure: failure && new Error('start failed') })
  t.after(() => h.runtime.dispose())
  const start = h.runtime.start().then(() => 'ready', () => 'failed')
  const apply = f.engine.requestApply()
  assert.equal(await start, failure ? 'failed' : 'ready')
  assert.equal((await apply).ok, false)
  assert.equal(f.restarts(), 0)
  assert.equal((await f.engine.requestApply()).ok, true)
})

for (const op of ['setModel', 'setReasoning', 'compact']) test(`direct Pi ${op} does not lease the async hold check`, async t => {
  const f = await applyFixture(t); f.release()
  const gate = Promise.withResolvers()
  const h = host(undefined, { applyEngine: f.engine, holdGate: () => gate.promise })
  t.after(() => h.runtime.dispose())
  await h.runtime.start()
  const operation = h.runtime[op](op === 'setModel' ? { model: 'other', provider: 'river', efforts: ['off'] } : 'off')
  const apply = await f.engine.requestApply()
  gate.resolve(); await operation
  assert.equal(apply.ok, true)
  assert.equal(f.restarts(), 1)
})


for (const remount of [false, true]) test(`Pi discard waits for original process retirement (${remount ? 'remount' : 'same mount'})`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-exit-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let prepares = 0, publishes = 0
  const shared = { events: [], native: [], mappings: new Map(), views: new Map() }
  const { deps: { isIdle } } = applyWiring({ agents: { list: () => [] }, piMappings: { entries: () => [...shared.mappings] } })
  const engine = createApplyEngine({ directory, snapshot: { swap() {}, activate() {} }, deps: { isIdle,
    prepare: () => { prepares++; return { writes: [], environments: { hermes: {} } } },
    publish: () => { publishes++ }, restartHermesBackend: () => ({ ok: true }),
  } })
  const exit = Promise.withResolvers()
  let waits = 0
  const first = host(shared, { applyEngine: engine, promptFailure: true, closeAndWait: () => { waits++; return exit.promise } })
  await assert.rejects(first.submit(), /lost prompt response/)
  assert.equal(first.client.closed, true)
  if (remount) first.runtime.dispose()
  const h = remount ? host(first.shared, { applyEngine: engine, pendingChildren: first.pendingChildren }) : first
  t.after(() => h.runtime.dispose())
  const starts = h.starts()
  const discard = h.runtime.discard()
  await tick()
  try {
    assert.equal(h.starts(), starts, 'must not spawn a replacement on a closed pipe')
    assert.equal(waits, 1)
    assert.equal(h.mappings.get(h.id).pending, true)
    assert.equal((await engine.requestApply()).ok, false)
    assert.deepEqual([prepares, publishes], [0, 0])
  } finally { exit.resolve(); await discard }
  assert.equal((await engine.requestApply()).ok, true)
  assert.deepEqual([prepares, publishes], [1, 1])
})

test('Pi discard keeps unknown outcome if original process evidence is missing or unverified', async () => {
  const first = host(undefined, { promptFailure: true, closeAndWait: async () => { throw new Error('not confirmed') } })
  await assert.rejects(first.submit(), /lost prompt response/)
  first.runtime.dispose()
  for (const pendingChildren of [first.pendingChildren, new Map()]) {
    const h = host(first.shared, { pendingChildren })
    try {
      await assert.rejects(h.runtime.discard(), /previous Pi child|Pi child exit/i)
      assert.equal(h.starts(), 0)
      assert.equal(h.mappings.get(h.id).pending, true)
    } finally { h.runtime.dispose() }
  }
})


for (const inherited of [true, false]) test(`Pi discard without exit evidence: ${inherited ? 'inherited' : 'current'} pending row`, async t => {
  const inheritedPending = new Map(inherited ? [['session-pshermes-pi-test', () => false]] : [])
  const h = host(undefined, { inheritedPending })
  t.after(() => h.runtime.dispose())
  h.shared.mappings.set(h.id, { storedId: 'native-id', fingerprint: '', pending: true })
  await assert.rejects(h.submit(), /unknown/)
  if (!inherited) {
    await assert.rejects(h.runtime.discard(), /previous Pi child exit cannot be verified/)
    assert.equal(h.starts(), 0)
    assert.equal(h.mappings.get(h.id).pending, true)
    return
  }
  assert.deepEqual(await h.runtime.discard(), { discarded: true })
  assert.equal(h.mappings.get(h.id).pending, false)
  assert.equal(inheritedPending.has(h.id), false, 'a later turn on this conversation must not inherit the exemption')
  const turn = h.submit(); await admitted(h); h.end(); await turn
  assert.equal(h.mappings.get(h.id).storedId, 'native-id')
})

async function inheritedRecovery(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'pi-recovery-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const id = 'session-pshermes-pi-test'
  const row = { storedId: 'native-id', fingerprint: '', pending: true }
  const shared = { events: [], native: [], mappings: new Map([[id, row]]), views: new Map() }
  const pendingChildren = new Map()
  const { inheritedPi: inheritedPending, deps: { isIdle } } = applyWiring({ agents: { list: () => [] },
    piMappings: { entries: () => [...shared.mappings] }, pendingChildren })
  let prepares = 0, publishes = 0
  const applyEngine = createApplyEngine({ directory, snapshot: { swap() {}, activate() {} }, deps: { isIdle,
    prepare: () => { prepares++; return { writes: [], environments: { hermes: {} } } },
    publish: () => { publishes++ }, restartHermesBackend: () => ({ ok: true }),
  } })
  const mount = () => {
    const h = host(shared, { ...options, applyEngine, inheritedPending, pendingChildren })
    t.after(() => h.runtime.dispose())
    return h
  }
  return { h: mount(), mount, inheritedPending, async checkApply(ok) {
    const before = [prepares, publishes]
    const result = await applyEngine.requestApply()
    assert.deepEqual([prepares - before[0], publishes - before[1]], ok ? [1, 1] : [0, 0])
    assert.equal(result.ok, ok)
  } }
}

test('inherited Pi discard retry must retire a child started by this Host', async t => {
  const { h, mount, inheritedPending, checkApply } = await inheritedRecovery(t, {
    wrongModel: true, closeAndWait: () => { throw new Error('not retired') },
  })
  await assert.rejects(h.runtime.discard(), /identity, selected model or idle state/)
  assert.equal(inheritedPending.has(h.id), true, 'failed recovery does not consume the exemption')
  await checkApply(false) // After the discard lease is released: idle must still see the child.
  h.runtime.dispose()
  await checkApply(false)
  const remount = mount()
  await checkApply(false)
  await assert.rejects(remount.runtime.discard(), /previous Pi child exit could not be verified/)
  assert.equal(remount.starts(), 0)
  assert.equal(h.mappings.get(h.id).pending, true)
})

test('inherited Pi recovery with undefined verifier blocks apply after remount', async t => {
  const { h, mount, checkApply } = await inheritedRecovery(t, { wrongModel: true })
  h.client.closeAndWait = undefined
  await assert.rejects(h.runtime.discard(), /identity, selected model or idle state/)
  assert.equal(h.pendingChildren.has('native-id'), true)
  assert.equal(h.pendingChildren.get('native-id'), undefined)
  h.runtime.dispose(); mount()
  await checkApply(false)
})

test('inherited Pi recovery failure before acquiring a child does not block apply', async t => {
  const { h, checkApply } = await inheritedRecovery(t, { startFailure: new Error('not spawned') })
  await assert.rejects(h.runtime.discard(), /not spawned/)
  assert.equal(h.pendingChildren.size, 0)
  await checkApply(true)
})

test('inherited Pi recovery predicate observes an inspection client without a retirement entry', async t => {
  const { h, checkApply } = await inheritedRecovery(t)
  // start normally refuses a pending row; isolate the independent live-client check.
  await h.mappings.update(h.id, row => ({ ...row, pending: false }))
  await h.runtime.listCommands()
  await h.mappings.update(h.id, row => ({ ...row, pending: true }))
  assert.equal(h.pendingChildren.size, 0)
  await checkApply(false)
})

test('inherited Pi recovery releases the getter only on commit; next unknown turn blocks apply', async t => {
  const { h, inheritedPending, checkApply } = await inheritedRecovery(t, { promptFailure: true })
  await h.runtime.discard()
  assert.equal(inheritedPending.has(h.id), false)
  await assert.rejects(h.submit(), /lost prompt response/)
  assert.equal(h.mappings.get(h.id).pending, true)
  await checkApply(false)
})


test('inherited Pi recovery blocks apply when the live-client getter throws', async t => {
  const { h, inheritedPending, checkApply } = await inheritedRecovery(t)
  inheritedPending.set(h.id, () => { throw new Error('client state unavailable') })
  await checkApply(false)
  await assert.rejects(h.runtime.discard(), /previous Pi child exit cannot be verified/)
  assert.equal(h.starts(), 0)
})
