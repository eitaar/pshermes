import assert from 'node:assert/strict'
import { test } from 'node:test'

const enabled = process.env.PSHERMES_CODEX_CONTRACT === '1'
const probe = async harness => (await import('../fixtures/codex-native-contract.mjs')).probeCodexContract({ harness })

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

test('native dsh consumes central request auth without an explicit protocol override', { skip: !enabled }, async () => {
  const value = await probe('dsh')
  assert.equal(value.nativeProvider, 'openai-codex')
  assert.equal(value.explicitApiSupported, false)
  assert.equal(value.requests.length, 2)
  assert(value.requests.every(r => r.bearerMatches && r.accountMatches && r.reasoning === 'high'))
  assert.equal(value.nativeTurnAccepted, false)
})

test('native Hermes callable key reaches Codex account headers without app-server', { skip: !enabled }, async () => {
  const value = await probe('hermes')
  assert.equal(value.accountHeadersMatch, true)
  assert.equal(value.helperCallsAfterExpiry, 2)
  assert.equal(value.appServerChildren, 0)
  assert.equal(value.fullClientTransportProven, true, 'leaf key/header checks do not prove the complete Hermes client builder')
})

test('new-turn admission rejects a stale cached grant generation', { skip: !enabled }, async () => {
  const value = await probe('hermes')
  assert.equal(value.cacheObservations.staleBearerReturned, false, 'native key_cmd cache bypasses a changed helper until expiry')
  assert.equal(value.nativeTurnAccepted, false)
})
