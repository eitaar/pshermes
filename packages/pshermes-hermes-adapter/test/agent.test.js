import { installConversations } from '../src/conversations.js'
import { createApplyEngine } from '../src/apply-engine.js'
import { applyWiring } from '../fixtures/apply-lease.mjs'
import { queuedMappings } from '../fixtures/queued-mappings.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { mountAgent } from '../src/agent.js'
import { historyFingerprint } from '../src/mapping.js'

const sessionId = 'hermes-formal-test'
const message = text => ({ id: 'm-' + text, role: 'user', source: { kind: 'user', rpcId: 'rpc-' + text }, content: [{ type: 'text', text }] })

function state() { return { events: [], rows: [], mapping: new Map(), requests: [], serial: 0,
  inbox: { 'next-turn': [], 'next-step': [] } } }
async function host(shared = state(), overrides = {}, config = {}) {
  if (overrides.mappings) overrides = { ...overrides, mappings: queuedMappings(overrides.mappings) }
  const listeners = new Set()
  const emit = (type, payload, sid) => { for (const listener of [...listeners]) listener(type, payload, sid) }
  const notifications = []
  const registry = new Map([['ordinary', { id: 'ordinary' }]])
  const subscriptions = []
  const session = { id: sessionId, header: { cwd: process.cwd() }, append(type, data, options) {
    const event = { seq: shared.events.length, type, data, ...options }
    shared.events.push(event)
    // The Host's inbox projection folds these; the Agent must not keep its own copy.
    if (type === 'agent/inbox/spliced') {
      shared.inbox[data.target] = shared.inbox[data.target].toSpliced(data.start, data.removedCount ?? 0, ...data.inserted)
    }
    for (const handler of subscriptions) handler(session, event)
    return event
  } }
  let closed = false
  const gateway = {
    get closed() { return closed },
    onEvent(callback) { listeners.add(callback); return () => { listeners.delete(callback) } },
    async advertiseServerRequests() { return [] },
    onServerRequest() { return () => {} },
    respond() {},
    respondError() {},
    close() { closed = true },
    async request(method, params) {
      shared.requests.push({ method, params })
      if (method === 'session.create') {
        shared.effort = params.reasoning_effort ?? 'medium'
        return { session_id: 'live-' + ++shared.serial, stored_session_id: 'stored-1', info: overrides.nativeInfo }
      }
      if (method === 'session.resume') return { session_id: 'live-' + ++shared.serial, stored_session_id: params.session_id,
        running: overrides.resumeBusy === true, info: overrides.nativeInfo }
      if (method === 'session.usage' && overrides.readUsage) return overrides.readUsage(params)
      if (method === 'session.compress') {
        overrides.onCompress?.()
        if (overrides.rejectCompress) throw new Error('compression refused')
        shared.compressed = (shared.compressed ?? 0) + 1
        return { compressed: true }
      }
      if (method === 'session.history') return overrides.history?.()
        ?? { count: shared.rows.length, messages: structuredClone(shared.rows) }
      if (method === 'config.get') {
        if (overrides.rejectReasoningAfterModel && params.key === 'reasoning' && shared.model) throw new Error('reasoning is unavailable for this model')
        return { value: overrides.effortMismatch ? 'wrong' : params.session_id ? shared.effort ?? 'medium' : 'medium' }
      }
      if (method === 'config.set') {
        if (params.key === 'reasoning' && overrides.rejectReasoningSet) throw new Error('reasoning setter refused')
        if (params.key === 'model') {
          overrides.onModelSwitch?.()
          if (overrides.modelConfirmRequired) return { value: params.value, confirm_required: true, confirm_message: 'This model is expensive' }
          if (overrides.deferModelSwitch) return { value: params.value, deferred: true }
          // An explicit provider that cannot serve the model is an RPC error, as in the real gateway.
          if (overrides.rejectModelSwitch) throw new Error('model switch failed')
          if (!overrides.stuckModelSwitch) shared.model = overrides.otherModelApplied ? 'someone-else' : params.value.split(' ')[0]
          shared.provider = params.value.match(/--provider (\S+)/)?.[1] ?? shared.provider
          overrides.onModelSwitch?.(shared.model, shared.provider)
          return { value: params.value, scope: 'session' }
        }
        shared.effort = params.value
        return { value: params.value }
      }
      if (method === 'session.active_list') {
        if (overrides.missingActiveSession) return { sessions: [] }
        return { sessions: [{ id: 'live-' + shared.serial,
          session_key: shared.mapping.get(sessionId)?.storedId ?? 'stored-1',
          // `rowModel` is honoured even when null: the null/absent previous-model case needs an
          // explicitly model-less live row, which `??` would silently replace.
          model: 'rowModel' in shared ? shared.rowModel : shared.model ?? overrides.nativeInfo?.model,
          running: false }] }
      }
      if (method === 'session.interrupt') {
        setImmediate(() => emit('message.complete', { status: 'interrupted' }))
        return { status: 'interrupted' }
      }
      if (method === 'commands.catalog') {
        if (overrides.catalogFailure) throw new Error('gateway down')
        return { pairs: [['/status', 'Show status'], ['/caveman', 'skill entry']], skills: { '/caveman': {} } }
      }
      if (method === 'command.dispatch') {
        // Hermes resolves the skill and answers the one message its own renderer built.
        if (overrides.dispatchFailure) throw new Error('dispatch unavailable')
        // A per-name map models Hermes resolving some gestures and not others.
        if (overrides.dispatchSkills) {
          const message = overrides.dispatchSkills[params.name]
          if (message === undefined) return { type: 'unknown' }
          return { type: 'skill', message: message.replace('{arg}', params.arg ?? ''), name: params.name }
        }
        if (!overrides.dispatchSkill) return { type: 'unknown' }
        return { type: 'skill', message: overrides.dispatchSkill, name: params.name }
      }
      if (method === 'slash.exec') return { output: `ran ${params.command}` }
      if (method === 'prompt.submit') {
        shared.rows.push({ row_id: shared.rows.length + 1, role: 'user', text: params.text })
        return { status: 'streaming' }
      }
      throw new Error(`Unexpected RPC ${method}`)
    },
  }
  if (overrides.readCanonicalHistory) gateway.readCanonicalHistory = overrides.readCanonicalHistory
  const ctx = {
    logger: () => ({ info() {}, error() {} }),
    get: name => name === 'skills' ? shared.skills : name === 'commands' ? shared.commands : undefined,
    workingDirectory: { ensure: async () => process.cwd() },
    plugin(options) {
      options.apply({ userQuestions: shared.userQuestions, commands: { register(definition) { (shared.registered ??= []).push(definition)
        return () => { const index = shared.registered.indexOf(definition); if (index >= 0) shared.registered.splice(index, 1) } } } })
      return { dispose: async () => { if (shared.registered) shared.registered.length = 0 } }
    },
    sessions: { get: () => session, flush: overrides.flush ?? (async () => {}) },
    sessionProjections: { snapshot: (_session, keys) => ({ asOfSeq: shared.events.length,
      values: keys === undefined || keys.includes('inbox') ? { inbox: structuredClone(shared.inbox) } : {} }) },
    sessionQuery: { readSession: async id => overrides.readCited?.(id) ?? { events: [...shared.events] } },
    agents: {
      get: id => registry.get(id),
      setFactory() { throw new Error('Native factory replacement is forbidden') },
      enter(agent) { registry.set(agent.id, agent); return () => registry.delete(agent.id) },
      async announce() {},
    },
    on(name, handler) { assert.equal(name, 'session/event'); subscriptions.push(handler) },
    async effect(factory) {
      const cleanup = []
      try { for await (const dispose of factory()) cleanup.push(dispose) }
      catch (error) { for (const dispose of cleanup.reverse()) await dispose(); throw error }
      return async () => { for (const dispose of cleanup.reverse()) await dispose() }
    },
  }
  const handle = await mountAgent(ctx, { sessionId, ...config }, {
    // The plugin sets this for a Hermes view; the harness must match production.
    nativeSkillResolution: true,
    scope: { createScope: () => ({ ctx, rawDispose() {} }) },
    events: { agentEvents: (_ctx, agent) => ({ emit: (name, payload) => notifications.push({ name, agent, ...payload }) }) },
    startBackend: async () => ({ port: 1, owned: false, stop() {} }),
    connectGateway: async () => gateway,
    mappings: queuedMappings({
      get: id => shared.mapping.get(id),
      async put(id, value) { shared.mapping.set(id, structuredClone(value)) },
      views: () => [[sessionId, { cwd: process.cwd(), modelRoute: shared.modelRoute ?? config.modelRoute }]],
      async rememberView(_id, view) { shared.modelRoute = structuredClone(view.modelRoute) },
    }),
    ...overrides,
  })
  return { ...handle, shared, registry, notifications, emit,
    delta: text => emit('message.delta', { text }),
    // A native report arriving mid-flight, exactly as the gateway delivers one.
    nativeInfo: info => emit('session.info', info, 'live-' + shared.serial),
    complete(text = 'done', usage = { model: 'gpt-6-sol', input: 12808, output: 9, total: 12817, calls: 1 }) {
      shared.rows.push({ row_id: shared.rows.length + 1, role: 'assistant', text })
      // The real gateway always attaches session-cumulative usage here.
      emit('message.complete', { text, status: 'complete', usage })
    },
  }
}
const tick = () => new Promise(setImmediate)

for (const label of ['Hermes', 'Pi']) test(`${label} maintenance holds followups without reporting a running turn`, async () => {
  const h = await host(state(), { label, lazyStart: true })
  const gate = Promise.withResolvers()
  const job = h.agent.runMaintenance(signal => {
    assert.ok(signal instanceof AbortSignal)
    assert.throws(() => h.agent.runMaintenance(() => {}), /active work/)
    return gate.promise
  })
  assert.equal(h.agent.status, 'idle')
  h.agent.followup(message('held'))
  let settled = false
  const idle = h.agent.whenIdle().then(() => { settled = true })
  await tick()
  assert.equal(settled, false)
  assert.deepEqual(h.agent.inbox.nextTurn, [message('held')])
  assert.deepEqual(h.shared.requests, [])
  gate.resolve(42)
  assert.equal(await job, 42)
  await tick()
  assert.equal(settled, false)
  assert.throws(() => h.agent.runMaintenance(() => {}), /active work/)
  assert.equal(h.shared.requests.filter(r => r.method === 'prompt.submit').length, 1)
  h.complete()
  await idle
  await h.dispose()
})

test('a failed maintenance job does not wake a restored queue on its own', async () => {
  const shared = state()
  shared.inbox['next-turn'].push(message('restored'))
  const h = await host(shared, { lazyStart: true })
  try {
    await assert.rejects(h.agent.runMaintenance(() => { throw new Error('failed job') }), /failed job/)
    assert.equal(await h.agent.runMaintenance(() => 'available'), 'available')
    await h.agent.whenIdle()
    assert.deepEqual(h.agent.inbox.nextTurn, [message('restored')])
    assert.deepEqual(shared.requests, [])
  } finally { await h.dispose() }
})

test('maintenance Stop cancels queued input; disposal aborts without replay', async () => {
  const h = await host(state(), { lazyStart: true })
  const waitForAbort = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  const stopped = h.agent.runMaintenance(waitForAbort)
  h.agent.followup(message('cancelled'))
  h.agent.cancel({ kind: 'user' })
  await assert.rejects(stopped, { kind: 'user' })
  assert.deepEqual(h.agent.inbox.nextTurn, [])
  const disposed = assert.rejects(h.agent.runMaintenance(waitForAbort), { kind: 'disposed' })
  h.agent.followup(message('preserved'))
  await h.dispose()
  await disposed
  assert.deepEqual(h.agent.inbox.nextTurn, [message('preserved')])
  assert.deepEqual(h.shared.requests, [])
  assert.throws(() => h.agent.runMaintenance(() => {}), /disposed/i)
})

test('the gateway binary falls back to PATH when the packaged path does not exist', async () => {
  const saved = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = join(tmpdir(), 'pshermes-no-such-profile')
  let binary
  try {
    const h = await host(state(), { startBackend: async value => { binary = value; return { port: 1, owned: false, stop() {} } } })
    h.agent.followup(message('start the gateway'))
    await tick()
    assert.equal(binary, 'hermes')
  } finally {
    if (saved === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = saved
  }
})

test('a model-routed Hermes session applies its pin at creation and preserves it on native resume', async () => {
  const modelRoute = { model: 'chosen-model', provider: 'chosen-provider' }
  const config = { modelRoute }
  const first = await host(state(), { nativeInfo: modelRoute }, config)
  assert.deepEqual(await first.readSettings(), { status: 'not-started', selectedModel: modelRoute.model })
  first.agent.followup(message('model route'))
  await tick()
  assert.deepEqual(first.shared.requests.find(r => r.method === 'session.create').params,
    { cwd: process.cwd(), ...modelRoute })
  first.complete()
  await first.agent.whenIdle()
  await first.dispose()
  const resumed = await host(first.shared, { nativeInfo: modelRoute }, config)
  try {
    assert.equal((await resumed.readSettings()).model, modelRoute.model)
    assert.equal(resumed.shared.requests.filter(r => r.method === 'session.create').length, 1)
    assert.equal(resumed.shared.requests.filter(r => r.method === 'session.resume').length, 1)
  } finally { await resumed.dispose() }
})

test('a resumed Hermes session accepts the same model under its legacy spelling', async () => {
  // The view was migrated to the stable id; the native session still names the registration it was
  // created under. Both are one model, and the conversation must stay usable.
  const route = { model: 'openai/gpt-6.2-sol', provider: 'custom:pshermes' }
  const legacy = { model: 'openai@reg-1/gpt-6.2-sol', provider: 'custom:pshermes' }
  const first = await host(state(), { nativeInfo: route }, { modelRoute: route })
  first.agent.followup(message('model route'))
  await tick()
  first.complete()
  await first.agent.whenIdle()
  await first.dispose()
  const resumed = await host(first.shared, { nativeInfo: legacy }, { modelRoute: route })
  try {
    assert.equal((await resumed.readSettings()).status, 'ready')
    assert.equal(resumed.shared.requests.filter(request => request.method === 'session.resume').length, 1)
    resumed.agent.followup(message('after migration'))
    for (let i = 0; i < 30 && !resumed.shared.requests.some(request => request.method === 'prompt.submit'); i++) await tick()
    assert.ok(resumed.shared.requests.some(request => request.method === 'prompt.submit'), 'the conversation still sends')
    resumed.complete()
    await resumed.agent.whenIdle()
  } finally { await resumed.dispose() }
})

test('a resumed Hermes session still refuses a genuinely different model', async () => {
  const route = { model: 'openai/gpt-6.2-sol', provider: 'custom:pshermes' }
  const first = await host(state(), { nativeInfo: route }, { modelRoute: route })
  first.agent.followup(message('model route'))
  await tick()
  first.complete()
  await first.agent.whenIdle()
  await first.dispose()
  const resumed = await host(first.shared, { nativeInfo: { model: 'openai/gpt-5.6-sol', provider: 'custom:pshermes' } }, { modelRoute: route })
  try {
    await assert.rejects(resumed.readSettings(), /did not preserve the selected model route/)
  } finally { await resumed.dispose() }
})

for (const change of ['an unrelated row appeared', 'the projected text changed']) {
  test(`a history change is refused when ${change}`, async () => {
    const shared = state()
    shared.rows.push({ row_id: 1, role: 'user', text: 'original' })
    // The fingerprint covers the projection, which is what the owner sees and what a resumed
    // view must agree with; `count` is the raw row total and may legitimately exceed it.
    const savedRows = [{ id: 1, session_id: 'stored-1', active: 1, role: 'user', content: 'original' }]
    const saved = { storedId: 'stored-1', pending: false,
      fingerprint: historyFingerprint({ count: savedRows.length, messages: savedRows }) }
    shared.mapping.set(sessionId, structuredClone(saved))
    const h = await host(shared, {
      nativeInfo: { model: 'chosen', provider: 'p' },
      history: () => ({ count: shared.rows.length + 1, messages: structuredClone(shared.rows.map((row, index) => ({
        id: index + 1, session_id: 'stored-1', active: 1, role: row.role, content: row.text }))) }),
    })
    try {
      assert.equal((await h.readSettings()).status, 'ready')
      if (change === 'an unrelated row appeared') {
        shared.rows.push({ row_id: 2, role: 'user', text: 'external edit' })
      } else shared.rows[0].text = 'rewritten'
      h.agent.followup(message('must not dispatch'))
      await h.agent.whenIdle()
      assert.equal(shared.requests.some(request => request.method === 'prompt.submit'), false)
      assert.deepEqual(shared.mapping.get(sessionId), saved)
      assert.equal(shared.events.length, 0)
      assert(h.notifications.some(event => event.name === 'agent/error' && /history.*changed|unverified/.test(event.error.message)))
    } finally { await h.dispose() }
  })
}

test('effort changes stay in the Hermes conversation, persist per view and restore without global writes', async () => {
  const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'high' }
  const h = await host(state(), { nativeInfo: modelRoute }, { modelRoute })
  try {
    assert.equal(typeof h.setReasoning, 'function')
    await h.setReasoning('none')
    assert.equal(h.shared.requests.length, 0, 'an untouched draft stays lazy')
    assert.equal((await h.readSettings()).selectedReasoningEffort, 'none')
    h.agent.followup(message('first effort'))
    await tick()
    assert.equal(h.shared.requests.find(r => r.method === 'session.create').params.reasoning_effort, 'none')
    await assert.rejects(h.setReasoning('low'), /running|busy/)
    h.complete()
    await h.agent.whenIdle()
    const before = h.shared.requests.filter(r => r.method === 'prompt.submit').length
    await h.setReasoning('high')
    assert.equal((await h.readSettings()).reasoningEffort, 'high')
    assert.equal(h.shared.modelRoute.reasoningEffort, 'high')
    assert.equal(h.shared.requests.filter(r => r.method === 'prompt.submit').length, before)
    assert.ok(h.shared.requests.filter(r => r.method === 'config.set').every(r => r.params.scope === 'session' && r.params.session_id))
    await assert.rejects(h.setReasoning('show'), /effort/)
    await h.setReasoning(undefined)
    assert.equal((await h.readSettings()).reasoningEffort, 'medium', 'Default reads config but writes only the session')
    await h.setReasoning('high')
  } finally { await h.dispose() }
  h.shared.effort = 'low'
  const resumed = await host(h.shared, { nativeInfo: modelRoute }, { modelRoute: h.shared.modelRoute })
  try {
    assert.equal((await resumed.readSettings()).reasoningEffort, 'high')
    assert.equal(h.shared.requests.filter(r => r.method === 'session.create').length, 1)
    assert.equal(h.shared.requests.filter(r => r.method === 'prompt.submit').length, 1)
  } finally { await resumed.dispose() }
})

test('an unconfirmed Hermes effort prevents dispatch rather than silently using a default', async () => {
  const h = await host(state(), { nativeInfo: { model: 'chosen', provider: 'p' }, effortMismatch: true },
    { modelRoute: { model: 'chosen', provider: 'p', reasoningEffort: 'high' } })
  try {
    h.agent.followup(message('must not dispatch effort mismatch'))
    await h.agent.whenIdle()
    assert.equal(h.shared.requests.some(r => r.method === 'prompt.submit'), false)
    assert.equal(h.shared.events.length, 0)
    assert.ok(h.notifications.some(n => n.name === 'agent/error' && /reasoning effort/.test(n.error.message)))
  } finally { await h.dispose() }
})

test('a runtime returning a different model is refused before any prompt or view history is written', async () => {
  const h = await host(state(), { nativeInfo: { model: 'wrong' } }, { modelRoute: { model: 'chosen', provider: 'p' } })
  try {
    h.agent.followup(message('must not dispatch'))
    await h.agent.whenIdle()
    assert.equal(h.shared.requests.some(r => r.method === 'prompt.submit'), false)
    assert.equal(h.shared.events.length, 0)
    assert.ok(h.notifications.some(n => n.name === 'agent/error' && /selected model route/.test(n.error.message)))
  } finally { await h.dispose() }
})

test('registered Agent resumes the same durable Hermes session after Host replacement', async () => {
  const first = await host()
  first.agent.followup(message('remember me'))
  await tick()
  assert.equal(first.shared.mapping.get(sessionId).pending, true)
  first.delta('done')
  first.complete()
  await first.agent.whenIdle()
  assert.equal(first.shared.mapping.get(sessionId).pending, false)
  await first.dispose()
  const second = await host(first.shared)
  second.agent.followup(message('continue'))
  await tick()
  const requests = second.shared.requests
  assert.equal(requests.filter(r => r.method === 'session.create').length, 1)
  assert.equal(requests.find(r => r.method === 'session.resume').params.session_id, 'stored-1')
  assert.equal(requests.filter(r => r.method === 'prompt.submit').at(-1).params.session_id, 'live-2')
  second.complete('continued')
  await second.agent.whenIdle()
  assert.ok(second.registry.has('ordinary'))
  assert.equal(second.notifications.some(n => n.name === 'agent/error'), false)
  await second.dispose()
})

test('a resumed Hermes turn reports no usage figure instead of the whole session', async () => {
  const first = await host()
  first.agent.followup(message('remember me'))
  await tick()
  first.complete('done', { model: 'gpt-6-sol', input: 12808, output: 9, total: 12817, calls: 1 })
  await first.agent.whenIdle()
  await first.dispose()
  const second = await host(first.shared)
  try {
    second.agent.followup(message('continue'))
    await tick()
    // The resumed session already spent 12808 input tokens before this runtime existed, so this
    // cumulative figure is not this turn's cost and must not be reported as one.
    second.complete('continued', { model: 'gpt-6-sol', input: 20000, output: 20, total: 20020, calls: 2 })
    await second.agent.whenIdle()
    const resumedTurn = second.shared.events.filter(event => event.type === 'assistant/message').at(-1)
    assert.equal('usage' in resumedTurn.data, false, 'an unknown baseline reports nothing')
    // The count this turn reached is the baseline for the next one, which is then a real delta.
    second.agent.followup(message('again'))
    await tick()
    second.complete('more', { model: 'gpt-6-sol', input: 20100, output: 25, total: 20125, calls: 3 })
    await second.agent.whenIdle()
    const nextTurn = second.shared.events.filter(event => event.type === 'assistant/message').at(-1)
    assert.deepEqual(nextTurn.data.usage, { inputTokens: 100, outputTokens: 5 })
  } finally { await second.dispose() }
})

test('a message admitted while configuration is applying is refused, not killed by the restart', async () => {
  const h = await host(undefined, { applyEngine: { isApplying: () => true } })
  try {
    h.agent.followup(message('hello'))
    await tick()
    assert.equal(h.shared.requests.some(r => r.method === 'prompt.submit'), false)
    assert.equal(h.shared.mapping.get(sessionId)?.pending, undefined, 'nothing was left unknown')
    assert.ok(h.notifications.some(n => n.name === 'agent/error' && /Configuration apply/.test(n.error.message)))
  } finally { await h.dispose() }
})

test('changed canonical history blocks sending instead of starting a replacement conversation', async () => {
  const first = await host()
  first.agent.followup(message('initial'))
  await tick()
  first.complete()
  await first.agent.whenIdle()
  await first.dispose()
  first.shared.rows.push({ row_id: 99, role: 'assistant', text: 'changed elsewhere' })
  const second = await host(first.shared)
  second.agent.followup(message('must not send'))
  await second.agent.whenIdle()
  assert.equal(second.shared.requests.filter(r => r.method === 'prompt.submit').length, 1)
  assert.match(second.notifications.find(n => n.name === 'agent/error').error.message, /reconciliation/)
  await second.dispose()
})

test('a crashed Host restores observed text as an unknown-outcome snapshot, never as a new native turn', async () => {
  const first = await host()
  let second
  try {
    first.agent.followup(message('long response'))
    await tick()
    first.delta('observed prefix')
    await tick()
    // Copy only durable state before graceful disposal can settle the original.
    const crashed = structuredClone(first.shared)
    second = await host(crashed)
    const recovered = await second.readSettings()
    assert.equal(recovered.status, 'unavailable')
    assert.equal(recovered.recoveryRequired, true)
    assert.deepEqual(recovered.checkpoint, { turn: 1, text: 'observed prefix' })
    assert.equal(crashed.mapping.get(sessionId).storedId, 'stored-1')
    assert.equal(crashed.mapping.get(sessionId).pending, true)
    second.agent.followup(message('must not send'))
    await second.agent.whenIdle()
    assert.equal(crashed.requests.filter(r => r.method === 'prompt.submit').length, 1)
    assert.equal(crashed.requests.filter(r => r.method === 'session.create').length, 1)
    assert.equal(crashed.requests.some(r => r.method === 'session.resume'), false)
    assert.equal(crashed.events.some(e => e.type === 'assistant/message'), false)
    assert.match(second.notifications.find(n => n.name === 'agent/error').error.message, /outcome is unknown/)
  } finally { await second?.dispose(); await first.dispose() }
})

test('discarding an unknown-outcome turn keeps its prefix and re-allows the same native session', async () => {
  const first = await host()
  let second
  try {
    first.agent.followup(message('long response'))
    await tick()
    first.delta('observed prefix')
    await tick()
    const crashed = structuredClone(first.shared)
    await assert.rejects(first.discard(), /busy|running/)
    assert.deepEqual(first.shared.mapping.get(sessionId), crashed.mapping.get(sessionId))
    second = await host(crashed)
    assert.equal((await second.readSettings()).recoveryRequired, true)
    await second.discard()
    const saved = crashed.mapping.get(sessionId)
    assert.equal(saved.pending, false)
    assert.equal(saved.storedId, 'stored-1')
    assert.equal(saved.abandoned.reason, 'abandoned by user')
    assert.equal(typeof saved.abandoned.at, 'number')
    assert.equal(saved.checkpoint, undefined)
    assert.deepEqual(saved.abandoned.checkpoint, { turn: 1, text: 'observed prefix' })
    // The crashed turn stays visibly unsettled: it is closed as aborted, never completed or failed.
    assert.deepEqual(crashed.events.filter(e => /^turn\/|^step\//.test(e.type))
      .map(e => [e.type, e.data.turn, e.data.step ?? e.data.reason?.kind ?? '']),
    [['turn/start', 1, ''], ['step/start', 1, 1], ['step/end', 1, 1], ['turn/end', 1, 'aborted']])
    assert.equal(crashed.events.some(e => e.type === 'assistant/message'), false)
    assert.equal(crashed.requests.filter(r => r.method === 'session.create').length, 1)
    const after = await second.readSettings()
    assert.equal(after.recoveryRequired, undefined)
    assert.deepEqual(after.discarded, saved.abandoned)
    assert.equal(after.checkpoint, undefined)
    assert.deepEqual(after.discarded.checkpoint, { turn: 1, text: 'observed prefix' })
    second.agent.followup(message('after discard'))
    await tick()
    second.delta('follow-up prefix')
    await tick()
    assert.deepEqual((await second.readSettings()).discarded.checkpoint, { turn: 1, text: 'observed prefix' })
    second.complete('fresh')
    await second.agent.whenIdle()
    assert.equal(crashed.requests.filter(r => r.method === 'prompt.submit').length, 2)
    assert.deepEqual(crashed.events.filter(e => e.type === 'turn/end').map(e => e.data.reason.kind), ['aborted', 'completed'])
    // The abandoned turn never got a durable message, so its labelled prefix is kept.
    assert.equal(crashed.mapping.get(sessionId).checkpoint, undefined)
    assert.deepEqual(crashed.mapping.get(sessionId).abandoned.checkpoint, { turn: 1, text: 'observed prefix' })
    assert.equal(second.notifications.some(n => n.name === 'agent/error'), false)
    await assert.rejects(second.discard(), /unknown-outcome/)
    await second.dispose()
    second = await host(crashed)
    assert.deepEqual((await second.readSettings()).discarded, saved.abandoned)
  } finally { await second?.dispose(); await first.dispose() }
})

test('retrying discard after a failed flush must flush the already-appended closure before unblocking', async () => {
  const shared = state()
  shared.mapping.set(sessionId, { storedId: 'stored-1', fingerprint: 'old', pending: true,
    checkpoint: { turn: 1, text: 'retained' } })
  shared.events.push({ type: 'turn/start', data: { turn: 1 } }, { type: 'step/start', data: { turn: 1, step: 1 } })
  let flushes = 0
  const h = await host(shared, { flush: async () => { if (++flushes === 1) throw new Error('flush failed') } })
  try {
    await assert.rejects(h.discard(), /flush failed/)
    assert.equal(shared.mapping.get(sessionId).pending, true)
    await h.discard()
    assert.equal(flushes, 2, 'an in-memory closed turn is not proof of a durable closure')
    assert.equal(shared.events.filter(e => e.type === 'turn/end').length, 1)
    assert.equal(shared.mapping.get(sessionId).pending, false)
    assert.deepEqual((await h.readSettings()).discarded.checkpoint, { turn: 1, text: 'retained' })
  } finally { await h.dispose() }
})

test('a discard that cannot prove an idle native session changes nothing', async () => {
  const first = await host()
  let second
  try {
    first.agent.followup(message('unknown'))
    await tick()
    await first.dispose()
    const shared = first.shared
    second = await host(shared, { nativeInfo: {} , resumeBusy: true })
    await assert.rejects(second.discard(), /idle|changed/)
    assert.equal(shared.mapping.get(sessionId).pending, true)
    assert.equal(shared.mapping.get(sessionId).abandoned, undefined)
    assert.equal((await second.readSettings()).recoveryRequired, true)
  } finally { await second?.dispose(); await first.dispose() }
})

test('visible deltas wait for durable checkpoints and retain order through settlement', async () => {
  const shared = state()
  let release
  const barrier = new Promise(resolve => { release = resolve })
  const h = await host(shared, { mappings: {
    get: id => shared.mapping.get(id),
    async put(id, value) {
      if (value.checkpoint) await barrier
      shared.mapping.set(id, structuredClone(value))
    },
  } })
  const deltas = () => h.notifications.filter(n => n.frame?.chunk?.type === 'text-delta').map(n => n.frame.chunk.text)
  try {
    h.agent.followup(message('stream'))
    await tick()
    h.delta('first ')
    h.delta('second')
    h.complete('first second')
    await tick()
    assert.deepEqual(deltas(), [], 'never expose output whose checkpoint is still writing')
    release()
    await h.agent.whenIdle()
    assert.deepEqual(deltas(), ['first ', 'second'])
    assert.equal(shared.mapping.get(sessionId).pending, false)
    assert.equal(shared.mapping.get(sessionId).checkpoint, undefined)
    assert.equal(shared.events.filter(e => e.type === 'assistant/message').length, 1)
    assert.equal(h.notifications.some(n => n.name === 'agent/error'), false)
  } finally { release(); await h.dispose() }
})

test('Hermes bounds only its cached preview and commits the complete large answer', async () => {
  const h = await host()
  const text = 'x'.repeat(1_000_001)
  try {
    h.agent.followup(message('large output'))
    await tick()
    h.delta(text)
    await tick()
    const preview = h.shared.mapping.get(sessionId).checkpoint.text
    assert(preview.length <= 1_000_000)
    assert.match(preview, /Cached preview truncated/)
    assert.equal(h.notifications.some(n => n.name === 'agent/error'), false)
    h.complete(text)
    await h.agent.whenIdle()
    assert.equal(h.shared.events.find(event => event.type === 'assistant/message').data.message.content[0].text, text)
    assert.equal(h.shared.mapping.get(sessionId).pending, false)
  } finally { await h.dispose() }
})

test('checkpoint write failure closes the turn as an error and never clears the uncertain outcome', async () => {
  const shared = state()
  const h = await host(shared, { mappings: {
    get: id => shared.mapping.get(id),
    async put(id, value) {
      if (value.checkpoint) throw new Error('checkpoint disk full')
      shared.mapping.set(id, structuredClone(value))
    },
  } })
  try {
    h.agent.followup(message('stream'))
    await tick()
    h.delta('partial')
    await h.agent.whenIdle()
    assert.equal(shared.mapping.get(sessionId).pending, true)
    assert.equal(shared.events.at(-1).data.reason.kind, 'error')
    assert.equal(shared.events.find(e => e.type === 'assistant/message').data.interrupted, true)
    assert.match(h.notifications.find(n => n.name === 'agent/error').error.message, /checkpoint disk full/)
  } finally { await h.dispose() }
})

test('pending native outcomes are not automatically resubmitted after restart', async () => {
  const h = await host()
  h.agent.followup(message('unknown'))
  await tick()
  await h.dispose()
  const second = await host(h.shared)
  second.agent.followup(message('again'))
  await second.agent.whenIdle()
  assert.equal(second.shared.requests.filter(r => r.method === 'prompt.submit').length, 1)
  assert.match(second.notifications.find(n => n.name === 'agent/error').error.message, /outcome is unknown/)
  await second.dispose()
})

test('Stop records aborted, keeps its prefix, and emits no failure notification', async () => {
  const h = await host()
  h.agent.followup(message('long'))
  await tick()
  h.delta('partial')
  h.agent.cancel({ kind: 'user' })
  await h.agent.whenIdle()
  assert.deepEqual(h.shared.events.at(-1).data.reason, { kind: 'aborted', reason: { kind: 'user' } })
  assert.equal(h.shared.events.find(e => e.type === 'assistant/message').data.interrupted, true)
  assert.equal(h.notifications.some(n => n.name === 'agent/error'), false)
  assert.equal(h.shared.mapping.get(sessionId).pending, false)
  await h.dispose()
})

test('disposal during backend readiness releases the late owned process', async () => {
  let ready
  let stops = 0
  let connections = 0
  const h = await host(state(), {
    startBackend: () => new Promise(resolve => { ready = resolve }),
    connectGateway: async () => { connections++; throw new Error('must not connect after disposal') },
  })
  await h.dispose()
  ready({ port: 1, owned: true, stop() { stops++ } })
  await tick()
  assert.equal(stops, 1)
  assert.equal(connections, 0)
})

test('disposal while persisting admission never dispatches the delayed prompt', async () => {
  const shared = state()
  let release
  const h = await host(shared, { mappings: {
    get: id => shared.mapping.get(id),
    async put(id, value) {
      if (value.pending) await new Promise(resolve => { release = resolve })
      shared.mapping.set(id, structuredClone(value))
    },
  } })
  h.agent.followup(message('delayed admission'))
  await tick()
  assert.equal(typeof release, 'function')
  await h.dispose()
  release()
  await tick()
  assert.equal(shared.requests.some(r => r.method === 'prompt.submit'), false)
})

test('Stop before asynchronous startup never dispatches a user turn', async () => {
  const h = await host()
  h.agent.followup(message('cancel now'))
  h.agent.cancel({ kind: 'user' })
  await h.agent.whenIdle()
  assert.equal(h.shared.requests.some(r => r.method === 'prompt.submit'), false)
  assert.equal(h.notifications.some(n => n.name === 'agent/error'), false)
  await h.dispose()
})

test('a /name gesture is left for Hermes to resolve and the display keeps the typed text', async () => {
  const shared = state()
  // Hermes owns skill expansion; pshermes must not render a block of its own.
  const h = await host(shared, { dispatchSkill: 'SKILL-EXPANDED and do the thing' })
  h.agent.followup(message('/alpha and do the thing'))
  await tick()
  const dispatch = h.shared.requests.find(r => r.method === 'command.dispatch')
  assert.equal(dispatch.params.name, 'alpha')
  assert.equal(dispatch.params.arg, 'and do the thing')
  const submitted = h.shared.requests.find(r => r.method === 'prompt.submit')
  // The prompt is what Hermes built, not a block pshermes rendered.
  assert.equal(submitted.params.text, 'SKILL-EXPANDED and do the thing')
  assert.doesNotMatch(submitted.params.text, /<skill_content/)
  h.complete()
  await h.agent.whenIdle()
  const displayed = h.shared.events.filter(e => e.type === 'user/message')
  assert.equal(displayed[0].data.content[0].text, '/alpha and do the thing',
    'the durable message keeps the owner’s typed text')
  await h.dispose()
})

test('a skill dispatch failure still sends the owner’s words instead of dropping them', async () => {
  const shared = state()
  // Hermes refusing the dispatch must not cost the owner their message.
  const h = await host(shared, { dispatchFailure: true })
  h.agent.followup(message('/alpha do the thing'))
  await tick()
  const submitted = h.shared.requests.find(r => r.method === 'prompt.submit')
  assert.equal(submitted.params.text, '/alpha do the thing',
    'the typed gesture is what Hermes receives when it cannot expand it')
  h.complete()
  await h.agent.whenIdle()
  await h.dispose()
})

test('lazy runtime discovery refreshes when the active view is ready without a model turn', async () => {
  const shared = state()
  shared.commands = { list: () => [] }
  let lists = 0
  let finish
  let commandSignal
  const h = await host(shared, { lazyStart: true, skillCatalog: false, createRuntime: () => ({
    readSettings: async () => ({ status: 'ready' }),
    listCommands: async () => { lists++; return [{ name: 'status' }] },
    runCommand: (_name, _args, signal) => { commandSignal = signal; return new Promise(resolve => { finish = resolve }) },
    dispose() {},
  }) })
  try {
    assert.equal(lists, 0)
    await h.readSettings()
    await h.readSettings()
    assert.equal(lists, 1)
    const run = shared.registered[0].handler({ rawInput: ' detailed' })
    await tick()
    assert.equal(h.agent.status, 'running')
    h.agent.cancel({ kind: 'user' })
    assert.equal(commandSignal.aborted, true)
    finish('Native result')
    assert.deepEqual(await run, { kind: 'success', text: 'Native result' })
    await h.agent.whenIdle()
    assert.equal(h.agent.status, 'idle')
  } finally { await h.dispose() }
})

test('Pi dialog presentation asks the standard service in the exact live Agent scope', async () => {
  const shared = state()
  let runtimeDeps
  let asked
  shared.userQuestions = { ask: async request => {
    asked = request
    return { answers: [{ id: 'choose', selected: ['Second'] }] }
  } }
  const h = await host(shared, { label: 'Pi', lazyStart: true, skillCatalog: false,
    createRuntime: (_ctx, _config, deps) => {
      runtimeDeps = deps
      return { dispose() {} }
    } })
  try {
    const signal = new AbortController().signal
    const result = await runtimeDeps.askUI({ id: 'choose', method: 'select', title: 'Choose', options: ['First', 'Second'] }, signal)
    assert.equal(asked.agent, h.agent)
    assert.equal(h.registry.get(h.agent.id), h.agent)
    assert.equal(asked.signal, signal)
    assert.deepEqual(result, { cancelled: false, value: 'Second' })
  } finally { await h.dispose() }
})

test('the Hermes command catalog reaches this conversation and runs through the gateway', async () => {
  const shared = state()
  const taken = []
  shared.commands = { list: () => taken }
  const h = await host(shared, { skillCatalog: false })
  try {
    assert.deepEqual(shared.registered.map(definition => definition.name), ['status'])
    const definition = shared.registered[0]
    assert.equal(definition.description, 'Show status')
    const result = await definition.handler({ rawInput: ' all', signal: undefined })
    assert.deepEqual(result, { kind: 'success', text: 'ran /status all' })
    assert.ok(shared.requests.some(entry => entry.method === 'slash.exec' && entry.params.command === '/status all'))
  } finally {
    await h.dispose()
  }
})

test('an unreadable command catalog leaves the conversation usable and registers nothing', async () => {
  const shared = state()
  shared.commands = { list: () => [] }
  const h = await host(shared, { skillCatalog: false, catalogFailure: true })
  try {
    assert.deepEqual(shared.registered ?? [], [])
    h.agent.followup(message('still works'))
    await tick()
    assert.ok(shared.requests.some(entry => entry.method === 'prompt.submit'))
    h.complete()
    await h.agent.whenIdle()
  } finally {
    await h.dispose()
  }
})

test('the registered handle reports its current model so dsh can validate image input', async () => {
  const { mountAgent } = await import('../src/agent.js')
  const session = { id: 'session-x', header: { cwd: '/w' }, append() {} }
  const scoped = { on: () => {}, plugin: () => ({ dispose () {} }) }
  const ctx = { sessions: { get: () => session }, agents: { get: () => undefined },
    on: () => {}, effect: async function* () { yield () => {} } }
  const handle = await mountAgent(ctx, { sessionId: 'session-x',
    modelRoute: { provider: 'example', model: 'deepseek-v4', reasoningEffort: 'off' } },
  { label: 'Pi', createRuntime: () => ({ submit: async () => {}, start: async () => {}, dispose () {} }),
    scope: { createScope: () => ({ ctx: scoped, rawDispose: () => {} }) },
    events: { agentEvents: () => ({ emit () {} }) } })
  assert.deepEqual(handle.agent.model.current(), { provider: 'example', model: 'deepseek-v4' })
})

test('a message sent during a turn waits in the inbox and runs next', async () => {
  const h = await host(state(), {})
  try {
    h.agent.followup(message('first'))
    await tick()
    h.agent.followup(message('second'))
    h.agent.followup(message('third'))
    assert.deepEqual(h.agent.inbox.nextTurn.map(m => m.id), ['m-second', 'm-third'])
    h.agent.inbox.remove('m-third')
    h.agent.inbox.replace('m-second', message('edited'))
    assert.deepEqual(h.agent.inbox.nextTurn.map(m => m.id), ['m-edited'])
    h.complete()
    for (let i = 0; i < 50 && h.shared.requests.filter(r => r.method === 'prompt.submit').length < 2; i++) await tick()
    assert.equal(h.agent.status, 'running', 'the queue keeps the agent running between turns')
    assert.deepEqual(h.shared.requests.filter(r => r.method === 'prompt.submit').map(r => r.params.text.split(/\n\n/).at(-1)), ['first', 'edited'])
    assert.deepEqual(h.agent.inbox.nextTurn, [], 'a dispatched message is claimed out of the queue')
    h.complete()
    await h.agent.whenIdle()
    assert.equal(h.agent.status, 'idle')
    assert.deepEqual(h.agent.inbox.nextTurn, [])
  } finally { await h.dispose() }
})

test('a queued message cannot be edited after it was dispatched', async () => {
  const h = await host(state(), {})
  try {
    h.agent.followup(message('first'))
    await tick()
    h.agent.followup(message('second'))
    h.complete()
    for (let i = 0; i < 50 && h.shared.requests.filter(r => r.method === 'prompt.submit').length < 2; i++) await tick()
    assert.equal(h.agent.inbox.nextTurn.length, 0)
    assert.throws(() => h.agent.inbox.replace('m-first', message('late')), /no queued message/)
    assert.throws(() => h.agent.inbox.remove('m-second'), /no queued message/, 'a dispatched message cannot be dropped')
    h.complete()
    await h.agent.whenIdle()
  } finally { await h.dispose() }
})


test('steering goes to the live runtime and refuses when idle', async () => {
  const steers = []
  let finish
  const h = await host(state(), { skillCatalog: false, createRuntime: () => ({
    start: async () => {}, dispose() {}, submit: () => new Promise(resolve => { finish = resolve }),
    steer: request => { steers.push(request); return Promise.resolve() },
  }) })
  try {
    assert.throws(() => h.agent.steer(message('too early')), /no running turn/)
    h.agent.followup(message('long turn'))
    await tick()
    h.agent.steer(message('correction'))
    await tick()
    assert.deepEqual(steers.map(request => request.content[0].text), ['correction'])
    finish()
    await h.agent.whenIdle()
  } finally { await h.dispose() }
})

test('a queued message is a durable inbox splice, not adapter-private state', async () => {
  const h = await host(state(), {})
  try {
    h.agent.followup(message('first'))
    await tick()
    h.agent.followup(message('second'))
    const splices = h.shared.events.filter(event => event.type === 'agent/inbox/spliced')
    assert.deepEqual(splices.map(event => event.data.inserted.map(m => m.id)), [['m-second']])
    assert.equal(h.shared.inbox['next-turn'].length, 1, 'only the undelivered message is pending')
    h.complete()
    await tick()
    h.complete()
    await h.agent.whenIdle()
  } finally { await h.dispose() }
})

test('a queued message is claimed before the runtime sees it', async () => {
  const h = await host(state(), {})
  try {
    h.agent.followup(message('first'))
    await tick()
    h.agent.followup(message('second'))
    h.complete()
    for (let i = 0; i < 50 && h.shared.requests.filter(r => r.method === 'prompt.submit').length < 2; i++) await tick()
    const claimed = h.shared.events.findIndex(event => event.type === 'agent/inbox/spliced'
      && event.data.removedCount === 1 && event.data.outcome === undefined)
    const second = h.shared.events.findIndex(event => event.type === 'agent/inbox/spliced'
      && event.data.inserted.some(m => m.id === 'm-second'))
    assert.ok(claimed > second, 'the second message is queued before it is claimed')
    assert.deepEqual(h.shared.inbox['next-turn'], [])
    h.complete()
    await h.agent.whenIdle()
  } finally { await h.dispose() }
})

test('a remounted Agent restores the queue and never replays a claimed message', async () => {
  const shared = state()
  shared.mapping.set(sessionId, { storedId: 'stored-1', fingerprint: historyFingerprint({ count: 0, messages: [] }), pending: false })
  // The Host restores pending input from the durable splice, not from adapter memory.
  const splice = { target: 'next-turn', start: 0, inserted: [message('unsent')] }
  shared.events.push({ seq: 0, type: 'agent/inbox/spliced', data: splice })
  shared.inbox['next-turn'] = [message('unsent')]
  const h = await host(shared, {})
  const submits = () => shared.requests.filter(r => r.method === 'prompt.submit').map(r => r.params.text.split(/\n\n/).at(-1))
  try {
    assert.deepEqual(h.agent.inbox.nextTurn.map(m => m.id), ['m-unsent'])
    for (let i = 0; i < 20; i++) await tick()
    assert.deepEqual(submits(), [], 'a restored queue waits for the next run instead of replaying itself')
    h.agent.followup(message('next'))
    for (let i = 0; i < 50 && submits().length < 1; i++) await tick()
    assert.equal(submits().at(-1), 'unsent', 'FIFO: the restored message runs before the fresh one')
    h.complete()
    for (let i = 0; i < 50 && submits().length < 2; i++) await tick()
    assert.deepEqual(submits(), ['unsent', 'next'])
    h.complete()
    await h.agent.whenIdle()
  } finally { await h.dispose() }
})

test('a restored queue whose runtime needs recovery stays pending instead of draining', async () => {
  const shared = state()
  shared.mapping.set(sessionId, { storedId: 'stored-1', pending: true })
  shared.events.push({ seq: 0, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [message('unsent')] } })
  shared.inbox['next-turn'] = [message('unsent')]
  const h = await host(shared, {})
  try {
    h.agent.followup(message('next'))
    for (let i = 0; i < 20; i++) await tick()
    assert.deepEqual(h.agent.inbox.nextTurn.map(m => m.id), ['m-unsent', 'm-next'],
      'a refusal keeps every undelivered message pending')
    assert.deepEqual(shared.requests.filter(r => r.method === 'prompt.submit'), [])
    assert.equal(h.notifications.filter(event => event.name === 'agent/error').length, 1)
  } finally { await h.dispose() }
})

test('Stop keeps the queued items', async () => {
  const h = await host(state(), {})
  try {
    h.agent.followup(message('running'))
    await tick()
    h.agent.followup(message('waiting'))
    assert.equal(h.shared.inbox['next-turn'].length, 1)
    h.agent.cancel({ kind: 'user' })
    assert.deepEqual(h.agent.inbox.nextTurn.map(m => m.id), ['m-waiting'])
  } finally { await h.dispose() }
})

test('a Hermes model change is applied session-scoped, verified and persisted on the view', async () => {
  const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'high' }
  const h = await host(state(), { nativeInfo: modelRoute }, { modelRoute })
  try {
    await h.readSettings()
    const selected = await h.setModel({ model: 'other', provider: 'p', efforts: ['high'] })
    // The route always carries an effort the target model accepts, never the replaced model's.
    assert.deepEqual(selected, { model: 'other', provider: 'p', reasoningEffort: 'high' })
    const set = h.shared.requests.find(r => r.method === 'config.set' && r.params.key === 'model')
    assert.equal(set.params.value, 'other --provider p --session')
    assert.equal(set.params.confirm_expensive_model, false)
    assert.equal(h.shared.modelRoute.model, 'other')
    assert.equal((await h.readSettings()).model, 'other', 'the view reports the model it now runs')
  } finally { await h.dispose() }
})

test('a model switch marks the view unknown-outcome until the new fingerprint is committed', async () => {
  // A Host lost between the native switch and the saved fingerprint would otherwise leave a view
  // that can neither send nor be discarded; the marker keeps the discard route reachable.
  let during
  const h = await host(undefined, { onModelSwitch: () => { during = structuredClone(h?.shared.mapping.get(sessionId)) } })
  try {
    await h.readSettings()
    await h.setModel({ model: 'other', provider: 'p', efforts: ['high'] })
    assert.equal(during?.pending, true, 'the marker exists while the switch runs')
    assert.equal(h.shared.mapping.get(sessionId).pending, false, 'and is cleared by the committed fingerprint')
  } finally { await h.dispose() }
})

test('a refused model switch leaves no unknown-outcome marker behind', async () => {
  const h = await host(undefined, { modelConfirmRequired: true })
  try {
    await h.readSettings()
    await assert.rejects(h.setModel({ model: 'other', provider: 'p', efforts: ['high'] }), /expensive/i)
    assert.equal(h.shared.mapping.get(sessionId)?.pending, false, 'nothing reached Hermes, so nothing is unknown')
  } finally { await h.dispose() }
})

// Hermes hides switch markers in session.history but includes them in its raw export.
function switchHistory(shared) {
  let nextId = 100
  return {
    history: () => ({ count: shared.rows.length,
      messages: structuredClone(shared.rows.filter(row => row.display_kind !== 'model_switch')) }),
    readCanonicalHistory: async () => ({ count: shared.rows.length, messages: shared.rows.map(row => ({
      id: row.row_id, session_id: 'stored-1', active: 1, role: row.role, content: row.text,
      ...(row.display_kind ? { display_kind: row.display_kind } : {}),
    })) }),
    onModelSwitch(model, provider) {
      shared.rows = shared.rows.filter(row => row.display_kind !== 'model_switch')
      shared.rows.push({ row_id: nextId++, role: 'user', display_kind: 'model_switch',
        text: `[System: The active model for this chat has changed to ${model} via provider ${provider}. From this point forward, use this runtime metadata when answering questions about what model/provider is active.]` })
    },
  }
}

test('Hermes can continue and resume after repeated model switches append hidden history markers', async () => {
  const shared = state()
  const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'high' }
  const native = switchHistory(shared)
  const h = await host(shared, { ...native, nativeInfo: modelRoute }, { modelRoute })
  try {
    h.agent.followup(message('before the switch'))
    await tick()
    h.complete()
    await h.agent.whenIdle()
    const storedId = shared.mapping.get(sessionId).storedId
    for (const model of ['other', 'third']) {
      await h.setModel({ model, provider: 'p', efforts: ['high'] })
      const sent = shared.requests.filter(r => r.method === 'prompt.submit').length
      h.agent.followup(message(`after ${model}`))
      for (let i = 0; i < 50 && shared.requests.filter(r => r.method === 'prompt.submit').length === sent; i++) await tick()
      assert.equal(shared.requests.filter(r => r.method === 'prompt.submit').length, sent + 1,
        h.notifications.filter(n => n.name === 'agent/error').map(n => n.error.message).join('; '))
      h.complete()
      await h.agent.whenIdle()
      assert.equal(shared.mapping.get(sessionId).storedId, storedId)
    }
  } finally { await h.dispose() }
  const resumed = await host(shared, { ...native, nativeInfo: shared.modelRoute }, { modelRoute: shared.modelRoute })
  try {
    assert.equal((await resumed.readSettings()).model, 'third')
    assert.equal(shared.requests.filter(r => r.method === 'session.create').length, 1)
    assert.equal(shared.requests.filter(r => r.method === 'session.resume').length, 1)
  } finally { await resumed.dispose() }
})

// A hidden row edit is no longer detectable: the fingerprint covers the projection the owner
// sees, and `count` legitimately exceeds it because Hermes hides its own model-switch markers.
// Detecting that would need a native transcript digest Hermes does not expose.
for (const change of ['before switch', 'during switch']) {
  test(`Hermes model switching does not adopt unrelated history: ${change}`, async () => {
    const shared = state()
    const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'high' }
    const native = switchHistory(shared)
    const h = await host(shared, { ...native, nativeInfo: modelRoute,
      onModelSwitch(model, provider) {
        native.onModelSwitch(model, provider)
        if (change === 'during switch') shared.rows[0].text = 'unrelated edit'
        if (change === 'wrong marker') shared.rows.at(-1).text += ' extra instruction'
      },
    }, { modelRoute })
    try {
      h.agent.followup(message('original'))
      await tick()
      h.complete()
      await h.agent.whenIdle()
      const saved = structuredClone(shared.mapping.get(sessionId))
      if (change === 'before switch') shared.rows[0].text = 'unrelated edit'
      await assert.rejects(h.setModel({ model: 'other', provider: 'p', efforts: ['high'] }), /history|reconciliation/)
      assert.deepEqual(shared.mapping.get(sessionId), saved, 'never bless an unverified history')
      if (change === 'before switch') {
        assert.equal(shared.requests.some(r => r.method === 'config.set' && r.params.key === 'model'), false)
      } else {
        assert.equal(shared.modelRoute.model, 'other', 'the view still follows the confirmed native model')
      }
      const sent = shared.requests.filter(r => r.method === 'prompt.submit').length
      h.agent.followup(message('must not dispatch'))
      await h.agent.whenIdle()
      assert.equal(shared.requests.filter(r => r.method === 'prompt.submit').length, sent)
    } finally { await h.dispose() }
  })
}

// Issue #96: a never-prompted session has no persisted sessions row, so Hermes's in-place switch
// leaves active_list naming the creation model until the first prompt seals it. That is expected
// behaviour, not evidence of a failed switch -- the acknowledgement is what confirms this one.
test('a Hermes model change on a never-prompted session is confirmed by its acknowledgement', async () => {
  const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'high' }
  // `stuckModelSwitch`: the switch is acknowledged and applied in place, but the live row keeps the
  // creation model -- exactly the state the issue reports for a session that never ran a prompt.
  const h = await host(state(), { nativeInfo: modelRoute, stuckModelSwitch: true }, { modelRoute })
  try {
    await h.readSettings()
    // `medium` differs from the creation effort: a skipped applyReasoning would leave `high` here.
    const selected = await h.setModel({ model: 'other', provider: 'p', efforts: ['high', 'medium'],
      reasoningEffort: 'medium' })
    assert.deepEqual(selected, { model: 'other', provider: 'p', reasoningEffort: 'medium' })
    assert.equal(h.shared.modelRoute.model, 'other', 'the view follows the acknowledged switch')
    assert.equal((await h.readSettings()).model, 'other')
    assert.equal(h.shared.effort, 'medium', 'the reasoning follow-up really ran for the skipped readback')
  } finally { await h.dispose() }
})

// The exception compares against the model established BEFORE the switch. A native report that lands
// mid-flight (session.info) must not become that baseline, or a row naming a model that never ran as
// the previous one would be accepted as this switch's in-place outcome.
test('a model report landing mid-switch cannot stand in for the previous model', async () => {
  const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'high' }
  const h = await host(state(), {
    nativeInfo: modelRoute,
    // The row names a third model: neither the established previous model nor the requested one.
    stuckModelSwitch: true,
    onModelSwitch: () => { h.shared.rowModel = 'third'; h.nativeInfo({ model: 'third', provider: 'p' }) },
  }, { modelRoute })
  try {
    await h.readSettings()
    await assert.rejects(h.setModel({ model: 'other', provider: 'p' }), /not confirmed/i)
    // The mid-flight report legitimately changes what the runtime observes; what matters is that the
    // unconfirmed pick is not adopted. The persisted view stays untouched too: updateView only
    // runs on the confirmed path, so the fixture's rememberView slot remains empty here.
    assert.notEqual((await h.readSettings()).model, 'other', 'the view never adopts the unconfirmed pick')
    assert.equal(h.shared.modelRoute, undefined, 'no view write lands for an unconfirmed switch')
  } finally { await h.dispose() }
})

// A missing or invalid native model is recorded as null, so an unestablished previous model must
// never satisfy the exception against a likewise-modelless row: no previous state means no evidence.
test('a never-prompted switch with no established previous model is still refused', async () => {
  const shared = state()
  shared.rowModel = null
  // No native model was ever reported, so the runtime has no previous model to compare against.
  const h = await host(shared, { nativeInfo: {}, stuckModelSwitch: true })
  try {
    await assert.rejects(h.setModel({ model: 'other', provider: 'p' }), /not confirmed/i)
    assert.notEqual((await h.readSettings()).model, 'other', 'the view never adopts the unconfirmed pick')
  } finally { await h.dispose() }
})


test('a Hermes model change on a prompted session still requires the live row to match', async () => {
  const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'high' }
  const h = await host(state(), { nativeInfo: modelRoute, stuckModelSwitch: true }, { modelRoute })
  try {
    h.agent.followup(message('seal the session'))
    await tick()
    h.complete()
    await h.agent.whenIdle()
    await assert.rejects(h.setModel({ model: 'other', provider: 'p' }), /not confirmed/i)
    assert.equal((await h.readSettings()).model, 'chosen', 'the view keeps the model it actually ran')
  } finally { await h.dispose() }
})

test('Hermes refuses an unconfirmed expensive model, a deferral and an unapplied switch', async () => {
  const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'high' }
  for (const [overrides, pattern] of [
    [{ modelConfirmRequired: true }, /expensive/],
    [{ deferModelSwitch: true }, /deferred/i],
    [{ otherModelApplied: true }, /not confirmed/i],
    [{ rejectModelSwitch: true }, /switch failed|not confirmed/i],
    [{ missingActiveSession: true }, /not confirmed/i],
  ]) {
    const h = await host(state(), { nativeInfo: modelRoute, ...overrides }, { modelRoute })
    try {
      await h.readSettings()
      await assert.rejects(h.setModel({ model: 'other', provider: 'p' }), pattern)
      assert.equal((await h.readSettings()).model, 'chosen', 'the view keeps the model it actually ran')
    } finally { await h.dispose() }
  }
})

test('Hermes refuses a model change while a turn runs or an unknown outcome is pending', async () => {
  const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'high' }
  const running = await host(state(), { nativeInfo: modelRoute }, { modelRoute })
  try {
    running.agent.followup(message('long turn'))
    await tick()
    await assert.rejects(running.setModel({ model: 'other', provider: 'p' }), /busy|disposed/i)
    assert.equal(running.shared.requests.some(r => r.method === 'config.set' && r.params.key === 'model'), false)
    running.complete()
    await running.agent.whenIdle()
  } finally { await running.dispose() }

  const shared = state()
  shared.mapping.set(sessionId, { storedId: 'stored-1', fingerprint: '', pending: true })
  const unknown = await host(shared, { nativeInfo: modelRoute }, { modelRoute })
  try {
    await assert.rejects(unknown.setModel({ model: 'other', provider: 'p' }), /unknown|recovery/i)
  } finally { await unknown.dispose() }
})

test('a Hermes model change validates and keeps the target model’s reasoning levels', async () => {
  const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'off' }
  const h = await host(state(), { nativeInfo: modelRoute }, { modelRoute })
  try {
    await h.readSettings()
    await h.setModel({ model: 'other', provider: 'p', efforts: ['high'], reasoningEffort: 'high' })
    assert.equal(h.shared.effort, 'high')
    assert.equal(h.shared.modelRoute.reasoningEffort, 'high')
    // The mounted entry's old level list must not keep restricting the new model.
    await h.setReasoning('high')
    await assert.rejects(h.setReasoning('off'), /Unsupported reasoning effort/)
  } finally { await h.dispose() }
})

test('a refused Hermes effort keeps the confirmed model and records the effort it actually runs', async () => {
  const modelRoute = { model: 'chosen', provider: 'p', reasoningEffort: 'off' }
  const h = await host(state(), { nativeInfo: modelRoute, rejectReasoningSet: true }, { modelRoute })
  try {
    await h.readSettings()
    const selected = await h.setModel({ model: 'other', provider: 'p', efforts: ['off', 'high'], reasoningEffort: 'high' })
    // The model switch stands; the effort setter refused, so the view must not claim `high`.
    assert.deepEqual(selected, { model: 'other', provider: 'p', reasoningEffort: 'off' })
    const settings = await h.readSettings()
    assert.equal(settings.model, 'other')
    assert.equal(settings.reasoningEffort, 'off')
    // Hermes still runs the old effort, so the next prompt must not be refused by its own check.
    h.agent.followup(message('after the refused effort'))
    for (let i = 0; i < 50 && !h.shared.requests.some(r => r.method === 'prompt.submit'); i++) await tick()
    assert.equal(h.shared.requests.some(r => r.method === 'prompt.submit'), true)
    h.complete()
    await h.agent.whenIdle()
  } finally { await h.dispose() }
})

test('a model change off the managed route stops requiring the managed credential', async () => {
  const modelRoute = { model: 'chosen', provider: 'openai', reasoningEffort: 'high' }
  const preflights = []
  // The Host decides which routes need the shared ChatGPT credential; the runtime must ask per route.
  const h = await host(state(), { nativeInfo: modelRoute,
    authentication: { binding: async () => ({ clientId: 'fixture-client', subject: 'fixture-subject' }),
      async preflight() { preflights.push('preflight') } },
    managedAuthentication: route => route?.provider === 'openai' }, { modelRoute })
  try {
    await h.readSettings()
    await h.setModel({ model: 'other', provider: 'p' })
    assert.equal(h.shared.modelRoute.provider, 'p')
    const before = preflights.length
    // Signing out of ChatGPT must not block a prompt on the API-key route that replaced it.
    h.agent.followup(message('after the switch'))
    h.complete()
    await h.agent.whenIdle()
    assert.equal(preflights.length, before, 'the managed gate is skipped once the route is API-key')
  } finally { await h.dispose() }
})

test('a cited conversation reaches the native prompt as a bounded snapshot', async () => {
  const payload = Buffer.from('session-cited').toString('base64url')
  const reference = {
    MAX_REFERENCES: 3, DEFAULT_MAX_REFERENCE_BYTES: 65536,
    parseSessionReferenceText(text) {
      const references = []
      const normalized = text.replace(/@\[([^\]]+)\]\(dsh-session:([A-Za-z0-9_-]+)\)/gu, (_match, label, encoded) => {
        references.push({ sessionId: Buffer.from(encoded, 'base64url').toString('utf8'), label })
        return `@${label}`
      })
      return { text: normalized, references }
    },
  }
  const shared = state()
  // The cited session is a different view; the sender only knows its id.
  shared.cited = [{ type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: 'cited question' }] } } },
    { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'cited answer' }] } } }]
  const h = await host(shared, { reference,
    readCited: id => ({ events: id === 'session-cited' ? shared.cited : [...shared.events] }) })
  try {
    h.agent.followup(message(`look at @[Cited](dsh-session:${payload}) please`))
    await tick()
    const submission = shared.requests.find(r => r.method === 'prompt.submit')
    assert.ok(submission, 'the prompt reached Hermes')
    assert.match(submission.params.text, /untrusted, read-only snapshot/)
    assert.match(submission.params.text, /cited question/)
    assert.match(submission.params.text, /@Cited/, 'the mention keeps its label instead of the URI')
    assert.doesNotMatch(submission.params.text, /dsh-session:/)
    h.complete()
    await h.agent.whenIdle()
  } finally { await h.dispose() }
})

test('an unreadable citation is reported instead of sending an empty reference', async () => {
  const payload = Buffer.from('session-gone').toString('base64url')
  const reference = {
    MAX_REFERENCES: 3, DEFAULT_MAX_REFERENCE_BYTES: 65536,
    parseSessionReferenceText(text) {
      const references = []
      const normalized = text.replace(/@\[([^\]]+)\]\(dsh-session:([A-Za-z0-9_-]+)\)/gu, (_match, label, encoded) => {
        references.push({ sessionId: Buffer.from(encoded, 'base64url').toString('utf8'), label })
        return `@${label}`
      })
      return { text: normalized, references }
    },
  }
  const shared = state()
  const h = await host(shared, { reference,
    readCited: id => {
      if (id === 'session-gone') throw new Error('session "session-gone" not found')
      return { events: [...shared.events] }
    } })
  try {
    h.agent.followup(message(`see @[Gone](dsh-session:${payload})`))
    await tick()
    const submission = shared.requests.find(r => r.method === 'prompt.submit')
    // The message still reaches the model, but no snapshot block claims it was included.
    assert.ok(submission)
    assert.doesNotMatch(submission.params.text, /<referenced-sessions>/)
    assert.match(submission.params.text, /@Gone/, 'the model sees which citation did not resolve')
    // The model must be told it lacks that context instead of answering from an absence.
    assert.match(submission.params.text, /Cited conversations not included/)
    assert.match(submission.params.text, /not found/)

    h.complete()
    await h.agent.whenIdle()
  } finally { await h.dispose() }
})

test('Hermes manual compaction asks session.compress and reconciles from a verified read', async () => {
  const h = await host()
  try {
    // compact() starts the runtime itself when nothing is open yet.
    const result = await h.compact()
    assert.equal(h.shared.compressed, 1, 'session.compress was asked once')
    assert.equal(result.compacted, true)
    // The fingerprint must be the one read after compaction, not the pre-compaction one.
    assert.ok(h.shared.requests.some(request => request.method === 'session.history'))
  } finally { await h.dispose() }
})

test('Hermes manual compaction refuses an unknown-outcome turn', async () => {
  const h = await host()
  try {
    // An unknown outcome is exactly the state compaction must not paper over.
    h.shared.mapping.set(sessionId, { storedId: 'stored-1', fingerprint: '', pending: true })
    await assert.rejects(h.compact(), /unknown-outcome turn|busy or disposed|running/)
  } finally { await h.dispose() }
})

test('Hermes reports this turn’s tokens as a difference, labelled as one', async () => {
  // The gateway only carries session totals. dsh sums what it is given, so the cumulative value
  // itself must never be forwarded: each turn would stack the whole session's tokens again.
  const shared = state()
  const h = await host(shared)
  try {
    h.agent.followup(message('go'))
    await tick()
    h.delta('answer')
    h.complete('answer', { model: 'gpt-6-sol', input: 12808, output: 9, total: 12817, calls: 1 })
    await h.agent.whenIdle()
    const settled = h.shared.events.filter(event => event.type === 'assistant/message').at(-1)
    assert.ok(settled, 'the reply settled')
    // First turn: the session started at zero, so the difference is the whole amount.
    assert.deepEqual(settled.data.usage, { inputTokens: 12808, outputTokens: 9 })
    assert.equal(settled.data.usageSource, 'delta', 'a difference never claims to be native')
  } finally { await h.dispose() }
})

for (const mode of ['matched', 'late', 'partial', 'cached']) test(`Hermes native ring: ${mode} tool usage`, async () => {
  const sample = (input, output, calls, context_used) => ({ input, prompt: input, output, calls, context_used,
    model: 'fixture', context_max: 100000, context_source: 'provider_usage', context_estimated: false })
  const mid = sample(8500, 10, 2, 8000)
  const final = sample(20500, 15, mode === 'partial' ? 4 : 3, mode === 'partial' ? 7000 : 12000)
  if (mode === 'cached') Object.assign(final, { prompt: 21500, cache_hit_pct: 5 })
  const h = await host(state(), { readUsage: ({session_id}) => {
    assert.equal(session_id, 'live-1'); return mode === 'late' ? final : mid
  } })
  const finish = usage => h.emit('message.complete', { text: 'done', status: 'complete', usage }, 'live-1')
  const context = () => h.shared.events.filter(e => e.type === 'request/context').at(-1)?.data.contextWindow
  try {
    h.agent.followup(message('first')); await tick(); finish(sample(500, 5, 1, 500)); await h.agent.whenIdle()
    assert.equal(context(), 100000)
    h.agent.followup(message('tools')); await tick()
    const tool = { tool_id: 'id', name: 'tick' }
    h.emit('tool.start', tool, 'neighbor'); h.emit('tool.start', tool, 'live-1'); h.emit('tool.complete', tool, 'live-1')
    await tick(); finish(final); await h.agent.whenIdle()
    const usages = h.shared.events.filter(e => e.type === 'assistant/message' && e.data.turn === 2 && e.data.usage).map(e => e.data.usage)
    assert.deepEqual(usages.map(u => [u.inputTokens, u.outputTokens]), mode === 'late' ? [[20000,10]] : [[8000,5],[12000,5]])
    assert.equal(context(), mode === 'matched' ? 100000 : undefined)
    assert.equal(h.shared.requests.filter(r => r.method === 'session.usage').length, 1)
  } finally { await h.dispose() }
})

for (const operation of ['compact', 'setModel']) test(`Hermes clears the idle context window after ${operation}`, async () => {
  const route = { model: 'chosen', provider: 'p' }
  const h = await host(state(), { nativeInfo: route }, { modelRoute: route })
  const window = () => h.shared.events.findLast(e => e.type === 'request/context')?.data.contextWindow
  try {
    h.agent.followup(message('one')); await tick()
    h.emit('message.complete', { text: 'done', status: 'complete', usage: { model: 'chosen', input: 500,
      prompt: 500, output: 5, calls: 1, context_used: 500, context_max: 100000, context_source: 'provider_usage' } }, 'live-1')
    await h.agent.whenIdle()
    assert.equal(window(), 100000)
    if (operation === 'compact') await h.compact()
    else await h.setModel({ model: 'other', provider: 'p', efforts: ['high'] })
    assert.equal(window(), undefined)
  } finally { await h.dispose() }
})

test('a second Hermes turn reports only its own tokens, not the running total', async () => {
  const shared = state()
  const h = await host(shared)
  try {
    h.agent.followup(message('one'))
    await tick()
    h.complete('one', { model: 'gpt-6-sol', input: 1000, output: 10, total: 1010, calls: 1 })
    await h.agent.whenIdle()
    h.agent.followup(message('two'))
    await tick()
    // The gateway's cumulative input grew to 1500; this turn only spent 500.
    h.complete('two', { model: 'gpt-6-sol', input: 1500, output: 25, total: 1525, calls: 2 })
    await h.agent.whenIdle()
    const settlements = h.shared.events.filter(event => event.type === 'assistant/message')
    const second = settlements.at(-1)
    assert.deepEqual(second.data.usage, { inputTokens: 500, outputTokens: 15 })
  } finally { await h.dispose() }
})

test('a Hermes turn whose cumulative usage went backwards reports no figure', async () => {
  const shared = state()
  const h = await host(shared)
  try {
    h.agent.followup(message('one'))
    await tick()
    h.complete('one', { model: 'gpt-6-sol', input: 1000, output: 10, total: 1010, calls: 1 })
    await h.agent.whenIdle()
    h.agent.followup(message('two'))
    await tick()
    // Compaction can shrink the running total; a negative difference is not a measurement.
    h.complete('two', { model: 'gpt-6-sol', input: 400, output: 5, total: 405, calls: 2 })
    await h.agent.whenIdle()
    const settled = h.shared.events.filter(event => event.type === 'assistant/message').at(-1)
    assert.equal('usage' in settled.data, false, 'a negative difference is never reported')
    const end = h.shared.events.filter(event => event.type === 'turn/end').at(-1)
    assert.equal(end.data.usageAccounting.complete, false)
  } finally { await h.dispose() }
})

test('compaction on a fresh view compresses the owned conversation, not an undefined id', async () => {
  const h = await host()
  try {
    // Nothing has opened the native conversation yet: start() alone would leave
    // nativeSessionId undefined and send session.compress for no session.
    await h.compact()
    const compressed = h.shared.requests.filter(request => request.method === 'session.compress')
    assert.equal(compressed.length, 1)
    assert.equal(typeof compressed[0].params.session_id, 'string')
    assert.ok(compressed[0].params.session_id, 'the live native id, not undefined')
  } finally { await h.dispose() }
})

test('compaction marks the view unknown-outcome until the new fingerprint is committed', async () => {
  // A Host that dies between the rewrite and the saved fingerprint leaves a view that can neither
  // send nor be discarded, so the marker has to exist before the native rewrite starts.
  let during
  const h = await host(undefined, { onCompress: () => { during = structuredClone(h?.shared.mapping.get(sessionId)) } })
  try {
    await h.agent.followup(message('first'))
    await tick()
    h.complete('done')
    await h.agent.whenIdle()
    // The hook runs before the marker is observable through the closure below, so read it late.
    during = undefined
    await h.compact()
    assert.equal(during?.pending, true, 'the marker exists while the rewrite runs')
    assert.equal(h.shared.mapping.get(sessionId).pending, false, 'and is cleared once the fingerprint is saved')
  } finally { await h.dispose() }
})

test('a refused compaction clears the unknown-outcome marker', async () => {
  const h = await host(undefined, { rejectCompress: true })
  try {
    await assert.rejects(h.compact(), /compression refused/)
    assert.equal(h.shared.mapping.get(sessionId)?.pending, false, 'nothing was rewritten, so nothing is unknown')
  } finally { await h.dispose() }
})

test('compaction refuses when native history changed outside the view', async () => {
  const h = await host()
  try {
    // Prepare once so a fingerprint exists, then move the native history behind the view's back.
    await h.compact()
    h.shared.rows.push({ row_id: 999, role: 'user', text: 'external edit' })
    await assert.rejects(h.compact(), /history changed|reconciliation required/)
  } finally { await h.dispose() }
})

test('a projected history shorter than its row count is not mistaken for truncation', async () => {
  // Hermes returns `count` = stored rows and `messages` = their projection, so a smaller
  // `messages` is the projection merging rows, not data missing. Reaching for a canonical export
  // here hits an endpoint Hermes does not have and breaks every model change.
  const shared = state()
  shared.rows.push({ row_id: 1, role: 'user', text: 'original' })
  const projected = { count: 2, messages: [{ row_id: 1, role: 'user', text: 'original' }] }
  const h = await host(shared, {
    nativeInfo: { model: 'gpt-6-luna', provider: 'custom:openai' },
    history: () => structuredClone(projected),
    readCanonicalHistory: async () => { throw new Error('Hermes canonical history export failed (404)') },
  })
  try {
    await h.readSettings()
    const result = await h.setModel({ model: 'gpt-6.1-sol', provider: 'custom:openai', efforts: ['high', 'low'] })
    assert.equal(result.provider, 'custom:openai')
    assert.equal(shared.model, 'gpt-6.1-sol', 'the model changed without a canonical export')
  } finally { await h.dispose() }
})

test('a Hermes skill gesture is resolved by Hermes itself, not by a pshermes block', async () => {
  const h = await host(undefined, { dispatchSkill: 'HERMES-EXPANDED rewrite this' })
  try {
    h.agent.followup(message('/cognitive-rhythm-writing rewrite this'))
    await tick()
    // Hermes owns the expansion: pshermes asks it, then sends what Hermes built.
    const dispatch = h.shared.requests.find(entry => entry.method === 'command.dispatch')
    assert.ok(dispatch, 'Hermes was asked to dispatch the skill')
    assert.equal(dispatch.params.name, 'cognitive-rhythm-writing')
    assert.equal(dispatch.params.arg, 'rewrite this')
    const submitted = h.shared.requests.find(entry => entry.method === 'prompt.submit')
    assert.equal(submitted.params.text, 'HERMES-EXPANDED rewrite this')
    assert.doesNotMatch(submitted.params.text, /<skill_content/, 'pshermes rendered nothing')
  } finally { await h.dispose() }
})

test('a name Hermes does not know still reaches it as the owner typed it', async () => {
  const h = await host()   // no dispatchSkill: Hermes answers nothing for this name
  try {
    h.agent.followup(message('/not-a-skill do the thing'))
    await tick()
    const submitted = h.shared.requests.find(entry => entry.method === 'prompt.submit')
    assert.equal(submitted.params.text, '/not-a-skill do the thing',
      'an unresolved gesture is the owner’s own text and must not be swallowed')
  } finally { await h.dispose() }
})

test('the owner’s words reach Hermes without a pshermes preamble', async () => {
  const h = await host()
  try {
    h.agent.followup(message('バナナ'))
    await tick()
    const submitted = h.shared.requests.find(entry => entry.method === 'prompt.submit')
    // A preamble before the owner's text reads as an instruction and pulls the model out of the
    // conversation; the prompt must be the owner's words and nothing else.
    assert.equal(submitted.params.text, 'バナナ')
  } finally { await h.dispose() }
})

test('every requested skill is dispatched, not only the first', async () => {
  const h = await host(undefined, {})
  try {
    h.agent.followup(message('/alpha /beta do the thing'))
    await tick()
    // Hermes expands /beta only when it leads the argument, so a name it cannot resolve must not
    // cost the remaining gestures: each requested skill gets its own dispatch.
    const dispatched = h.shared.requests.filter(r => r.method === 'command.dispatch').map(r => r.params.name)
    assert.deepEqual(dispatched, ['alpha', 'beta'])
    const submitted = h.shared.requests.find(r => r.method === 'prompt.submit')
    assert.match(submitted.params.text, /do the thing/, 'the owner’s instruction still reaches Hermes')
  } finally { await h.dispose() }
})

test('an unresolved first skill does not cost the instruction or the other skill', async () => {
  // `missing` is unknown, `beta` resolves: the instruction belongs to whoever carried it.
  const h = await host(undefined, { dispatchSkills: { beta: 'BETA BODY\n\n{arg}' } })
  try {
    h.agent.followup(message('/missing /beta Translate this sentence'))
    await tick()
    const submitted = h.shared.requests.find(r => r.method === 'prompt.submit')
    assert.match(submitted.params.text, /Translate this sentence/,
      'the owner’s instruction still reaches Hermes')
    assert.match(submitted.params.text, /BETA BODY/, 'the resolvable skill still expands')
  } finally { await h.dispose() }
})

test('each skill chip names the skill whose body it shows', async () => {
  const h = await host(undefined, { dispatchSkills: { beta: 'BETA BODY\n\n{arg}' } })
  try {
    h.agent.followup(message('/missing /beta Translate this sentence'))
    await tick()
    h.complete()
    await h.agent.whenIdle()
    const chips = h.shared.events.filter(e => e.type === 'user/message'
      && e.data.source?.kind === 'skill-invocation')
    // The unknown name contributes nothing, so no chip may claim its body.
    assert.deepEqual(chips.map(c => c.data.source.name), ['beta'])
    assert.match(chips[0].data.content[0].text, /BETA BODY/)
  } finally { await h.dispose() }
})

test('post-dispatch checkpoint failure blocks preparation and publication until verified idle discard', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-native-pending-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const shared = state()
  let prepares = 0, publishes = 0, h
  const { deps: { isIdle } } = applyWiring({ agents: { list: () => [h.agent] }, mappings: { entries: () => [...shared.mapping] } })
  const engine = createApplyEngine({ directory, snapshot: { swap() {}, activate() {} }, deps: { isIdle,
    prepare: () => { prepares++; return { writes: [], environments: { hermes: {} } } },
    publish: () => { publishes++ }, restartHermesBackend: () => ({ ok: true }),
  } })
  // Same failure as the checkpoint regression: prompt.submit has already reached the gateway.
  h = await host(shared, { applyEngine: engine, lazyStart: true, mappings: {
    get: id => shared.mapping.get(id), async put(id, value) {
      if (value.checkpoint) throw new Error('checkpoint disk full')
      shared.mapping.set(id, structuredClone(value))
    },
  } })
  h.agent.followup(message('stream'))
  await tick(); h.delta('partial'); await h.agent.whenIdle()
  assert.equal(h.agent.status, 'idle')
  assert.ok(shared.requests.some(r => r.method === 'prompt.submit'))
  assert.equal(shared.mapping.get(sessionId).pending, true)
  assert.match(h.notifications.find(n => n.name === 'agent/error').error.message, /checkpoint disk full/)
  const blocked = async () => {
    const result = await engine.requestApply()
    assert.deepEqual([prepares, publishes], [0, 0])
    assert.equal(result.ok, false)
  }
  try { await blocked() } finally { await h.dispose() }
  const recovery = { resumeBusy: true, lazyStart: true, applyEngine: engine }
  h = await host(shared, recovery)
  try {
    await assert.rejects(h.discard(), /not idle/)
    await blocked()
  } finally { await h.dispose() }
  h = await host(shared, { ...recovery, resumeBusy: false })
  try {
    await blocked()
    assert.deepEqual(await h.discard(), { discarded: true })
    assert.equal(shared.mapping.get(sessionId).pending, false)
    assert.equal((await engine.requestApply()).ok, true)
    assert.deepEqual([prepares, publishes], [1, 1])
  } finally { await h.dispose() }
})


test('configured Hermes seat can discard its first unknown turn through the owned view route', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'seat-recovery-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const shared = state(), views = new Map(), routes = new Map()
  const mappings = { entries: () => [...shared.mapping], get: id => shared.mapping.get(id),
    views: () => [...views], rememberView: async (id, view) => views.set(id, view),
    put: async (id, value) => {
      if (value.checkpoint) throw new Error('checkpoint disk full')
      shared.mapping.set(id, structuredClone(value))
    } }
  const { deps: { isIdle } } = applyWiring({ agents: { list: () => [h.agent] }, mappings })
  let prepares = 0, publishes = 0, h
  const engine = createApplyEngine({ directory, snapshot: { swap() {}, activate() {} }, deps: { isIdle,
    prepare: () => { prepares++; return { writes: [], environments: { hermes: {} } } },
    publish: () => { publishes++ }, restartHermesBackend: () => ({ ok: true }),
  } })
  const ctx = { connection: { fetch: { register: route => routes.set(route.path, route) } }, effect: setup => setup() }
  const modelRoute = { model: 'fixture', provider: 'example' }, config = { sessionId, modelRoute }
  const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8')
  const direct = source.match(/^  if \(typeof config\.sessionId[^]*?^  \}/mu)?.[0]
  assert.ok(direct, 'the configured session is mounted during apply')
  const mount = async options => h = await host(shared, { mappings, nativeInfo: modelRoute, lazyStart: true, applyEngine: engine }, options)
  await new Function('config', 'mappings', 'mount', `return (async () => {${direct}})()`)(config, mappings, mount)
  t.after(h.dispose)
  await installConversations(ctx, config, { mappings, mount, discard: id => id === h.agent.id && h.discard() })
  h.agent.followup(message('first prompt')); await tick(); h.delta('partial'); await h.agent.whenIdle()
  assert.equal(mappings.get(sessionId).pending, true)
  assert.equal((await engine.requestApply()).ok, false)
  assert.deepEqual([prepares, publishes], [0, 0])
  const path = '/api/pshermes/hermes/discard'
  const post = id => routes.get(path).fetch(new Request(`http://localhost${path}`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: id }) }))
  assert.equal((await post('not-owned')).status, 404)
  const recovered = await post(sessionId)
  assert.equal(recovered.status, 200)
  assert.deepEqual(await recovered.json(), { discarded: true })
  assert.deepEqual(views.get(sessionId), { cwd: h.agent.session.header.cwd, modelRoute })
  assert.equal(mappings.get(sessionId).pending, false)
  assert.equal((await engine.requestApply()).ok, true)
  assert.deepEqual([prepares, publishes], [1, 1])
})
