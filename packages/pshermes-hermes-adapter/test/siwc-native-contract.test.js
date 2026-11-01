import assert from 'node:assert/strict'
import { test } from 'node:test'

const enabled = process.env.PSHERMES_CODEX_CONTRACT === '1'
const forbiddenFields = ['background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata',
  'moderation', 'multi_agent', 'prompt', 'prompt_cache_retention', 'safety_identifier', 'temperature',
  'top_logprobs', 'top_p', 'truncation', 'user', 'previous_response_id']

test('stock Hermes shape remains characterized, not silently called SIWC-compatible', { skip: !enabled, timeout: 60000 }, async () => {
  const { probeStockSiwcHermes } = await import('../fixtures/siwc-native-contract.mjs')
  const result = await probeStockSiwcHermes()
  assert.equal(result.requests.length, 1)
  assert.equal(result.clientAdapterUsed, false)
  assert.equal(result.requests[0].body.max_output_tokens, 256)
  assert.equal(result.requests[0].body.tools[0].type, 'function')
})

for (const harness of ['pi', 'dsh', 'hermes']) {
  for (const outcome of ['failed', 'incomplete', 'truncated']) {
    test(`${harness} SIWC ${outcome} stream cannot complete the native turn`, { skip: !enabled, timeout: 60000 }, async () => {
      const { probeSiwcLoop } = await import('../fixtures/siwc-native-contract.mjs')
      const result = await probeSiwcLoop(harness, outcome)
      assert.equal(result.nativeRefreshCalls, 0)
      assert.equal(result.completed, false, 'only response.completed may finish a turn successfully')
      assert.equal(result.toolCalls, 0)
      assert(result.requests.length >= 2, 'exercise the seeded conversation and the failed continuation')
    })
  }
  test(`${harness} native SIWC loop executes a local tool and replays its result with full context`, { skip: !enabled, timeout: 60000 }, async () => {
    const { probeSiwcLoop } = await import('../fixtures/siwc-native-contract.mjs')
    const result = await probeSiwcLoop(harness)
    assert.equal(result.nativeRefreshCalls, 0)
    assert.equal(result.toolCalls, 1)
    assert.equal(result.completed, true)
    assert.equal(result.finalResponse, 'offline complete')
    assert.equal(result.requests.length, 3)
    for (const [index, { url, bearerMatches, body }] of result.requests.entries()) {
      assert.equal(url, 'https://api.openai.com/v1/responses')
      assert.equal(bearerMatches, true)
      assert.equal(body.model, 'gpt-6.1-sol')
      assert.equal(body.reasoning?.effort, 'high')
      assert.equal(body.store, false)
      assert.equal(body.stream, true)
      assert.deepEqual(forbiddenFields.filter(field => Object.hasOwn(body, field)), [])
      assert.equal(body.input.some(item => item.role === 'system'), false)
      assert.equal(body.tools?.some(tool => tool.type !== 'namespace') ?? false, false)
      assert(body.input.some(item => item.type === 'additional_tools' && item.role === 'developer'
        && item.tools.some(tool => tool.name === 'fixture_tick')))
      if (index === 0) continue
      let cursor = 0
      for (const [role, text] of [['user', 'first synthetic input'], ['assistant', 'first synthetic reply'], ['user', 'second synthetic input']]) {
        const found = body.input.findIndex((item, i) => i >= cursor && item.role === role && JSON.stringify(item.content).includes(text))
        assert.notEqual(found, -1, 'native continuation must retain ordered prior context')
        cursor = found + 1
      }
    }
    const continuation = result.requests[2].body.input
    const callIndex = continuation.findIndex(item => item.type === 'function_call' && item.name === 'fixture_tick' && item.call_id === 'call_fixture')
    const outputIndex = continuation.findIndex(item => item.type === 'function_call_output' && item.call_id === 'call_fixture' && item.output.includes('fixture tool ran'))
    assert(callIndex >= 0, 'native assistant tool call must be retained')
    assert(outputIndex > callIndex, 'native tool result must follow its call')
  })

  test(`${harness} selected native integration satisfies official SIWC body and local-tool contract`, { skip: !enabled, timeout: 60000 }, async () => {
    const { probeSiwcContract } = await import('../fixtures/siwc-native-contract.mjs')
    const result = await probeSiwcContract(harness)
    assert.equal(result.nativeRefreshCalls, 0)
    assert.equal(result.requests.length, 1)
    if (harness === 'hermes') {
      assert.equal(result.clientAdapterUsed, true)
      assert.equal(result.originalKwargsUnchanged, true)
    }
    const { url, bearerMatches, body } = result.requests[0]
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.equal(bearerMatches, true)
    assert.equal(body.model, 'gpt-6.1-sol')
    assert.equal(body.reasoning?.effort, 'high')
    assert.equal(body.store, false)
    assert.equal(body.stream, true)
    assert(Array.isArray(body.input))
    const violations = forbiddenFields.filter(field => Object.hasOwn(body, field))
    if (body.input.some(item => item.role === 'system')) violations.push('input.system')
    if (body.tools?.some(tool => tool.type !== 'namespace')) violations.push('tools.not-namespaced')
    const declarations = [...(body.tools ?? []).flatMap(tool => tool.tools ?? []),
      ...body.input.filter(item => item.type === 'additional_tools').flatMap(item => item.tools ?? [])]
    if (!declarations.some(tool => tool.name === 'fixture_tick')) violations.push('fixture_tick.missing')
    assert.deepEqual(violations, [], 'official SIWC request requirements')
    let cursor = 0
    for (const expected of [{ role: 'user', text: 'first synthetic input' },
      { role: 'assistant', text: 'first synthetic reply' }, { role: 'user', text: 'second synthetic input' }]) {
      const found = body.input.findIndex((item, index) => index >= cursor && item.role === expected.role
        && JSON.stringify(item.content).includes(expected.text))
      assert.notEqual(found, -1, 'native request must retain prior user and assistant context')
      cursor = found + 1
    }
  })
}
