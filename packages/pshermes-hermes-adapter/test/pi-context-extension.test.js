import assert from 'node:assert/strict'
import { test } from 'node:test'
import contextExtension from '../src/pi-context-extension.js'

// The extension only reports; these tests drive its handlers directly, exactly as Pi would.
function harness() {
  const handlers = new Map()
  const sent = []
  const pi = { on: (name, handler) => { handlers.set(name, handler); return () => {} } }
  const original = process.send
  process.send = message => sent.push(message)
  contextExtension(pi)
  return { handlers, sent, restore: () => { process.send = original } }
}

test('the rendered system prompt is reported with the active tool names', () => {
  const h = harness()
  try {
    h.handlers.get('before_agent_start')({ systemPrompt: 'You are Pi.' }, { getActiveToolNames: () => ['read', 'edit'] })
    assert.equal(h.sent.length, 1)
    assert.equal(h.sent[0].type, 'pshermes/pi-context')
    assert.equal(h.sent[0].systemPrompt, 'You are Pi.')
    assert.deepEqual(h.sent[0].toolNames, ['read', 'edit'])
    assert.equal(h.sent[0].truncated, false)
  } finally { h.restore() }
})

test('a subsequent run reports the prompt it renders, not the first one', () => {
  const h = harness()
  try {
    h.handlers.get('before_agent_start')({ systemPrompt: 'first' }, { getActiveToolNames: () => [] })
    h.handlers.get('agent_settled')()
    h.handlers.get('before_agent_start')({ systemPrompt: 'second' }, { getActiveToolNames: () => ['read'] })
    assert.deepEqual(h.sent.map(message => message.systemPrompt), ['first', 'second'])
  } finally { h.restore() }
})

test('one run reports once, even when the step repeats', () => {
  const h = harness()
  try {
    h.handlers.get('before_agent_start')({ systemPrompt: 'a' }, { getActiveToolNames: () => [] })
    h.handlers.get('before_agent_start')({ systemPrompt: 'b' }, { getActiveToolNames: () => [] })
    assert.equal(h.sent.length, 1, 'the first report of a run is the one kept')
  } finally { h.restore() }
})

test('a missing tool loadout is omitted rather than invented', () => {
  const h = harness()
  try {
    h.handlers.get('before_agent_start')({ systemPrompt: 'x' }, { getActiveToolNames: () => { throw new Error('unavailable') } })
    assert.equal(h.sent[0].systemPrompt, 'x')
    assert.equal('toolNames' in h.sent[0], false)
  } finally { h.restore() }
})

test('an oversized prompt is truncated without splitting a character', () => {
  const h = harness()
  try {
    // 400k-byte cap; 'あ' is three bytes, so the retained text must stay valid UTF-8.
    h.handlers.get('before_agent_start')({ systemPrompt: 'あ'.repeat(200_000) }, { getActiveToolNames: () => [] })
    const reported = h.sent[0]
    assert.equal(reported.truncated, true)
    assert.ok(Buffer.byteLength(reported.systemPrompt, 'utf8') <= 400_000)
    assert.doesNotMatch(reported.systemPrompt, /\uFFFD/)
  } finally { h.restore() }
})

test('a missing child channel does not throw', () => {
  const handlers = new Map()
  const pi = { on: (name, handler) => { handlers.set(name, handler) } }
  const original = process.send
  process.send = undefined
  try {
    contextExtension(pi)
    assert.equal(handlers.get('before_agent_start')({ systemPrompt: 'x' }, {}), undefined)
  } finally { process.send = original }
})
