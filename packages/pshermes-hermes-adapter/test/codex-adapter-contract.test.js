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
    assert.equal(result.identityPreserved, true)
    assert.equal(result.refusedRefresh, true)
    assert.equal(result.refusedGeneration, true)
    assert.equal(result.nativeRefreshes, 0)
    assert.equal(result.forbidden, 0)
    assert.equal(result.requests.length, 3)
    assert(result.requests.every(request => request.bearerMatches && request.accountMatches))
    const assertTransport = requests => {
      const expected = []
      const inputs = ['First adapter input.', 'Second adapter input.', 'Third adapter input after reconnect.']
      const reply = harness === 'Hermes' ? 'offline gateway complete ' : 'offline RPC complete '
      for (const [index, request] of requests.entries()) {
        assert.equal(request.model, 'gpt-6.1-sol', 'outgoing model')
        assert.equal(request.reasoning, 'high', 'outgoing reasoning effort')
        expected.push({ role: 'user', text: inputs[index] })
        let cursor = 0
        for (const prior of expected) {
          const found = request.messages.findIndex((message, position) => position >= cursor
            && message.role === prior.role && message.text.includes(prior.text))
          assert.notEqual(found, -1, `request ${index + 1} must retain ${prior.role}: ${prior.text}`)
          cursor = found + 1
        }
        expected.push({ role: 'assistant', text: reply + (index + 1) })
      }
    }
    assertTransport(result.requests)
    for (const corrupt of [
      requests => { requests[1].model = 'wrong-model' },
      requests => { requests[1].reasoning = 'low' },
      requests => { requests[1].messages = requests[1].messages.filter(message => !message.text.includes('First adapter input.')) },
      requests => { requests[1].messages = requests[1].messages.filter(message => message.role !== 'assistant') },
      requests => { requests[2].messages = requests[2].messages.filter(message => !(message.role === 'assistant' && message.text.includes('complete 2'))) },
    ]) {
      const corrupted = structuredClone(result.requests)
      corrupt(corrupted)
      assert.throws(() => assertTransport(corrupted), assert.AssertionError, 'acceptance must reject transport/context corruption')
    }
  })
}
