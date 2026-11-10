import test from 'node:test'
import assert from 'node:assert/strict'
import { observeSiwcQuotaErrors } from '../src/siwc-response-observer.js'

const code = 'subscription_sharing_usage_limit_exceeded'
const frame = `event: error\ndata: ${JSON.stringify({ type: 'error', code, message: 'private-token https://private.invalid' })}\n\n`

async function observe(text, chunks = [text], contentType = 'text/event-stream') {
  const encoder = new TextEncoder()
  const seen = []
  const body = new ReadableStream({ start(controller) {
    for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
    controller.close()
  } })
  const response = observeSiwcQuotaErrors(new Response(body, contentType === null ? {} : { headers: { 'content-type': contentType } }), value => seen.push(value))
  assert.equal(await response.text(), text, 'observer must preserve native bytes and ordering')
  assert.equal(JSON.stringify(seen).includes('private'), false)
  return seen
}

test('raw SIWC observer sees complete quota errors before SDK handling, across all SSE line endings and byte chunks', async () => {
  for (const newline of ['\n', '\r', '\r\n']) {
    const text = frame.replaceAll('\n', newline)
    assert.deepEqual(await observe(text, [...text]), [code])
  }
  const multiline = `data: {"type":"error",\ndata: "code":"${code}"}\n\n`
  assert.deepEqual(await observe(multiline), [code])
})

test('raw SIWC observer retains quota diagnostics with absent, empty or mixed-case SSE media types', async () => {
  for (const contentType of [null, '', 'Text/Event-Stream; charset=utf-8']) {
    assert.deepEqual(await observe(frame, [frame], contentType), [code])
  }
})

test('raw SIWC observer preserves exact UTF-8 bytes across single-byte chunks', async () => {
  const text = frame.replace('private-token', '日本語🙂')
  const bytes = new TextEncoder().encode(text)
  const seen = []
  const body = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close() } })
  const response = observeSiwcQuotaErrors(new Response(body, { headers: { 'content-type': 'text/event-stream' } }), value => seen.push(value))
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes)
  assert.deepEqual(seen, [code])
})

test('raw SIWC observer ignores incomplete, malformed, unknown, message-only and non-SSE diagnostics', async () => {
  for (const text of [frame.slice(0, -1), 'data: not-json\n\n', `data: {"type":"error","message":"${code}"}\n\n`,
    'data: {"type":"error","code":"private-code"}\n\n', `data: {"type":"response.output_text.delta","code":"${code}"}\n\n`]) {
    assert.deepEqual(await observe(text), [])
  }
  assert.deepEqual(await observe(frame, [frame], 'application/json'), [])
})

test('raw SIWC observer bounds diagnostic frames without changing or truncating native data', async () => {
  const huge = `data: ${JSON.stringify({ type: 'error', code, message: 'x'.repeat(70000) })}\n\n`
  assert.deepEqual(await observe(huge + frame), [code])
})

test('raw SIWC observer preserves stream cancellation and does not require a second reader', { timeout: 1000 }, async () => {
  let cancelled
  const cancellation = new Promise(resolve => { cancelled = resolve })
  const source = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(': heartbeat\n\n')) },
    cancel() { cancelled() } })
  const reader = observeSiwcQuotaErrors(new Response(source, { headers: { 'content-type': 'text/event-stream' } }), () => assert.fail()).body.getReader()
  await reader.read()
  await reader.cancel()
  await cancellation
})
