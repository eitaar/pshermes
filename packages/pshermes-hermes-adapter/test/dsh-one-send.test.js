import test from 'node:test'
import assert from 'node:assert/strict'
import { probeCodexContract } from '../fixtures/codex-native-contract.mjs'

for (const outcome of ['completed', 'quota-sse', 'http429', 'transport', 'failed']) test(`rc.5 one managed dsh Send admits only native loop, not automatic title or retry: ${outcome}`, {
  skip: !process.env.PSHERMES_DSH_ENTRY, timeout: 120000,
}, async () => {
  const result = await probeCodexContract({ harness: 'dsh', mode: 'siwc-dsh-one-send-' + outcome })
  assert.equal(result.requestHeaders, 1)
  assert.equal(result.titleAttempts, 1, 'real first-prompt title service must be present')
  assert.equal(result.retries, 0, 'native retry service must honor managed maxRetries0')
  // Native recovery sees terminal error finishes; unknown-outcome throws bypass retry recovery entirely.
  assert.deepEqual(result.retryPolicies, ['http429', 'failed'].includes(outcome) ? [{ mode: 'normal', maxRetries: 0 }] : [])
  assert.equal(result.requests.length, 1, JSON.stringify(result))
  assert.deepEqual(result.admissions, ['1'])
  assert.deepEqual(result.requests[0], { receipt: '1', kind: 'agent-loop', model: 'gpt-6.1-sol', effort: 'high' })
  assert.deepEqual(result.turns, [outcome === 'completed' ? 'completed' : 'error'])
  assert.equal(JSON.stringify(result).includes('fixture-private-access'), false)
  const uncertain = ['quota-sse', 'transport'].includes(outcome)
  assert.deepEqual(result.uncertain, uncertain ? ['1'] : [])
  assert.deepEqual(result.finished, uncertain ? [] : ['1'])
  if (outcome === 'completed') assert.deepEqual(result.diagnostics, [])
  else {
    assert.equal(result.diagnostics.length, 1)
    const expected = { requestId: '1', sessionId: 'one-explicit-send', phase: outcome === 'transport' ? 'transport' : outcome === 'http429' ? 'http' : 'stream', terminalSeen: ['http429', 'failed'].includes(outcome) }
    if (outcome !== 'transport') expected.httpStatus = outcome === 'http429' ? 429 : 200
    if (outcome === 'quota-sse') Object.assign(expected, { providerCode: 'subscription_sharing_usage_limit_exceeded', failureStage: 'sse-terminal', lastEventType: 'error' })
    if (outcome === 'failed') Object.assign(expected, { providerCode: 'subscription_sharing_workplace_individual_usage_limit_exceeded', lastEventType: 'response.failed' })
    if (outcome === 'transport') expected.transportCode = 'ECONNRESET'
    assert.deepEqual(result.diagnostics[0], expected)
  }
})
