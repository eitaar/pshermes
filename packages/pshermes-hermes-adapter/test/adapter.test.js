import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { install } from '../src/index.js'

const sessionId = 'session-pshermes-poc'

for (const uncertain of [false, true]) {
  test(`Hermes retains dispatched attachments after ${uncertain ? 'a lost acknowledgement' : 'completion'}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'pshermes-hermes-retain-'))
    const previous = process.env.PSHERMES_UPLOADS_DIR
    process.env.PSHERMES_UPLOADS_DIR = root
    const h = harness({ submitError: uncertain ? 'lost prompt response' : null })
    h.ctx.attachments = { async *readFileStream() { yield Buffer.from('keep') } }
    try {
      const attempt = attemptFor('read the file')
      attempt.request.content.push({ type: 'file', attachment: { attachmentId: 'f', name: 'note.txt', bytes: 4 } })
      const pending = h.listeners[0](attempt)
      if (uncertain) await assert.rejects(pending, /lost prompt response/)
      else await pending
      const prompt = h.requests.find(({ method }) => method === 'prompt.submit').params.text
      assert.equal(await readFile(/^- (.+)$/m.exec(prompt)[1], 'utf8'), 'keep')
      assert.equal(h.requests.filter(({ method }) => method === 'prompt.submit').length, 1, 'no automatic resend')
    } finally {
      h.cleanup.forEach(dispose => dispose())
      if (previous === undefined) delete process.env.PSHERMES_UPLOADS_DIR
      else process.env.PSHERMES_UPLOADS_DIR = previous
      await rm(root, { recursive: true, force: true })
    }
  })
}

function harness({ reply = 'hello from hermes', submitError = null, nativeAgent = undefined, manual = false, backendExited } = {}) {
  const events = []
  const requests = []
  const listeners = []
  const frames = []
  const cleanup = []
  let onEvent
  const session = {
    id: sessionId,
    append(type, data, options) {
      const event = { type, data, seq: events.length, ...options }
      events.push(event)
      return event
    },
  }
  const gateway = {
    onEvent(listener) {
      onEvent = listener
      return () => { if (onEvent === listener) onEvent = undefined }
    },
    async advertiseServerRequests() { return [] },
    onServerRequest() { return () => {} },
    respond() {},
    respondError() {},
    close() {},
    async request(method, params) {
      requests.push({ method, params })
      if (method === 'session.create') return { session_id: 'native-1' }
      if (method === 'image.attach_bytes') return { attached: true }
      if (method !== 'prompt.submit') throw new Error(`unexpected ${method}`)
      if (submitError !== null) throw new Error(submitError)
      if (!manual) setImmediate(() => {
        onEvent?.('message.delta', { text: reply.slice(0, 4) }, 'native-1')
        onEvent?.('message.delta', { text: reply.slice(4) }, 'native-1')
        onEvent?.('message.complete', { text: reply }, 'native-1')
      })
      return { status: 'streaming' }
    },
  }
  const ctx = {
    logger: () => ({ info() {}, error() {} }),
    agents: { get: () => nativeAgent },
    sessions: { get: id => id === sessionId ? session : undefined, flush: async () => {} },
    sessionQuery: { readSession: async () => ({ events: [...events] }) },
    on: (_event, listener) => { listeners.push(listener) },
    effect: fn => { cleanup.push(fn()) },
    emit(subject, event, payload) {
      assert.equal(event, 'agent/assistant-stream')
      assert.equal(payload.agent.session, session)
      assert.equal(subject.session, session)
      frames.push(payload.frame)
    },
  }
  const backend = { port: 1, stop() {}, exited: () => backendExited?.() === true }
  install(ctx, { sessionId }, {
    startBackend: async () => backend,
    connectGateway: async () => gateway,
  })
  return { events, requests, listeners, ctx, frames, cleanup,
    publish: (type, payload, sid = 'native-1') => onEvent?.(type, payload, sid),
  }
}

const attemptFor = text => ({
  sessionId,
  request: { sessionId, requestId: 'rpc-1', content: [{ type: 'text', text }] },
})

test('forwards the turn to Hermes and records its reply', async () => {
  const { events, requests, listeners } = harness({ reply: 'hermes says hi' })
  const attempt = attemptFor('こんにちは')
  await listeners[0](attempt)
  assert.equal(attempt.handled, true)
  assert.deepEqual(requests.map(r => r.method), ['session.create', 'prompt.submit'])
  assert.equal(requests[1].params.session_id, 'native-1')
  // No pshermes preamble: the owner's words are the whole prompt.
  assert.equal(requests[1].params.text, 'こんにちは')
  const assistant = events.filter(e => e.type === 'assistant/message').at(-1)
  assert.equal(assistant.data.message.content[0].text, 'hermes says hi')
  assert.equal(assistant.data.message.source.provider, 'hermes')
  assert.equal(events.at(-1).type, 'turn/end')
})

test('a turn whose Hermes backend exits is released instead of blocking the session', async () => {
  let exited = false
  const h = harness({ manual: true, backendExited: () => exited })
  const pending = h.listeners[0](attemptFor('stuck'))
  await new Promise(setImmediate)
  exited = true
  const outcome = await Promise.race([
    pending.then(() => 'resolved', error => error.message),
    new Promise(resolve => setTimeout(() => resolve('still waiting'), 7000)),
  ])
  h.cleanup.forEach(dispose => dispose())
  assert.match(String(outcome), /backend exited/)
})

test('streams Hermes deltas before committing exactly one reply', async t => {
  const { events, frames, requests, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('stream'))
  t.after(async () => { publish('message.complete', { text: 'hello world' }); await pending })
  await new Promise(setImmediate)
  assert.equal(requests.at(-1).method, 'prompt.submit')
  assert.deepEqual(events, [])
  publish('message.delta', { text: 'hello ' })
  assert.equal(frames[0].type, 'start')
  assert.equal(frames.at(-1).chunk.text, 'hello ')
  assert.equal(events.some(e => e.type === 'assistant/message'), false)
  publish('message.delta', { text: 'world' })
  assert.equal(frames.at(-1).chunk.text, 'world')
  publish('message.complete', { text: 'hello world' })
  await pending
  const messages = events.filter(e => e.type === 'assistant/message')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].data.message.content[0].text, 'hello world')
  const liveChunks = frames.filter(f => f.type === 'chunk').map(({ time, chunk }) => ({ type: 'chunk', time, chunk }))
  assert.deepEqual(messages[0].data.stream.slice(0, liveChunks.length), liveChunks)
  assert.equal(liveChunks.some(frame => frame.chunk.type === 'finish'), false, 'terminal chunks belong to the durable settlement, not a late live cursor')
  assert.deepEqual(frames.at(-1).outcome, { kind: 'committed', eventType: 'assistant/message', seq: messages[0].seq })
  assert.equal(events.at(-1).data.reason.kind, 'completed')
  const count = frames.length
  publish('message.delta', { text: 'late' })
  assert.equal(frames.length, count)
})

test('reuses one Hermes session across turns', async () => {
  const { requests, events, frames, listeners } = harness()
  await listeners[0](attemptFor('one'))
  await listeners[0](attemptFor('two'))
  assert.equal(requests.filter(r => r.method === 'session.create').length, 1)
  assert.equal(requests.filter(r => r.method === 'prompt.submit').length, 2)
  assert.deepEqual(events.filter(e => e.type === 'turn/start').map(e => e.data.turn), [1, 2])
  assert.deepEqual(frames.map(f => f.revision), frames.map((_, i) => i + 1))
  assert.notEqual(frames[0].attemptId, frames.at(-1).attemptId)
})

test('a Hermes failure leaves the submission unhandled and writes nothing', async () => {
  const { events, listeners } = harness({ submitError: 'gateway down' })
  const attempt = attemptFor('boom')
  await assert.rejects(listeners[0](attempt), /gateway down/)
  assert.equal(attempt.handled, undefined)
  assert.deepEqual(events, [])
})

test('errors after a delta preserve the visible prefix and close the turn', async () => {
  const { events, frames, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('partial'))
  const rejected = assert.rejects(pending, /provider failed/)
  await new Promise(setImmediate)
  publish('message.delta', { text: 'visible prefix' })
  publish('error', { message: 'provider failed' })
  await rejected
  const reply = events.find(e => e.type === 'assistant/message')
  assert.equal(reply.data.interrupted, true)
  assert.equal(reply.data.message.content[0].text, 'visible prefix')
  assert.equal(events.at(-1).data.reason.kind, 'error')
  assert.equal(frames.at(-1).outcome.seq, reply.seq)
})

test('only the bound Hermes session can contribute text or finish the turn', async t => {
  const { events, frames, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('bound'))
  t.after(async () => { publish('message.complete', { text: 'final' }); await pending })
  await new Promise(setImmediate)
  publish('message.delta', { text: 'foreign secret' }, 'other-native')
  publish('message.complete', { text: 'foreign reply' }, 'other-native')
  assert.deepEqual(frames, [])
  assert.deepEqual(events, [])
  publish('message.delta', { text: 'provisional' })
  publish('message.complete', { text: 'authoritative final' })
  await pending
  const reply = events.find(e => e.type === 'assistant/message')
  assert.equal(reply.data.message.content[0].text, 'authoritative final')
  assert.equal(reply.data.stream.filter(f => f.chunk?.type === 'block-end').at(-1).chunk.block.text, 'authoritative final')
  assert.equal(frames.some(frame => frame.chunk?.type === 'block-end'), false)
})

test('a completion-only provider is saved and an empty completion falls back to its deltas', async () => {
  for (const [deltas, text, expected] of [[[], 'complete only', 'complete only'], [['hello ', 'world'], '', 'hello world']]) {
    const { events, frames, listeners, publish } = harness({ manual: true })
    const pending = listeners[0](attemptFor('fallback'))
    await new Promise(setImmediate)
    for (const text of deltas) publish('message.delta', { text })
    publish('message.complete', { text })
    await pending
    assert.equal(events.find(e => e.type === 'assistant/message').data.message.content[0].text, expected)
    assert.equal(frames.at(-1).outcome.kind, 'committed')
  }
})

test('Hermes error completions are not recorded as successful replies', async () => {
  for (const status of ['error']) {
    const { events, listeners, publish } = harness({ manual: true })
    const pending = listeners[0](attemptFor('failure'))
    const rejected = assert.rejects(pending, /hermes turn/)
    await new Promise(setImmediate)
    publish('message.complete', { status, text: 'not a successful response' })
    await rejected
    assert.deepEqual(events, [])
  }
})

test('interrupted completion closes an aborted turn rather than reporting failure', async () => {
  const { events, listeners, publish } = harness({ manual: true })
  const attempt = attemptFor('stop')
  const pending = listeners[0](attempt)
  await new Promise(setImmediate)
  publish('message.delta', { text: 'prefix' })
  publish('message.complete', { status: 'interrupted', text: 'prefix' })
  await pending
  assert.deepEqual(events.at(-1).data.reason, { kind: 'aborted', reason: { kind: 'user' } })
  assert.equal(events.find(e => e.type === 'assistant/message').data.interrupted, true)
  assert.equal(attempt.handled, true)
})

test('concurrent submissions are refused and teardown settles an active prefix', async () => {
  const { events, frames, cleanup, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('active'))
  const rejected = assert.rejects(pending, /disposed/)
  await new Promise(setImmediate)
  await assert.rejects(listeners[0](attemptFor('overlap')), /already running/)
  publish('message.delta', { text: 'before teardown' })
  cleanup.forEach(dispose => dispose())
  await rejected
  assert.equal(events.at(-1).data.reason.kind, 'error')
  assert.equal(frames.at(-1).type, 'end')
  const count = frames.length
  publish('message.delta', { text: 'after teardown' })
  assert.equal(frames.length, count)
})

test('Hermes keeps long and silent turns alive until native completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { events, listeners, publish, cleanup } = harness({ manual: true })
  const pending = listeners[0](attemptFor('slow'))
  let failure
  pending.catch(error => { failure = error })
  try {
    await new Promise(setImmediate)
    publish('message.delta', { text: 'working before the old cutoff' })
    t.mock.timers.tick(86_400_000)
    await new Promise(setImmediate)
    assert.equal(failure, undefined)
    assert.equal(events.some(event => event.type === 'turn/end'), false)
    publish('message.complete', { text: 'long task completed' })
    await pending
    assert.equal(events.at(-1).data.reason.kind, 'completed')
    assert.equal(events.find(e => e.type === 'assistant/message').data.message.content[0].text, 'long task completed')
  } finally { cleanup.forEach(dispose => dispose()); await pending.catch(() => {}) }
})

test('a rejected final append abandons the live attempt but still closes the turn', async () => {
  const { ctx, events, frames, listeners, publish } = harness({ manual: true })
  const session = ctx.sessions.get(sessionId)
  const append = session.append.bind(session)
  session.append = (type, ...args) => {
    if (type === 'assistant/message') throw new Error('final append rejected')
    return append(type, ...args)
  }
  const pending = listeners[0](attemptFor('cannot save'))
  const rejected = assert.rejects(pending, /final append rejected/)
  await new Promise(setImmediate)
  publish('message.delta', { text: 'visible' })
  publish('message.complete', { text: 'visible final' })
  await rejected
  assert.equal(frames.at(-1).outcome.kind, 'abandoned')
  assert.equal(events.at(-1).data.reason.kind, 'error')
  assert.equal(events.some(e => e.type === 'assistant/message'), false)
})

test('provider reasoning streams separately, survives settlement, and is not duplicated by fallback', async t => {
  const { events, frames, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('reasoning'))
  t.after(async () => { publish('message.complete', { text: 'answer' }); await pending })
  await new Promise(setImmediate)
  publish('thinking.delta', { text: 'waiting for provider' })
  assert.deepEqual(events, [])
  publish('reasoning.delta', { text: 'Check ' })
  publish('reasoning.delta', { text: 'the facts.' })
  publish('reasoning.available', { text: 'Check the facts.' })
  assert.equal(frames.at(-1).chunk.type, 'reasoning-delta')
  assert.equal(events.some(e => e.type === 'assistant/message'), false)
  publish('message.delta', { text: 'answer' })
  publish('message.complete', { text: 'answer', reasoning: 'Check the facts.' })
  await pending
  assert.deepEqual(events.find(e => e.type === 'assistant/message').data.message.content, [
    { type: 'reasoning', text: 'Check the facts.' }, { type: 'text', text: 'answer' },
  ])
})

test('Hermes records admitted attachments on the user message so dsh renders them natively', async t => {
  const { events, listeners, publish, ctx } = harness({ manual: true })
  ctx.attachments = { async readImage(ref) { return { ref, data: new Uint8Array([1, 2, 3]) } } }
  const attempt = attemptFor('look at this')
  attempt.request.content.push({ type: 'image',
    attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } })
  const pending = listeners[0](attempt)
  t.after(async () => { publish('message.complete', { text: 'done' }); await pending })
  await new Promise(setImmediate)
  publish('message.delta', { text: 'looking' })
  const user = events.find(event => event.type === 'user/message')
  assert.deepEqual(user.data.content.map(part => part.type), ['text', 'image'])
  assert.equal(user.data.content[1].attachment.attachmentId, 'img-1')
})

test('tool cards advertise calls before execution records and preserve command, output and final text', async t => {
  const { events, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('tools'))
  t.after(async () => { publish('message.complete', { text: 'done' }); await pending })
  await new Promise(setImmediate)
  publish('message.delta', { text: 'Checking now.' })
  publish('message.interim', { text: 'Checking now.', already_streamed: true })
  publish('tool.start', { tool_id: 'call-1', name: 'terminal', args: { command: 'printf safe' } })
  const output = { output: 'safe', exit_code: 0, error: null }
  publish('tool.complete', { tool_id: 'call-1', name: 'terminal', result: output })
  publish('tool.complete', { tool_id: 'call-1', name: 'terminal', result: output })
  publish('tool.start', { tool_id: 'call-1', name: 'terminal', args: { command: 'printf safe' } })
  const call = events.find(e => e.type === 'tool/call')
  const advertised = events.filter(e => e.type === 'assistant/message').at(-1)
  assert.equal(advertised.seq < call.seq, true)
  assert.equal(advertised.data.message.content[0].type, 'tool-call')
  assert.equal(advertised.data.message.content[0].id, call.data.callId)
  assert.equal(call.data.arguments, '{"command":"printf safe"}')
  const results = events.filter(e => e.type === 'tool/result')
  assert.equal(results.length, 1)
  assert.deepEqual(results[0].sourceEventSeqs, [call.seq])
  assert.equal(results[0].data.message.toolCallId, call.data.callId)
  assert.deepEqual(JSON.parse(results[0].data.message.content[0].text), output)
  publish('message.delta', { text: 'done' })
  publish('message.complete', { text: 'done' })
  await pending
  assert.equal(events.filter(e => e.type === 'assistant/message').at(-1).data.message.content[0].text, 'done')
  assert.equal(events.at(-1).data.reason.kind, 'completed')
})

test('out of order tool completion is paired and nonzero command exits are marked as errors', async t => {
  const { events, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('failed tool'))
  t.after(async () => { publish('message.complete', { text: 'failed' }); await pending })
  await new Promise(setImmediate)
  publish('tool.complete', { tool_id: 'call-2', name: 'terminal', args: { command: 'exit 2' },
    result: { output: 'failed', exit_code: 2 } })
  publish('message.complete', { text: 'failed' })
  await pending
  const result = events.find(e => e.type === 'tool/result')
  assert.equal(result.data.message.isError, true)
  assert.equal(events.filter(e => e.type === 'tool/call').length, 1)
})

test('a lost tool completion is recorded as unknown before closing a failed turn', async () => {
  const { events, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('interrupted tool'))
  const rejected = assert.rejects(pending, /socket lost/)
  await new Promise(setImmediate)
  publish('tool.start', { tool_id: 'pending-call', name: 'terminal', args: { command: 'printf safe' } })
  publish('error', { message: 'socket lost' })
  await rejected
  const result = events.find(e => e.type === 'tool/result')
  assert.equal(result.data.error.code, 'TOOL_OUTCOME_UNKNOWN')
  assert.equal(result.data.message.isError, true)
  assert.equal(events.at(-1).data.reason.kind, 'error')
})

test('foreign reasoning and tool events are ignored and completion-only reasoning is retained', async () => {
  const { events, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('isolate'))
  await new Promise(setImmediate)
  publish('reasoning.delta', { text: 'foreign thought' }, 'other-native')
  publish('tool.start', { tool_id: 'foreign', name: 'terminal', args: { command: 'secret' } }, 'other-native')
  assert.deepEqual(events, [])
  publish('message.complete', { text: 'answer', reasoning: 'public reasoning' })
  await pending
  assert.deepEqual(events.find(e => e.type === 'assistant/message').data.message.content, [
    { type: 'reasoning', text: 'public reasoning' }, { type: 'text', text: 'answer' },
  ])
})

test('parallel calls keep their results paired even when completions are reversed', async () => {
  const { events, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('parallel'))
  await new Promise(setImmediate)
  for (const id of ['a', 'b']) publish('tool.start', { tool_id: id, name: 'read_file', args: { path: id } })
  for (const id of ['b', 'a']) publish('tool.complete', { tool_id: id, name: 'read_file', result: id })
  publish('message.complete', { text: 'done' })
  await pending
  const calls = events.filter(e => e.type === 'tool/call')
  const results = events.filter(e => e.type === 'tool/result')
  assert.equal(calls.length, 2)
  assert.equal(results[0].data.message.toolCallId, calls[0].data.callId)
  assert.equal(results[1].data.message.toolCallId, calls[1].data.callId)
  assert.equal(results[0].data.message.content[0].text, 'a')
  const advertised = events.filter(e => e.type === 'assistant/message')[0]
  assert.equal(advertised.data.message.content.filter(b => b.type === 'tool-call').length, 2)
})

test('reasoning before and after a tool lives in distinct steps so Chat cannot overwrite it', async () => {
  const { events, listeners, publish } = harness({ manual: true })
  const pending = listeners[0](attemptFor('both thoughts'))
  await new Promise(setImmediate)
  publish('reasoning.delta', { text: 'before tool' })
  publish('tool.start', { tool_id: 'one', name: 'terminal', args: { command: 'printf safe' } })
  publish('tool.complete', { tool_id: 'one', name: 'terminal', result: { output: 'safe', exit_code: 0 } })
  publish('reasoning.delta', { text: 'after tool' })
  publish('message.complete', { text: 'done' })
  await pending
  const messages = events.filter(e => e.type === 'assistant/message')
  assert.deepEqual(messages.map(e => e.data.step), [1, 2])
  assert.equal(messages[0].data.message.content[0].text, 'before tool')
  assert.equal(messages[1].data.message.content[0].text, 'after tool')
  assert.deepEqual(events.filter(e => e.type === 'step/start').map(e => e.data.step), [1, 2])
  assert.deepEqual(events.filter(e => e.type === 'step/end').map(e => e.data.step), [1, 2])
  assert.equal(events.find(e => e.type === 'tool/result').data.step, 1)
})

test('reasoning prefixes survive provider errors and reused interim responses are not repeated', async () => {
  const h = harness({ manual: true })
  const pending = h.listeners[0](attemptFor('reasoning error'))
  const rejected = assert.rejects(pending, /failed/)
  await new Promise(setImmediate)
  h.publish('reasoning.delta', { text: 'public partial reasoning' })
  h.publish('error', { message: 'failed' })
  await rejected
  const thought = h.events.find(e => e.type === 'assistant/message')
  assert.equal(thought.data.interrupted, true)
  assert.deepEqual(thought.data.message.content, [{ type: 'reasoning', text: 'public partial reasoning' }])

  const next = h.listeners[0](attemptFor('interim'))
  await new Promise(setImmediate)
  h.publish('message.interim', { text: 'already delivered', already_streamed: false })
  h.publish('message.complete', { text: 'already delivered', response_reused: true })
  await next
  assert.equal(h.events.filter(e => e.type === 'assistant/message' && e.data.turn === 2).length, 1)
})

test('another session is ignored', async () => {
  const { listeners } = harness()
  const attempt = attemptFor('x')
  attempt.sessionId = 'session-other'
  await listeners[0](attempt)
  assert.equal(attempt.handled, undefined)
})

test('a native Agent on the target session is refused', async () => {
  const { listeners } = harness({ nativeAgent: { id: sessionId } })
  await assert.rejects(listeners[0](attemptFor('x')), /native Agent/)
})

test('only a ChatGPT entry depends on the managed registration', async () => {
  const { needsManagedAuthentication } = await import('../src/index.js')
  assert.equal(needsManagedAuthentication({ definition: { auth: 'chatgpt' } }), true)
  assert.equal(needsManagedAuthentication({ definition: { auth: 'api-key' } }), false)
  assert.equal(needsManagedAuthentication(undefined), false)
})

test('the seat pins the registry default instead of the native one', async () => {
  const { seatRoute } = await import('../src/index.js')
  assert.deepEqual(seatRoute({ model: 'gpt-6-sol', provider: 'custom:openai' }), { model: 'gpt-6-sol', provider: 'custom:openai' })
  assert.equal(seatRoute(undefined), undefined)
})

test('a declared Hermes off level survives while Pi keeps only representable levels', async () => {
  const { allowedEfforts } = await import('../src/index.js')
  const entry = { reasoning: { none: null, high: 'high' } }
  assert.deepEqual(allowedEfforts(entry, 'hermes'), ['none', 'high'])
  // Pi maps an unavailable level to null, so it offers only what the provider can represent.
  assert.deepEqual(allowedEfforts(entry, 'pi'), ['high'])
  assert.deepEqual(allowedEfforts({ reasoning: { off: null } }, 'pi'), ['off'])
  assert.equal(allowedEfforts(undefined, 'hermes'), undefined)
})

test('an image is queued with the native gateway before the prompt', async () => {
  const h = harness({ reply: 'saw it' })
  h.ctx.attachments = { async readImage() { return { data: new Uint8Array([1, 2, 3]) } } }
  const request = { sessionId, requestId: 'rpc-2', content: [{ type: 'text', text: 'look' },
    { type: 'image', attachment: { mediaType: 'image/png', bytes: 3 } }] }
  await h.listeners[0]({ sessionId, request })
  assert.deepEqual(h.requests.map(r => r.method), ['session.create', 'image.attach_bytes', 'prompt.submit'])
  assert.equal(h.requests[1].params.content_base64, Buffer.from([1, 2, 3]).toString('base64'))
  assert.equal(h.requests[2].params.text.endsWith('look'), true)
})
