import assert from 'node:assert/strict'
import { test } from 'node:test'
import { probeCodexContract } from '../fixtures/codex-native-contract.mjs'
import { guardDshAdmission } from '../src/dsh-auth.js'

test('dsh API-key selections keep native busy behavior without resolving ChatGPT credentials', async () => {
  let calls = 0
  const services = { sessionController: { create() {}, prompt() {}, selectModel: async () => { calls++; return 'native' } },
    agents: { get: () => ({ status: 'running' }) },
    sessionQuery: { observeSession: async () => ({ header: {}, projections: { values: { modelSelection: { next: null } } }, [Symbol.dispose]() {} }) } }
  const dispose = guardDshAdmission({ get: key => services[key] }, { preflight: async () => { assert.fail('API-key route must not renew ChatGPT') } })
  try { assert.equal(await services.sessionController.selectModel({ sessionId: 'busy-river', provider: 'river', model: 'deepseek' }), 'native') }
  finally { dispose() }
  assert.equal(calls, 1)
})

for (const outcome of ['completed', 'truncated', 'failed']) test(`managed dsh ${outcome} uses request-scoped access through the native tool loop`, {
  skip: !process.env.PSHERMES_DSH_ENTRY, timeout: 120000,
}, async () => {
  const result = await probeCodexContract({ harness: 'dsh', mode: 'siwc-managed-' + outcome })
  assert.equal(result.nativeRefreshCalls, 0)
  assert.equal(result.completed, outcome === 'completed')
  assert.equal(result.toolCalls, outcome === 'completed' ? 1 : 0)
  assert.equal(result.requests.length, outcome === 'completed' ? 3 : 2)
  assert.equal(result.admissions, result.requests.length)
  assert.equal(result.settlements, outcome === 'completed' ? 3 : outcome === 'failed' ? 2 : 1)
  assert(!JSON.stringify(result).includes('fixture-siwc-access-only'), 'provider errors must not expose access credentials')
  assert.equal(result.uncertain, outcome === 'truncated')
  for (const request of result.requests) {
    assert.equal(request.bearerMatches, true)
    assert.equal(request.url, 'https://api.openai.com/v1/responses')
    assert.equal(request.body.model, 'gpt-6.1-sol')
    assert.equal(request.body.reasoning.effort, 'high')
    assert.equal(request.body.store, false)
    assert.equal(request.body.stream, true)
    for (const field of ['previous_response_id', 'max_output_tokens', 'temperature', 'metadata', 'prompt_cache_retention']) assert(!Object.hasOwn(request.body, field))
  }
  if (outcome === 'completed') {
    assert.equal(result.finalResponse, 'offline complete')
    assert.deepEqual(result.requests[2].body.input.slice(0, result.requests[1].body.input.length), result.requests[1].body.input)
    assert.deepEqual(result.requests[2].body.input.slice(-2).map(item => item.type), ['function_call', 'function_call_output'])
  }
})
