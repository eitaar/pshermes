import assert from 'node:assert/strict'
import { test } from 'node:test'

const enabled = process.env.PSHERMES_CODEX_CONTRACT === '1'
const probe = async (harness, mode) => (await import('../fixtures/codex-native-contract.mjs')).probeCodexContract({ harness, mode })

test('rejected dsh reference catalog invokes the request credential resolver', { skip: !enabled }, async () => {
  const result = await probe('dsh')
  assert.equal(result.refreshCalls, 0)
  assert.equal(result.dispatchCalls, 0)
  assert.equal(result.catalogAuthResolutions, 1)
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

test('rejected dsh record grants invoke native rather than central refresh', { skip: !enabled }, async () => {
  const result = await probe('dsh', 'record')
  assert.equal(result.catalogAuthResolutions, 0)
  assert.equal(result.refreshCalls, 1)
  assert.equal(result.centralRefreshCalls, 0)
})

test('dsh waterfall renews before each native tool-loop model request', { skip: !enabled }, async () => {
  const result = await probe('dsh', 'renewal')
  assert.equal(result.loopRequests, 2)
  assert.equal(result.loopRequestChecks, 2)
  assert.equal(result.loopRefreshCalls, 1)
  assert.equal(result.toolCalls, 1)
  assert.equal(result.promptSubmissions, 1)
  assert.equal(result.sameSession, true)
  assert.equal(result.restartCalls, 0)
  assert(result.requests.slice(0, 2).every(r => r.bearerMatches && r.accountMatches && r.reasoning === 'high'))
})

test('dsh catalog reads a snapshot without central resolution', { skip: !enabled }, async () => {
  const result = await probe('dsh', 'renewal')
  assert.equal(result.metadataResolveCalls, 0)
  assert.equal(result.metadataRefreshCalls, 0)
  assert(result.metadataSnapshotReads > 0)
  assert.equal(result.absentCatalogModels, 0)
  assert(result.expiredCatalogModels > 0)
  assert.equal(result.nativeRefreshCalls, 0)
})

test('two dsh requests share one central refresh', { skip: !enabled }, async () => {
  const result = await probe('dsh', 'renewal')
  assert.equal(result.concurrentRequestChecks, 2)
  assert.equal(result.concurrentRefreshCalls, 1)
  assert.equal(result.concurrentTransports, 2)
})

test('dsh refusal stops before native dispatch without mutating frozen request', { skip: !enabled }, async () => {
  const result = await probe('dsh', 'renewal')
  assert.equal(result.refusedAfterGrantChange, true)
  assert.equal(result.refusedAfterRefreshFailure, true)
  assert.equal(result.frozenRequestUnchanged, true)
  assert.equal(result.directRequestChecked, true)
  assert.equal(result.unrelatedProviderUnaffected, true)
})

test('rejected Hermes callable-only client omits account headers despite bearer renewal', { skip: !enabled }, async () => {
  const value = await probe('hermes', 'client')
  assert.equal(value.clientBuilderExecuted, true, value.blockedReason)
  assert.equal(value.stringControlMatches, true)
  assert.equal(value.requests.length, 2)
  assert(value.requests.every(request => request.bearerMatches && !request.accountMatches
    && request.url === 'https://chatgpt.com/backend-api/codex/responses'))
})

test('native Hermes helper renews expired access and its JWT provides account headers', { skip: !enabled }, async () => {
  const value = await probe('hermes')
  assert.equal(value.accountHeadersMatch, true)
  assert.equal(value.helperCallsAfterExpiry, 2)
  assert.equal(value.appServerChildren, 0)
})

test('rejected Hermes helper cache returns a prior bearer before expiry', { skip: !enabled }, async () => {
  const result = await probe('hermes')
  assert.equal(result.cacheObservations.staleBearerReturned, true)
})

test('Hermes native request hook renews bearer and account headers together', { skip: !enabled }, async () => {
  const result = await probe('hermes', 'renewal')
  assert.equal(result.pluginLoaded, true)
  assert.equal(result.runtimeMode, 'codex_responses')
  assert.equal(result.primaryRequestChecks, 2)
  assert.equal(result.primaryRefreshCalls, 1)
  assert.equal(result.restartCalls, 0)
  assert(result.primaryRequests.every(request => request.bearerMatches && request.accountMatches && request.reasoning === 'high'))
})

test('Hermes cached key cannot bypass central generation refusal', { skip: !enabled }, async () => {
  const result = await probe('hermes', 'renewal')
  assert.equal(result.refusedAfterGrantChange, true)
  assert.equal(result.refusedAfterRefreshFailure, true)
  assert.equal(result.foreignHostRefused, true)
  assert.equal(result.redirectRefused, true)
})

test('Hermes metadata and unrelated providers never invoke central resolution', { skip: !enabled }, async () => {
  const result = await probe('hermes', 'renewal')
  assert.equal(result.metadataResolveCalls, 0)
  assert.equal(result.unrelatedProviderUnaffected, true)
  assert.equal(result.nativeRefreshCalls, 0)
})

test('Hermes auxiliary client retains the native request auth hook', { skip: !enabled }, async () => {
  const result = await probe('hermes', 'renewal')
  assert.equal(result.auxiliaryTransports, 1)
  assert.equal(result.auxiliaryRequestChecks, 1, 'auxiliary native client construction must not bypass central request auth')
  assert.equal(result.auxiliaryProtected, true)
  assert(result.auxiliaryRequests.filter(r => r.lane === 'auxiliary').every(r => r.bearerMatches
    && r.accountMatches && r.model === 'gpt-6.1-sol' && r.reasoning === 'high' && r.routingHeader === 'entry'))
})

test('Hermes asynchronous auxiliary client retains the native request auth hook', { skip: !enabled }, async () => {
  const result = await probe('hermes', 'renewal')
  assert.equal(result.asyncTransports, 1)
  assert.equal(result.asyncRequestChecks, 1, 'async auxiliary client construction must not bypass central request auth')
  assert.equal(result.asyncProtected, true)
  assert(result.auxiliaryRequests.filter(r => r.lane === 'async').every(r => r.bearerMatches
    && r.accountMatches && r.model === 'gpt-6.1-sol' && r.reasoning === 'high' && r.routingHeader === 'entry'))
})

test('Hermes cached auxiliary clients refuse failed renewal and changed grants', { skip: !enabled }, async () => {
  const result = await probe('hermes', 'renewal')
  assert.equal(result.auxiliaryRefreshRefused, true)
  assert.equal(result.asyncRefreshRefused, true)
  assert.equal(result.auxiliaryGenerationRefused, true)
  assert.equal(result.asyncGenerationRefused, true)
})

test('Hermes required primary initialization failures refuse before stale bearer dispatch', { skip: !enabled }, async () => {
  const result = await probe('hermes', 'initialization')
  assert.deepEqual(result.failures.map(f => f.stage), ['extras', 'client'])
  assert(result.failures.every(f => f.refused && f.transports === 0))
  assert.equal(result.unrelatedFallbackPreserved, true)
  assert.equal(result.nativeRefreshCalls, 0)
  assert.equal(result.restartCalls, 0)
})

test('Hermes renews within one native agent turn after a tool executes', { skip: !enabled }, async () => {
  const result = await probe('hermes', 'loop')
  assert.equal(result.promptSubmissions, 1)
  assert.equal(result.toolCalls, 1)
  assert.equal(result.loopRequests, 2)
  assert.equal(result.loopRequestChecks, 2)
  assert.equal(result.loopRefreshCalls, 1)
  assert.equal(result.sameSession, true)
  assert.equal(result.completed, true)
  assert.equal(result.finalResponse, 'offline complete')
  assert.equal(result.nativeRefreshCalls, 0)
  assert.equal(result.restartCalls, 0)
  assert.equal(result.toolResultReplayed, true)
  assert(result.requests.every(r => r.bearerMatches && r.accountMatches && r.model === 'gpt-6.1-sol' && r.reasoning === 'high'))
})

test('Hermes auxiliary hook construction failure never returns an unprotected client', { skip: !enabled }, async () => {
  const result = await probe('hermes', 'renewal')
  assert.equal(result.auxiliaryConstructionRefused, true)
})
