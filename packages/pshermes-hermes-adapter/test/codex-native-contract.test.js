import assert from 'node:assert/strict'
import { test } from 'node:test'

const enabled = process.env.PSHERMES_CODEX_CONTRACT === '1'
const probe = async (harness, mode) => (await import('../fixtures/codex-native-contract.mjs')).probeCodexContract({ harness, mode })

test('Codex catalog inspection never resolves or refreshes live auth', { skip: !enabled }, async () => {
  for (const harness of ['pi', 'dsh', 'hermes']) {
    const value = await probe(harness)
    assert.equal(value.refreshCalls, 0)
    assert.equal(value.dispatchCalls, 0)
    assert.equal(value.catalogAuthResolutions, 0, `${harness} catalog enters request credential resolution`)
  }
})

test('native Pi preserves Codex subscription and direct transport', { skip: !enabled }, async () => {
  const value = await probe('pi')
  assert.equal(value.nativeApi, 'openai-codex-responses')
  assert.equal(value.subscription, true)
  assert.equal(value.offSupported, false)
  assert.equal(value.requests.length, 2)
  assert(value.requests.every(r => r.url === 'https://chatgpt.com/backend-api/codex/responses'
    && r.accountMatches && r.bearerMatches && r.model === 'gpt-6.1-sol' && r.reasoning === 'high'))
  assert.equal(value.nativeTurnAccepted, false, 'old adopted generation must refuse before another request')
})

test('Pi checks central auth for the next model call within one turn', { skip: !enabled }, async () => {
  const result = await probe('pi', 'renewal')
  assert.equal(result.promptSubmissions, 1)
  assert.equal(result.toolCalls, 1)
  assert.equal(result.loopRequests, 2)
  assert.equal(result.loopRefreshCalls, 1)
  assert.equal(result.loopRequestChecks, 2)
  assert.equal(result.sameSession, true)
  assert.equal(result.restartCalls, 0)
  assert(result.requests.slice(0, 2).every(r => r.bearerMatches && r.accountMatches && r.model === 'gpt-6.1-sol' && r.reasoning === 'high'))
  assert.equal(result.observerLoaded, true)
})

test('Pi metadata remains subscription auth without a copied grant', { skip: !enabled }, async () => {
  const result = await probe('pi', 'renewal')
  assert.equal(result.subscription, true)
  assert.equal(result.storedCredentials, 0)
  assert.equal(result.nativeRefreshCalls, 0)
  assert.equal(result.metadataResolveCalls, 0)
  assert.equal(result.offSupported, false)
  assert.equal(result.registeredBeforeSelection, true)
})

test('Pi blocks a changed generation and failed renewal before transport', { skip: !enabled }, async () => {
  const result = await probe('pi', 'renewal')
  assert.equal(result.directRequestChecked, true)
  assert.equal(result.refusedAfterGrantChange, true)
  assert.equal(result.refusedAfterRefreshFailure, true)
  assert.equal(result.nativeRefreshCalls, 0)
  assert.equal(result.restartCalls, 0)
})

test('native dsh consumes central request auth without an explicit protocol override', { skip: !enabled }, async () => {
  const value = await probe('dsh')
  assert.equal(value.nativeProvider, 'openai-codex')
  assert.equal(value.explicitApiSupported, false)
  assert.equal(value.requests.length, 2)
  assert(value.requests.every(r => r.bearerMatches && r.accountMatches && r.reasoning === 'high'))
  assert.equal(value.nativeTurnAccepted, false)
})

test('native dsh record path leaves expired-grant refresh with the central authority', { skip: !enabled }, async () => {
  const value = await probe('dsh', 'record')
  assert.equal(value.catalogAuthResolutions, 0)
  assert.equal(value.refreshCalls, 0, 'the record path must not let native pi-ai refresh the central grant independently')
  assert.equal(value.centralRefreshCalls, 1)
})

test('native Hermes client builder renews matching account headers with callable credentials', { skip: !enabled }, async () => {
  const value = await probe('hermes', 'client')
  assert.equal(value.clientBuilderExecuted, true, value.blockedReason)
  assert.equal(value.stringControlMatches, true)
  assert.equal(value.requests.length, 2)
  assert(value.requests.every(request => request.bearerMatches && request.accountMatches
    && request.url === 'https://chatgpt.com/backend-api/codex/responses'))
})

test('native Hermes helper renews expired access and its JWT provides account headers', { skip: !enabled }, async () => {
  const value = await probe('hermes')
  assert.equal(value.accountHeadersMatch, true)
  assert.equal(value.helperCallsAfterExpiry, 2)
  assert.equal(value.appServerChildren, 0)
})

test('new-turn admission rejects a stale cached grant generation', { skip: !enabled }, async () => {
  const value = await probe('hermes')
  assert.equal(value.cacheObservations.staleBearerReturned, false, 'native key_cmd cache bypasses a changed helper until expiry')
  assert.equal(value.nativeTurnAccepted, false)
})
