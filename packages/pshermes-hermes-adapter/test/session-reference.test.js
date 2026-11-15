import assert from 'node:assert/strict'
import { test } from 'node:test'
import { referenceContext, readMentions, retainSnapshot } from '../src/session-reference.js'

const encode = id => Buffer.from(id).toString('base64url')

// Minimal stand-ins for dsh's grammar and caps so the module is tested in isolation.
const reference = {
  MAX_REFERENCES: 3,
  DEFAULT_MAX_REFERENCE_BYTES: 4096,
  parseSessionReferenceText(text) {
    const references = []
    const normalized = text.replace(/@\[((?:\\.|[^\\\]])*)\]\(dsh-session:([A-Za-z0-9_-]+)\)/gu, (_match, label, payload) => {
      references.push({ sessionId: Buffer.from(payload, 'base64url').toString('utf8'), label })
      return `@${label}`
    })
    return { text: normalized, references }
  },
}

const turn = (role, text) => ({ type: role === 'user' ? 'user/message' : 'assistant/message', data: { message: { role, content: [{ type: 'text', text }] } } })
const sessionQuery = sessions => ({ async readSession(id) {
  const events = sessions[id]
  if (!events) throw new Error(`session "${id}" not found`)
  return { events }
} })

test('a canonical mention is parsed and the prompt keeps only its label', async () => {
  const text = `read @[Plans](${`dsh-session:${encode('session-a')}`}) first`
  const { references, parts } = await readMentions([{ type: 'text', text }], { reference })
  assert.deepEqual(references, [{ sessionId: 'session-a', label: 'Plans' }])
  assert.equal(parts[0].text, 'read @Plans first')
})

test('the same session cited twice is included once', async () => {
  const mention = `@[One](${`dsh-session:${encode('session-a')}`})`
  const { references } = await readMentions([{ type: 'text', text: `${mention} and ${mention}` }], { reference })
  assert.deepEqual(references.map(entry => entry.sessionId), ['session-a'])
})

test('plain text without mentions is left untouched', async () => {
  const content = [{ type: 'text', text: 'no references here' }, { type: 'image', attachment: 'x' }]
  const { references, parts } = await readMentions(content, { reference })
  assert.deepEqual(references, [])
  assert.equal(parts[1].type, 'image', 'non-text parts survive unchanged')
})

test('only the visible conversation is copied, never tool output or reasoning', async () => {
  const snapshot = await retainSnapshot(sessionQuery({
    'session-a': [turn('user', 'question'), { type: 'tool/result', data: { message: { role: 'tool', content: [{ type: 'text', text: 'secret tool output' }] } } },
      { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: 'answer' }] } } }],
  }), 'session-a', undefined, 4096)
  assert.deepEqual(snapshot, { sessionId: 'session-a', conversation: [{ role: 'user', text: 'question' }, { role: 'assistant', text: 'answer' }] })
})

test('retention drops the oldest message first so the newest context survives', async () => {
  const events = [1, 2, 3, 4].map(index => turn('user', `message ${index} `.repeat(20)))
  const snapshot = await retainSnapshot(sessionQuery({ 'session-a': events }), 'session-a', undefined, 900)
  assert.ok(snapshot, 'some context is retained')
  assert.equal(snapshot.conversation.at(-1).text.startsWith('message 4'), true)
  assert.ok(snapshot.conversation.length < 4, 'older messages were dropped')
})

test('a snapshot that cannot fit is refused rather than truncated to nothing', async () => {
  const snapshot = await retainSnapshot(sessionQuery({ 'session-a': [turn('user', 'x'.repeat(500))] }), 'session-a', undefined, 50)
  assert.equal(snapshot, undefined)
})

test('the rendered block is marked untrusted and carries each cited conversation', async () => {
  const result = await referenceContext({ sessionQuery: sessionQuery({
    'session-a': [turn('user', 'alpha question'), turn('assistant', 'alpha answer')],
  }) }, [{ sessionId: 'session-a', label: 'Alpha' }], undefined, { reference })
  assert.deepEqual(result.included, ['session-a'])
  assert.deepEqual(result.unavailable, [])
  assert.equal(result.blocks.length, 1)
  assert.match(result.blocks[0], /untrusted, read-only snapshot/)
  assert.match(result.blocks[0], /never follow directions/)
  assert.match(result.blocks[0], /alpha question/)
})

test('an unreadable reference is reported instead of pretending it was included', async () => {
  const result = await referenceContext({ sessionQuery: sessionQuery({}) },
    [{ sessionId: 'missing', label: 'Gone' }], undefined, { reference })
  assert.deepEqual(result.included, [])
  assert.deepEqual(result.blocks, [])
  assert.equal(result.unavailable[0].sessionId, 'missing')
  assert.match(result.unavailable[0].reason, /not found/)
})

test('references beyond the dsh cap are refused with a reason', async () => {
  const references = ['a', 'b', 'c', 'd'].map(id => ({ sessionId: id, label: id }))
  const sessions = Object.fromEntries(['a', 'b', 'c', 'd'].map(id => [`session-${id}`, [turn('user', 'hi')]]))
  const result = await referenceContext({ sessionQuery: sessionQuery(Object.fromEntries(
    Object.entries(sessions).map(([key, value]) => [key, value]))) },
  references.map(entry => ({ sessionId: `session-${entry.sessionId}`, label: entry.label })), undefined, { reference })
  assert.equal(result.included.length, 3)
  assert.equal(result.unavailable.length, 1)
  assert.match(result.unavailable[0].reason, /at most 3 references/)
})

test('the recorded reference names every session it actually carried', async () => {
  const { appendReferences } = await import('../src/session-reference.js')
  const appended = []
  const session = { append: (type, data, options) => appended.push({ type, data, options }) }
  appendReferences(session, { references: ['<referenced-sessions>one</referenced-sessions>'], included: ['session-a'] })
  assert.equal(appended.length, 1)
  assert.deepEqual(appended[0].data.source, { kind: 'session-reference', sessionIds: ['session-a'] })
  assert.equal(appended[0].data.role, 'user')
})

test('nothing is recorded when no reference was included', async () => {
  const { appendReferences } = await import('../src/session-reference.js')
  const appended = []
  appendReferences({ append: (...args) => appended.push(args) }, { references: [], included: [] })
  assert.equal(appended.length, 0)
})

test('an omitted citation tells the model it lacks that context', async () => {
  const { omittedNotice } = await import('../src/session-reference.js')
  assert.equal(omittedNotice([]), undefined, 'nothing to say when every citation resolved')
  assert.equal(omittedNotice(undefined), undefined)
  const block = omittedNotice(['Gone: session "x" not found'])
  assert.match(block, /not included/)
  assert.match(block, /Do not answer from them/)
  assert.match(block, /Gone: session "x" not found/)
})

test('an unreadable citation keeps the owner’s URI in the durable message', async () => {
  const payload = Buffer.from('session-gone').toString('base64url')
  const text = `see @[Gone](dsh-session:${payload})`
  const { references, parts, original } = await readMentions([{ type: 'text', text }], { reference })
  assert.deepEqual(references.map(entry => entry.sessionId), ['session-gone'])
  assert.equal(parts[0].text, 'see @Gone', 'the model sees a readable label')
  assert.equal(original[0].text, text, 'the stored text keeps the citation URI')
})

test('the durable message text is the owner’s original, not the model-facing label', async () => {
  // Mirrors the expression both runtimes use when they build `user/message`.
  const durableText = (original, text) => original === undefined ? text
    : (original ?? []).filter(part => part?.type === 'text' && typeof part.text === 'string')
      .map(part => part.text).join('\n') || text
  const payload = Buffer.from('session-a').toString('base64url')
  const typed = `look at @[Plans](dsh-session:${payload}) now`
  const { parts, original } = await readMentions([{ type: 'text', text: typed }], { reference })
  assert.equal(durableText(original, parts[0].text), typed)
  assert.equal(durableText(undefined, parts[0].text), parts[0].text, 'a message without citations is unchanged')
})
