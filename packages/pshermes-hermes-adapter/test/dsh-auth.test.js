import assert from 'node:assert/strict'
import { test } from 'node:test'
import { probeCodexContract } from '../fixtures/codex-native-contract.mjs'
import { guardDshAdmission, installDshAuthentication } from '../src/dsh-auth.js'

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

for (const status of [401, 429, 500, 200]) test(`managed dsh cancels discarded HTTP ${status} bodies`, async t => {
  let cancelled = false
  const body = new ReadableStream({ cancel() { cancelled = true } })
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { status, headers: { 'content-type': 'text/plain' } }))
  let stream, dispose
  const settled = []
  const services = { credentials: { resolve: async () => undefined }, agents: { get: () => ({ status: 'running' }) } }
  installDshAuthentication({ get: key => services[key],
    on: (event, callback) => { assert.equal(event, 'llm/stream'); stream = callback; return () => {} },
    effect: setup => { dispose = setup() },
  }, { models: ['fixture-model'], authority: {
    begin: async () => ({ requestId: 'request', accessToken: 'fixture-access' }),
    finish: async id => settled.push(['finish', id]), uncertain: async id => settled.push(['uncertain', id]),
  } })
  try {
    const run = async () => {
      for await (const _ of stream({ provider: 'openai', model: 'fixture-model', sessionId: 'session' }, async function* () {
        const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST' })
        assert.equal(await response.text(), 'Managed ChatGPT request failed')
        yield { type: 'finish', reason: { kind: 'error' } }
      })) { /* Drain the native stream boundary. */ }
    }
    if (status >= 400 && status < 500) await run()
    else await assert.rejects(run(), { code: 'auth/request-failed' })
    assert.equal(cancelled, true)
    assert.deepEqual(settled, [[status >= 400 && status < 500 ? 'finish' : 'uncertain', 'request']])
  } finally { dispose() }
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
