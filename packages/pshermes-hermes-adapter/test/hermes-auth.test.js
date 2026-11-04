import test from 'node:test'
import assert from 'node:assert/strict'
import { probeCodexContract } from '../fixtures/codex-native-contract.mjs'

const enabled = process.env.PSHERMES_CODEX_CONTRACT === '1'
test('Hermes fixture survives unavailable Windows WMI without allowing native child processes', { skip: !enabled || process.platform !== 'win32', timeout: 60000 }, async () => {
  const result = await probeCodexContract({ harness: 'hermes', mode: 'platform-fallback' })
  assert.equal(result.pluginLoaded, true)
  assert.equal(result.restartCalls, 0)
})
test('Hermes refuses the effective prohibited body before auth and settles definite HTTP rejection', { skip: !enabled, timeout: 60000 }, async () => {
  const result = await probeCodexContract({ harness: 'hermes', mode: 'siwc-product-boundary' })
  assert.deepEqual(result.invalidRefusedBeforeLeaseAndHttp, Array(15).fill(true))
  assert.equal(result.http401Requests, 1)
  assert.equal(result.http401Finished, 1)
  assert.equal(result.http401Uncertain, 0)
  assert.equal(result.redacted, true)
  assert.equal(result.forbidden, 0)
})
test('Hermes product provider reserves each native request and settles tool continuation', { skip: !enabled, timeout: 60000 }, async () => {
  const result = await probeCodexContract({ harness: 'hermes', mode: 'siwc-product-loop' })
  assert.equal(result.completed, true)
  assert.equal(result.toolCalls, 1)
  assert.equal(result.requests.length, 3)
  assert.deepEqual(result.leases, { begun: 3, finished: 3, uncertain: 0 })
  for (const request of result.requests) {
    assert.equal(request.url, 'https://api.openai.com/v1/responses')
    assert.equal(request.bearerMatches, true)
    assert.equal(request.body.model, 'gpt-6.1-sol')
    assert.equal(request.body.reasoning.effort, 'high')
    assert.equal(request.body.store, false)
    assert.equal(request.body.stream, true)
    assert.equal(Object.hasOwn(request.body, 'max_output_tokens'), false)
  }
  assert(result.requests[2].body.input.some(item => item.type === 'function_call_output'))
})
test('Hermes managed route refuses primary factory failure and auxiliary fallback before HTTP', { skip: !enabled, timeout: 60000 }, async () => {
  const result = await probeCodexContract({ harness: 'hermes', mode: 'siwc-refusal' })
  assert.deepEqual(result, { primaryRefused: true, missingRefused: true, auxiliaryRefused: true, httpRequests: 0, forbidden: 0 })
})
