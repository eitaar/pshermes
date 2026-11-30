import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServerRequestHandler } from '../src/runtime.js'

function fakeClient() {
  const calls = []
  return {
    calls,
    get responded() { return calls.filter(call => call.kind === 'respond') },
    get errors() { return calls.filter(call => call.kind === 'respondError') },
    respond(id, result) { calls.push({ kind: 'respond', id, result }) },
    respondError(id, code, message) { calls.push({ kind: 'respondError', id, code, message }) },
  }
}

const clarify = (id = 'srq-1', session = 'native') => ({ id, method: 'clarify',
  params: { session_id: session, questions: [{ qid: 'q0', question: 'Pick', choices: ['A'] }] } })

test('a clarify for this session reaches the composer and its answer is written back', async () => {
  const client = fakeClient()
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => ({ answers: { q0: 'A' } }), askApproval: async () => undefined })
  await handle(clarify())
  assert.deepEqual(client.calls, [{ kind: 'respond', id: 'srq-1', result: { answers: { q0: 'A' } } }])
})

test('a request addressed to another session is not answered and never reaches the composer', async () => {
  const client = fakeClient()
  let asked = 0
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => { asked += 1; return { answers: {} } }, askApproval: async () => undefined })
  await handle(clarify('srq-2', 'another'))
  assert.deepEqual(client.calls, [])
  assert.equal(asked, 0)
})

test('a request arriving before a session exists is not answered', async () => {
  const client = fakeClient()
  const handle = createServerRequestHandler({ client, sessionId: () => undefined,
    askClarify: async () => ({ answers: {} }), askApproval: async () => undefined })
  await handle(clarify())
  assert.deepEqual(client.calls, [])
})

test('an unsupported server request is declined with 4404 so another window may answer', async () => {
  const client = fakeClient()
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => ({ answers: {} }), askApproval: async () => undefined })
  await handle({ id: 'srq-3', method: 'preview.read', params: { session_id: 'native' } })
  assert.deepEqual(client.calls, [{ kind: 'respondError', id: 'srq-3', code: 4404, message: 'not shown here' }])
})

test('a cancelled approval writes no response frame', async () => {
  const client = fakeClient()
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => ({ answers: {} }), askApproval: async () => undefined })
  await handle({ id: 'srq-4', method: 'approval', params: { session_id: 'native', request_id: 'r', choices: ['once', 'deny'] } })
  assert.deepEqual(client.calls, [])
})

test('an approval choice is written verbatim', async () => {
  const client = fakeClient()
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => ({ answers: {} }), askApproval: async () => ({ choice: 'session' }) })
  await handle({ id: 'srq-5', method: 'approval', params: { session_id: 'native', request_id: 'r', choices: ['once', 'session', 'deny'] } })
  assert.deepEqual(client.calls, [{ kind: 'respond', id: 'srq-5', result: { choice: 'session' } }])
})

test('a failing ask is reported as an error response and the handler resolves', async () => {
  const client = fakeClient()
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => { throw new Error('composer unavailable') }, askApproval: async () => undefined })
  await handle(clarify('srq-6'))
  assert.deepEqual(client.calls, [{ kind: 'respondError', id: 'srq-6', code: -32000, message: 'composer unavailable' }])
})

test('request.cancel withdraws the card that is currently asking', async () => {
  const client = fakeClient()
  let seen
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: (params, signal) => new Promise(resolve => {
      seen = signal
      signal.addEventListener('abort', () => resolve({ answers: null }))
    }),
    askApproval: async () => undefined })
  const pending = handle(clarify('srq-7'))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(seen.aborted, false)
  handle.cancel('srq-7')
  await pending
  assert.equal(seen.aborted, true)
})

test('questions are asked one at a time even when two arrive together', async () => {
  const client = fakeClient()
  const started = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async params => { started.push(params.questions[0].qid); await gate; return { answers: { q0: 'A' } } },
    askApproval: async () => undefined })
  const first = handle({ id: 'srq-8', method: 'clarify', params: { session_id: 'native', questions: [{ qid: 'q0', question: 'One' }] } })
  const second = handle({ id: 'srq-9', method: 'clarify', params: { session_id: 'native', questions: [{ qid: 'q0', question: 'Two' }] } })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(started, ['q0'], 'the second ask waits for the first composer')
  release()
  await Promise.all([first, second])
  assert.deepEqual(started, ['q0', 'q0'])
  assert.equal(client.responded.length, 2)
})

test('a queued request cancelled before it starts never opens a card', async () => {
  const client = fakeClient()
  const asked = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async (params, signal) => { asked.push(signal); await gate; return { answers: { q0: 'A' } } },
    askApproval: async () => undefined })
  const first = handle(clarify('srq-a'))
  const second = handle(clarify('srq-b'))
  // The second is still waiting for the composer; cancelling it now must stop it ever asking.
  handle.cancel('srq-b')
  await new Promise(resolve => setTimeout(resolve, 10))
  release()
  await Promise.all([first, second])
  assert.equal(asked.length, 1, 'the cancelled request never reached the composer')
  assert.deepEqual(client.calls.map(call => call.id), ['srq-a'])
})

test('a withdrawn queued request writes no reply even after the queue drains', async () => {
  const client = fakeClient()
  let release
  const gate = new Promise(resolve => { release = resolve })
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => { await gate; return { answers: { q0: 'A' } } },
    askApproval: async () => ({ choice: 'once' }) })
  const first = handle(clarify('srq-c'))
  const second = handle({ id: 'srq-d', method: 'approval', params: { session_id: 'native', request_id: 'r', choices: ['once', 'deny'] } })
  handle.cancel('srq-d')
  release()
  await Promise.all([first, second])
  assert.deepEqual(client.calls.map(call => call.id), ['srq-c'])
})

test('shutdown aborts the card that is asking and stops later replies', async () => {
  const client = fakeClient()
  let seen
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: (params, signal) => new Promise(resolve => {
      seen = signal
      signal.addEventListener('abort', () => resolve({}))
    }),
    askApproval: async () => undefined })
  const pending = handle(clarify('srq-e'))
  await new Promise(resolve => setTimeout(resolve, 10))
  handle.close()
  await pending
  assert.equal(seen.aborted, true)
  assert.deepEqual(client.calls, [], 'a card withdrawn by shutdown writes no answer')
  await handle(clarify('srq-f'))
  assert.deepEqual(client.calls, [], 'a closed handler answers nothing')
})

test('a window-owned request declines with 4404 so the Desktop window can still answer it', async () => {
  const client = fakeClient()
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => ({ answers: {} }), askApproval: async () => undefined })
  // Hermes broadcasts window-owned requests to every attached client; -32601 would settle the
  // shared request immediately and discard the Desktop window's answer. 4404 only declines.
  for (const method of ['preview.read', 'preview.act', 'terminal.read', 'window.read', 'tour', 'theme.apply']) {
    await handle({ id: `srq-${method}`, method, params: { session_id: 'native' } })
  }
  assert.deepEqual(client.calls.map(call => [call.id, call.code]),
    ['preview.read', 'preview.act', 'terminal.read', 'window.read', 'tour', 'theme.apply'].map(method => [`srq-${method}`, 4404]))
})

test('a credential prompt is never declined, because the decline result would be stored as the secret', async () => {
  const client = fakeClient()
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => ({ answers: {} }), askApproval: async () => undefined })
  // Hermes turns a unanimous decline into {value: "<error JSON>"}, a NONEMPTY string that its
  // secret callback saves to .env. Leaving the request unanswered is the safe outcome.
  for (const method of ['secret', 'sudo', 'vault.unlock_prompt', 'vault.save_login', 'vault.code', 'theme.pick']) {
    await handle({ id: `srq-${method}`, method, params: { session_id: 'native' } })
  }
  assert.deepEqual(client.calls, [], 'no response may be written for a prompt whose result becomes a secret')
})

test('a locally dismissed approval is withdrawn natively instead of left waiting', async () => {
  const client = fakeClient()
  const dismissal = Object.assign(new Error('user dismissed'), { code: 'ASK_CANCELLED' })
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => ({}),
    askApproval: async () => { throw dismissal } })
  await handle({ id: 'srq-x', method: 'approval', params: { session_id: 'native', request_id: 'r', choices: ['once', 'deny'] } })
  // Local dismissal withdraws nothing natively on its own; Hermes then waits out its own deadline.
  // An error result reaches withdraw_gateway_approval, which Hermes documents as "cancelled, not denied".
  assert.deepEqual(client.calls, [{ kind: 'respondError', id: 'srq-x', code: -32000, message: 'user dismissed' }])
})

test('a native withdrawal still writes nothing, so a cancel is never reported as a refusal', async () => {
  const client = fakeClient()
  let controller
  const handle = createServerRequestHandler({ client, sessionId: () => 'native',
    askClarify: async () => ({}),
    askApproval: (params, signal) => new Promise((_resolve, reject) => {
      controller = signal
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'ASK_CANCELLED' })))
    }) })
  const pending = handle({ id: 'srq-y', method: 'approval', params: { session_id: 'native', request_id: 'r', choices: ['once', 'deny'] } })
  await new Promise(resolve => setTimeout(resolve, 10))
  handle.cancel('srq-y')
  await pending
  assert.equal(controller.aborted, true)
  assert.deepEqual(client.calls, [], 'Hermes withdrew this request; answering would fabricate a decision')
})
