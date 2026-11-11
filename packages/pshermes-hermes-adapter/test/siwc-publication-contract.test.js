import assert from 'node:assert/strict'
import { test } from 'node:test'

const enabled = process.env.PSHERMES_CODEX_CONTRACT === '1'
async function probe(fault = 'none') {
  const fixture = await import('../fixtures/siwc-publication-contract.mjs').catch(error => {
    if (error.code === 'ERR_MODULE_NOT_FOUND') return {}
    throw error
  })
  assert.equal(typeof fixture.probeSiwcPublication, 'function', 'cross-process publication fixture must exist')
  return fixture.probeSiwcPublication(fault)
}

let successful
const success = () => successful ??= probe()
function assertSessionWire(session) {
  const first = { role: 'user', content: [{ type: 'input_text', text: 'first synthetic input' }] }
  const context = [first, { type: 'message', role: 'assistant',
    content: [{ type: 'output_text', text: 'first synthetic reply', annotations: [] }], status: 'completed', id: 'msg_1' },
  { role: 'user', content: [{ type: 'input_text', text: 'second synthetic input' }] }]
  const expected = [[first], context, [...context,
    { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'fixture_tick', arguments: '{}' },
    { type: 'function_call_output', call_id: 'call_fixture', output: 'fixture tool ran' }]]
  session.requests.forEach((request, index) => {
    const { body } = request
    assert.equal(request.url, 'https://api.openai.com/v1/responses')
    assert.equal(request.bearerMatches, true)
    assert.equal(body.model, 'gpt-6.1-sol')
    assert.equal(body.reasoning.effort, 'high')
    assert.equal(body.store, false)
    assert.equal(body.stream, true)
    assert.deepEqual(['background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata',
      'moderation', 'multi_agent', 'prompt', 'prompt_cache_retention', 'safety_identifier', 'temperature',
      'top_logprobs', 'top_p', 'truncation', 'user', 'previous_response_id'].filter(key => Object.hasOwn(body, key)), [])
    assert.equal(body.tools, undefined)
    assert.deepEqual(body.input[0], { type: 'additional_tools', role: 'developer', tools: [{ type: 'function',
      name: 'fixture_tick', description: 'A local synthetic tool.', parameters: { type: 'object', properties: {} }, strict: false }] })
    assert.equal(body.input[1].role, 'developer')
    assert.equal(typeof body.input[1].content, 'string')
    assert.deepEqual(body.input.slice(2), expected[index])
  })
}

function assertCentralTuple(actual) {
  assert.equal(actual.centralCredentialMatchesExpected, true, 'persisted access/refresh/expiry must equal the exact expected tuple')
}

function assertRotation(actual) {
  assertCentralTuple(actual)
  assert.equal(actual.centralEpoch, 1)
  assert.equal(actual.refreshCalls, 1)
  assert.equal(actual.generationUnchanged, true)
}

function assertRefusedSessions(actual, codes) {
  assertCentralTuple(actual)
  assert.equal(actual.sessions.length, 2)
  assert.equal(actual.stagedFilesRemaining, 0)
  assert.equal(actual.secretInOutput, false)
  assert.equal(actual.refreshInNativeFiles, false)
  assert.equal(actual.permissionChecksBeforeWrites, true)
  assert.equal(actual.childrenExited, true)
  for (const session of actual.sessions) {
    assert.equal(session.requests.length, 1)
    assert.equal(session.nativeRefreshCalls, 0)
    assert.equal(session.toolCalls, 0)
    assert.equal(session.finalResponse, 'first synthetic reply')
    assert.deepEqual(session.admittedEpochs, [0, 0])
    assert.deepEqual(session.refusal.after, session.refusal.before)
    assert(codes.includes(session.refusal.code), session.refusal.code)
    assertSessionWire(session)
  }
}

test('separate native sessions contend on one durable authority and adopt one rotated access credential', { skip: !enabled, timeout: 120000 }, async () => {
  const actual = await success()
  assert.equal(new Set(actual.nativePids).size, 2)
  assertRotation(actual)
  assert(actual.refreshPids.every(pid => !actual.nativePids.includes(pid)))
  assert.deepEqual(actual.sessions.map(session => session.sessionId), ['siwc-publication-a', 'siwc-publication-b'])
  assert.equal(actual.lockContention, true)
  assert.equal(actual.attemptPending, false)
  for (const session of actual.sessions) {
    assert.equal(session.nativeRefreshCalls, 0)
    assert.equal(session.completed, true)
    assert.equal(session.toolCalls, 1)
    assert.equal(session.finalResponse, 'offline complete')
    assert.equal(session.requests.length, 3)
    assert.deepEqual(session.admittedEpochs, [0, 0, 1])
    assert.equal(session.refusal, undefined)
    assertSessionWire(session)
  }
  assert.equal(actual.refreshInNativeFiles, false)
  assert.equal(actual.secretInOutput, false)
  assert.equal(actual.permissionChecksBeforeWrites, true)
  assert.equal(actual.stagedFilesRemaining, 0)
  assert.equal(actual.childrenExited, true)
})

for (const fault of ['retained-refresh', 'retained-access', 'wrong-expiry']) {
  test(`rotation oracle rejects ${fault} despite successful native turns`, { skip: !enabled, timeout: 120000 }, async () => {
    const actual = await probe(fault)
    assert.equal(actual.sessions.length, 2)
    for (const session of actual.sessions) {
      assert.equal(session.requests.length, 3)
      assert.equal(session.completed, true)
      assertSessionWire(session)
    }
    assert.equal(actual.secretInOutput, false)
    assert.equal(actual.childrenExited, true)
    assert.throws(() => assertRotation(actual), { name: 'AssertionError' })
  })
}

test('publication wire oracle rejects individually corrupted auth, context and tool replay', { skip: !enabled, timeout: 120000 }, async () => {
  const actual = await success()
  for (const corrupt of [
    request => { request.url = 'https://foreign.invalid/responses' },
    request => { request.bearerMatches = false },
    request => { request.body.model = 'wrong-model' },
    request => { request.body.reasoning.effort = 'low' },
    request => { delete request.body.input },
    request => { request.body.input.findLast(item => item.role === 'user').content[0].text += ' CORRUPTED' },
    request => { request.body.input.push(structuredClone(request.body.input.find(item => item.role === 'user'))) },
    request => { request.body.input.find(item => item.type === 'function_call').call_id = 'wrong-call' },
    request => { request.body.input.find(item => item.type === 'function_call_output').output = 'wrong-output' },
    request => { request.body.input.splice(2, 0, { role: 'developer', content: 'unexpected' }) },
  ]) {
    const session = structuredClone(actual.sessions[0])
    corrupt(session.requests.at(-1))
    assert.throws(() => assertSessionWire(session))
  }
})

for (const point of ['permission', 'write', 'sync', 'rename']) {
  test(`rotated central ${point} failure refuses both native inputs and fresh-process recovery`, { skip: !enabled, timeout: 120000 }, async () => {
    const actual = await probe('store-' + point)
    assert.equal(actual.refreshCalls, 1)
    assert.equal(actual.centralEpoch, 0)
    assert.equal(actual.attemptPending, true)
    assert.equal(actual.restartRefusal, 'fixture/refresh-uncertain')
    assert.equal(actual.refreshCallsAfterRestart, 1)
    assert.equal(actual.restartPreservedState, true)
    assert.deepEqual(actual.injections, [{ point, wroteBytes: point === 'sync' || point === 'rename' }])
    assertRefusedSessions(actual, ['fixture/publication-failed', 'fixture/refresh-uncertain'])
  })
  test(`native snapshot ${point} failure cannot authorize an input using a stale file`, { skip: !enabled, timeout: 120000 }, async () => {
    const actual = await probe('snapshot-' + point)
    assert.equal(actual.refreshCalls, 1)
    assert.equal(actual.centralEpoch, 1)
    assert.equal(actual.attemptPending, false)
    assert.deepEqual(actual.nativeEpochsAtRefusal, [0, 0])
    assert.equal(actual.restartRefusal, undefined)
    assert.equal(actual.refreshCallsAfterRestart, 1)
    assert.equal(actual.restartPreservedState, true)
    assert.deepEqual(actual.injections, [{ point, wroteBytes: point === 'sync' || point === 'rename' },
      { point, wroteBytes: point === 'sync' || point === 'rename' }])
    assertRefusedSessions(actual, ['fixture/publication-failed'])
  })
}

for (const [fault, epochs] of [['snapshot-stale', [0, 0]], ['snapshot-extra', [1, 1]]]) {
  test(`native rejects ${fault} before changing its conversation`, { skip: !enabled, timeout: 120000 }, async () => {
    const actual = await probe(fault)
    assert.equal(actual.refreshCalls, 1)
    assert.equal(actual.centralEpoch, 1)
    assert.equal(actual.attemptPending, false)
    assert.deepEqual(actual.nativeEpochsAtRefusal, epochs)
    assert.deepEqual(actual.injections.map(entry => entry.point), [fault, fault])
    assert.equal(actual.restartRefusal, undefined)
    assert.equal(actual.refreshCallsAfterRestart, 1)
    assert.equal(actual.restartPreservedState, true)
    assertRefusedSessions(actual, ['fixture/access-snapshot-invalid'])
  })
}

for (const [fault, epoch, attempt, codes, restart] of [
  ['unknown', 0, true, ['fixture/refresh-uncertain'], 'fixture/refresh-uncertain'],
  ['crash', 0, true, ['fixture/refresh-uncertain', 'fixture/lock-timeout'], 'fixture/refresh-uncertain'],
  ['lost-lock', 0, true, ['fixture/lock-lost', 'fixture/lock-timeout'], 'fixture/refresh-uncertain'],
  ['generation', 99, false, ['fixture/adoption-required'], 'fixture/adoption-required'],
  ['generation-at-rename', 99, false, ['fixture/publication-failed', 'fixture/adoption-required'], 'fixture/adoption-required'],
  ['lost-lock-at-rename', 0, true, ['fixture/publication-failed', 'fixture/lock-timeout'], 'fixture/refresh-uncertain'],
]) {
  test(`${fault} during refresh cannot replay credentials or overwrite a newer grant`, { skip: !enabled, timeout: 120000 }, async () => {
    const actual = await probe(fault)
    assert.equal(actual.faultTriggered, true)
    assert.equal(actual.refreshCalls, 1)
    assert.equal(actual.centralEpoch, epoch)
    assert.equal(actual.attemptPending, attempt)
    assert.equal(actual.generationUnchanged, !fault.startsWith('generation'))
    assert.equal(actual.restartRefusal, restart)
    assert.equal(actual.refreshCallsAfterRestart, 1)
    assert.equal(actual.restartPreservedState, true)
    if (fault === 'crash' || fault.startsWith('lost-lock')) {
      assert.equal(actual.lockRetainedBeforeRepair, true)
      assert.equal(actual.manualRepairAfterExit, true)
    }
    if (fault === 'crash') assert.equal(actual.crashObserved, true)
    assertRefusedSessions(actual, codes)
  })
}
