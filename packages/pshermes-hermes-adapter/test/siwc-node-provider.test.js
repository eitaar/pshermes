import test from 'node:test'
import assert from 'node:assert/strict'
import { createManagedSiwcProvider } from '../src/siwc-node-provider.js'

const privateText = 'private credential https://private.invalid/?token=private-token'
const model = { id: 'fixture-model', provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1' }

async function failure({ status = 200, transportCode, providerCode, terminal, settleFails = false, rawBody } = {}) {
  const settlements = []
  const stream = async function* (_model, _context, options) {
    try {
      const response = await options.fetch('https://api.openai.com/v1/responses', { method: 'POST' })
      if (rawBody !== undefined) await response.text()
      if (providerCode) await options.onProviderStreamEvent({ type: 'error', code: providerCode, message: privateText }, model)
      if (terminal) await options.onProviderStreamEvent({ type: 'response.failed', response: { status: 'failed', error: { code: providerCode, message: privateText } } }, model)
    } catch { /* The native provider publishes a redacted error event, not the transport exception. */ }
    yield { type: 'error', reason: 'error', error: { role: 'assistant', content: [], stopReason: 'error', errorMessage: privateText } }
  }
  const authority = { begin: async () => ({ requestId: 'fixture-request', accessToken: privateText }),
    finish: async () => { settlements.push('finish'); if (settleFails) throw new Error(privateText) },
    uncertain: async () => { settlements.push('uncertain'); if (settleFails) throw new Error(privateText) } }
  let dispatches = 0
  const provider = createManagedSiwcProvider({ base: { id: 'openai', stream, streamSimple: stream, auth: { oauth: {} } },
    lazyStream: (_model, open) => ({ async *[Symbol.asyncIterator]() { yield* await open() } }),
    authority, authorize: () => true, fetch: async () => {
      dispatches++
      if (transportCode) throw new TypeError(privateText, { cause: Object.assign(new Error(privateText), { code: transportCode }) })
      return new Response(status === 200 ? rawBody ?? '' : privateText, { status,
        ...(rawBody === undefined ? {} : { headers: { 'content-type': 'text/event-stream' } }) })
    } })
  const events = await Array.fromAsync(provider.streamSimple(model, {}))
  assert.equal(dispatches, 1, 'no provider retry or prompt replay')
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'error')
  assert.equal(JSON.stringify(events).includes('private'), false, 'no arbitrary provider messages, URLs, tokens or codes survive')
  return { details: events[0].error.pshermesRequestFailure, settlements }
}

for (const status of [401, 429, 500]) test(`SIWC HTTP ${status} diagnostics preserve known-refusal versus unknown-outcome settlement`, async () => {
  const { details, settlements } = await failure({ status })
  assert.deepEqual(details, { phase: 'http', httpStatus: status, terminalSeen: status < 500 })
  assert.deepEqual(settlements, [status < 500 ? 'finish' : 'uncertain'])
})

test('SIWC transport diagnostics admit only vetted cause codes, never raw exceptions', async () => {
  for (const [transportCode, expected] of [['ECONNRESET', 'ECONNRESET'], ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT'], [privateText, undefined]]) {
    const { details, settlements } = await failure({ transportCode })
    assert.deepEqual(details, { phase: 'transport', terminalSeen: false, ...(expected ? { transportCode: expected } : {}) })
    assert.deepEqual(settlements, ['uncertain'])
  }
})

test('SIWC quota error SSE is distinguishable but is not fabricated into response.failed settlement', async () => {
  for (const providerCode of ['subscription_sharing_usage_limit_exceeded', 'subscription_sharing_workplace_individual_usage_limit_exceeded', privateText]) {
    const { details, settlements } = await failure({ providerCode })
    assert.deepEqual(details, { phase: 'stream', httpStatus: 200, terminalSeen: false,
      ...(providerCode === privateText ? {} : { providerCode }) })
    assert.deepEqual(settlements, ['uncertain'])
  }
})

test('raw quota diagnostics cannot settle requests by code alone, including preceding output and contradictory frames', async () => {
  const providerCode = 'subscription_sharing_usage_limit_exceeded'
  const quota = `event: error\ndata: ${JSON.stringify({ type: 'error', code: providerCode, message: privateText })}\n\n`
  for (const rawBody of [quota, 'data: {"type":"response.output_text.delta","delta":"partial"}\n\n' + quota,
    quota + 'data: {"type":"response.completed","response":{"status":"completed"}}\n\n']) {
    const result = await failure({ rawBody })
    assert.deepEqual(result.details, { phase: 'stream', httpStatus: 200, terminalSeen: false, providerCode })
    assert.deepEqual(result.settlements, ['uncertain'])
  }
  const incomplete = await failure({ rawBody: quota.slice(0, -1) })
  assert.deepEqual(incomplete.details, { phase: 'stream', httpStatus: 200, terminalSeen: false })
  assert.deepEqual(incomplete.settlements, ['uncertain'])
})

test('SIWC explicit failed-response quota event is terminal while missing terminal and failed settlement remain blocked', async () => {
  const providerCode = 'subscription_sharing_usage_limit_exceeded'
  const failed = await failure({ terminal: true, providerCode })
  assert.deepEqual(failed.details, { phase: 'stream', httpStatus: 200, terminalSeen: true, providerCode })
  assert.deepEqual(failed.settlements, ['finish'])
  assert.deepEqual((await failure()).details, { phase: 'stream', httpStatus: 200, terminalSeen: false })
  assert.deepEqual((await failure({ terminal: true, settleFails: true })).details,
    { phase: 'settlement', httpStatus: 200, terminalSeen: true })
})
