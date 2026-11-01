import assert from 'node:assert/strict'
import { test } from 'node:test'

const enabled = process.env.PSHERMES_CODEX_CONTRACT === '1'

for (const harness of ['Hermes', 'Pi']) {
  test(`${harness} Adapter uses renewed access across native transport and reconnect`, { skip: !enabled, timeout: 120000 }, async () => {
    const { probeCodexAdapter } = await import('../fixtures/codex-adapter-contract.mjs')
    const result = await probeCodexAdapter(harness.toLowerCase())
    assert.equal(result.promptSubmissions, 3)
    assert.equal(result.renewals, 1)
    assert.equal(result.nativeResumes, 1)
    assert.equal(result.sameStoredSession, true)
    assert.equal(result.historyPreserved, true)
    assert.equal(result.identityPreserved, true)
    assert.equal(result.refusedRefresh, true)
    assert.equal(result.refusedGeneration, true)
    assert.equal(result.nativeRefreshes, 0)
    assert.equal(result.forbidden, 0)
    assert.equal(result.requests.length, 3)
    assert(result.requests.every(request => request.bearerMatches && request.accountMatches))
  })
}
