import assert from 'node:assert/strict'
import { test } from 'node:test'

const enabled = process.env.PSHERMES_CODEX_CONTRACT === '1'
let probe
const result = async () => {
  const { probeCodexContract } = await import('../fixtures/codex-native-contract.mjs')
  return probe ??= probeCodexContract({ harness: 'dsh', mode: 'siwc-controller' })
}

function assertControllerWire(requests) {
  for (const [index, record] of requests.entries()) {
    assert.equal(record.url, 'https://api.openai.com/v1/responses')
    assert.equal(record.bearerMatches, true)
    assert.equal(record.body.model, 'gpt-6.1-sol')
    assert.equal(record.body.reasoning?.effort, 'high')
    assert.equal(record.body.store, false)
    assert.equal(record.body.stream, true)
    assert(Array.isArray(record.body.input))
    assert.deepEqual(['background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata',
      'moderation', 'multi_agent', 'prompt', 'prompt_cache_retention', 'safety_identifier', 'temperature',
      'top_logprobs', 'top_p', 'truncation', 'user', 'previous_response_id'].filter(field => Object.hasOwn(record.body, field)), [])
    assert.equal(record.body.input.some(item => item.role === 'system'), false)
    assert.equal(record.body.input[0]?.role, 'developer')
    assert.equal(typeof record.body.input[0].content, 'string')
    const expectedContext = []
    for (let turn = 1; turn <= index + 1; turn++) {
      expectedContext.push({ role: 'user', content: [{ type: 'input_text', text: 'controller input ' + turn }] })
      if (turn <= index) expectedContext.push({ type: 'message', role: 'assistant',
        content: [{ type: 'output_text', text: 'controller reply ' + turn, annotations: [] }],
        status: 'completed', id: 'msg_controller_' + turn })
    }
    assert.deepEqual(record.body.input.slice(1), expectedContext, 'controller dispatch must retain exact native context')
  }
}

test('dsh controller wire oracle rejects individually corrupted native request records', { skip: !enabled, timeout: 60000 }, async () => {
  const actual = await result()
  assertControllerWire(actual.requests)
  for (const corrupt of [
    record => { record.url = 'https://foreign.invalid/responses' },
    record => { record.bearerMatches = false },
    record => { record.body.model = 'wrong-model' },
    record => { record.body.reasoning.effort = 'low' },
    record => { delete record.body.input },
    record => { record.body.input.at(-1).content[0].text += ' CORRUPTED' },
    record => { record.body.input.find(item => item.role === 'assistant').content[0].text += ' CORRUPTED' },
    record => { record.body.input.push(structuredClone(record.body.input.find(item => item.role === 'user'))) },
    record => { record.body.input.splice(1, 0, { role: 'developer', content: 'unexpected instruction' }) },
  ]) {
    const requests = structuredClone(actual.requests)
    corrupt(requests.at(-1))
    assert.throws(() => assertControllerWire(requests), { name: 'AssertionError' })
  }
})

test('dsh admission guard disposal restores both native methods while the controller remains alive', { skip: !enabled, timeout: 60000 }, async () => {
  const actual = await result()
  assert.equal(actual.guardDisposals.length, 3)
  for (const disposal of actual.guardDisposals) {
    assert.deepEqual(disposal, { controllerAlive: true, createRestored: true, promptRestored: true })
  }
})

test('native dsh controller retains SIWC identity and history through input renewal and cold resume', { skip: !enabled, timeout: 60000 }, async () => {
  const actual = await result()
  assert.equal(actual.sessionId, 'siwc-controller-fixture')
  assert.equal(actual.coldResume, true)
  assert.equal(actual.lifecycleRefreshCalls, 1)
  assert.equal(actual.nativeRefreshCalls, 0)
  assert.equal(actual.metadataResolveCalls, 0)
  assert.equal(actual.completedTurns, 4)
  assert.equal(actual.requests.length, 4)
  assertControllerWire(actual.requests)
  assert(actual.nativeHeaders.length >= 2, 'observe initial and cold-resume native request headers')
  assert(actual.nativeHeaders.every(header => header.config.provider === 'openai'
    && header.config.model === 'gpt-6.1-sol' && header.config.reasoningEffort === 'high'))
})

test('dsh controller auth refusals precede live, inbox and persisted-history mutation', { skip: !enabled, timeout: 60000 }, async () => {
  const actual = await result()
  assert.deepEqual(actual.refusals.map(item => item.name), [
    'busy-renewal', 'failed-live-input', 'failed-create', 'cancelled-input', 'replaced-live-input',
    'failed-cold-resume', 'replaced-cold-resume', 'replaced-create',
  ])
  for (const refusal of actual.refusals) {
    assert.equal(refusal.refused, true, refusal.name)
    assert.equal(refusal.code, ({ 'busy-renewal': 'fixture/admission-busy',
      'failed-live-input': 'fixture/refresh-failed', 'failed-create': 'fixture/refresh-failed',
      'cancelled-input': 'gateway/cancelled', 'replaced-live-input': 'fixture/adoption-required',
      'failed-cold-resume': 'fixture/refresh-failed', 'replaced-cold-resume': 'fixture/adoption-required',
      'replaced-create': 'fixture/adoption-required' })[refusal.name], refusal.name)
    assert.deepEqual(refusal.after, refusal.before, refusal.name + ' must leave native state/dispatch unchanged')
  }
  for (const name of ['failed-cold-resume', 'replaced-cold-resume']) {
    const refusal = actual.refusals.find(item => item.name === name)
    assert.equal(refusal.before.liveAgent, false, name)
    assert.equal(refusal.before.liveSession, false, name)
  }
  for (const name of ['busy-renewal', 'cancelled-input']) {
    assert.equal(actual.refusals.find(item => item.name === name).authChecks, 0, name)
  }
})

test('dsh native codec, access and prompt validation remain enforced around auth admission', { skip: !enabled, timeout: 60000 }, async () => {
  const actual = await result()
  assert.deepEqual(actual.validation.map(item => item.name), ['invalid-arguments', 'invalid-time-zone', 'blank-content', 'unauthorized'])
  for (const item of actual.validation) {
    assert.equal(item.refused, true, item.name)
    assert.equal(item.code, ({ 'invalid-arguments': 'gateway/input-invalid',
      'invalid-time-zone': 'session/invalid-time-zone', 'blank-content': 'gateway/bad-request',
      unauthorized: 'remote-access/denied' })[item.name], item.name)
    assert.deepEqual(item.after, item.before, item.name)
  }
  assert.equal(actual.validation.find(item => item.name === 'invalid-arguments').authChecks, 0)
  assert.equal(actual.validation.find(item => item.name === 'unauthorized').authChecks, 0)
})
