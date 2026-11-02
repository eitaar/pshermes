import assert from 'node:assert/strict'
import { test } from 'node:test'

const enabled = process.env.PSHERMES_CODEX_CONTRACT === '1'
const forbiddenFields = ['background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata',
  'moderation', 'multi_agent', 'prompt', 'prompt_cache_retention', 'safety_identifier', 'temperature',
  'top_logprobs', 'top_p', 'truncation', 'user', 'previous_response_id']

function assertWire(record, fullContext = true) {
  const { url, bearerMatches, body } = record
  assert.equal(url, 'https://api.openai.com/v1/responses')
  assert.equal(bearerMatches, true)
  assert.equal(body.model, 'gpt-6.1-sol')
  assert.equal(body.reasoning?.effort, 'high')
  assert.equal(body.store, false)
  assert.equal(body.stream, true)
  assert(Array.isArray(body.input), 'full input must be an array')
  assert.deepEqual(forbiddenFields.filter(field => Object.hasOwn(body, field)), [])
  assert.equal(body.input.some(item => item.role === 'system'), false)
  assert.equal(body.tools?.some(tool => tool.type !== 'namespace') ?? false, false)
  const declarations = [...(body.tools ?? []).flatMap(tool => tool.tools ?? []),
    ...body.input.filter(item => item.type === 'additional_tools' && item.role === 'developer').flatMap(item => item.tools ?? [])]
  assert(declarations.some(tool => tool.name === 'fixture_tick'), 'fixture tool must remain in supported declarations')
  const expected = fullContext
    ? [['user', 'first synthetic input'], ['assistant', 'first synthetic reply'], ['user', 'second synthetic input']]
    : [['user', 'first synthetic input']]
  let cursor = 0
  for (const [role, text] of expected) {
    const found = body.input.findIndex((item, index) => index >= cursor && item.role === role && JSON.stringify(item.content).includes(text))
    assert.notEqual(found, -1, 'all outgoing requests must retain ordered native context')
    cursor = found + 1
  }
}

function assertNegativeResult(result) {
  assert.equal(result.nativeRefreshCalls, 0)
  assert.equal(result.completed, false, 'only response.completed may finish a turn successfully')
  assert.equal(result.toolCalls, 0)
  assert(result.requests.length >= 2, 'exercise the seeded conversation and the failed continuation')
  result.requests.forEach((record, index) => assertWire(record, index > 0))
}

function assertNativeHermesRequests(result, method) {
  assert.equal(result.nativeRequests?.length, result.requests.length, 'record each native call before Provider shaping')
  for (const [index, native] of result.nativeRequests.entries()) {
    assert.equal(native.method, method)
    assert.deepEqual(native.after, native.before, 'Provider must not mutate native kwargs')
    const { extra_body: extra = {}, ...body } = native.before
    const resolved = { ...body, ...extra }
    const { input, tools, max_output_tokens: _maxTokens, temperature: _temperature,
      prompt_cache_retention: _cacheRetention, ...controls } = resolved
    const wire = result.requests[index].body
    assert(Array.isArray(input))
    assert(Array.isArray(tools))
    assert(tools.some(tool => tool.name === 'fixture_tick'))
    assert.deepEqual(wire, {
      ...controls, stream: true, input: [{ type: 'additional_tools', role: 'developer', tools }, ...input],
    }, 'wire may only omit documented controls and relocate native tools; all other context is exact')
  }
}

test('negative SIWC oracle rejects foreign route, auth, model, effort and missing history', { skip: !enabled, timeout: 60000 }, async () => {
  const { probeSiwcLoop } = await import('../fixtures/siwc-native-contract.mjs')
  const original = await probeSiwcLoop('pi', 'truncated')
  assertNegativeResult(original)
  for (const [name, corrupt] of [
    ['foreign URL', record => { record.url = 'https://foreign.invalid/responses' }],
    ['wrong bearer', record => { record.bearerMatches = false }],
    ['wrong model', record => { record.body.model = 'wrong-model' }],
    ['wrong effort', record => { record.body.reasoning.effort = 'low' }],
    ['missing history', record => { delete record.body.input }],
  ]) {
    const result = structuredClone(original)
    corrupt(result.requests.at(-1))
    assert.throws(() => assertNegativeResult(result), { name: 'AssertionError' }, name)
  }
})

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
      assertNegativeResult(result)
      if (harness === 'hermes') assertNativeHermesRequests(result, 'create')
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
    if (harness === 'hermes') assertNativeHermesRequests(result, 'create')
    result.requests.forEach((record, index) => assertWire(record, index > 0))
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
      assertNativeHermesRequests(result, 'stream')
    }
    assertWire(result.requests[0])
  })
}
