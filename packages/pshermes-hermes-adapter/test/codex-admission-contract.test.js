import assert from 'node:assert/strict'
import { test } from 'node:test'

const enabled = process.env.PSHERMES_CODEX_CONTRACT === '1'

for (const harness of ['pi', 'dsh', 'hermes']) {
  test(`${harness} consumes access snapshots at simulated session/input admission without native source changes`, { skip: !enabled }, async () => {
    const { probeCodexContract } = await import('../fixtures/codex-native-contract.mjs')
    const result = await probeCodexContract({ harness, mode: 'admission' })
    assert.equal(result.sessionChecks, 2, 'fixture explicitly simulates session start and resume admission')
    assert.equal(result.inputChecks, 2, 'each user input checks before native dispatch')
    assert.equal(result.promptSubmissions, 2)
    assert.equal(result.refreshCalls, 1)
    assert.equal(result.sameSession, true)
    assert.equal(result.refusedAfterRefreshFailure, true)
    assert.equal(result.refusedAfterGrantChange, true)
    assert.equal(result.nativeRefreshCalls, 0)
    assert.equal(result.internalRefreshChecks, 0, 'native tool loops only consume the admitted snapshot')
    assert(result.requests.length >= 2)
    assert(result.requests.every(request => request.bearerMatches && request.accountMatches))
    assert.equal(result.restartCalls, 0)
  })
}
