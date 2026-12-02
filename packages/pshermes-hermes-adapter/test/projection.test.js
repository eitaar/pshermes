import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProjection } from '../src/projection.js'

const harness = () => {
  const appended = []
  const session = { append: (type, data, options) => {
    const event = { seq: appended.length, type, data, ...options }
    appended.push(event)
    return event
  } }
  const projections = createProjection({ session, turn: 1, nativeSessionId: 'native', startTurn: () => {}, emit: () => {} })
  return { projections, appended }
}
test('only a full Hermes skill read projects its returned instructions, once', () => {
  const { projections, appended } = harness()
  const full = { success: true, name: 'resolved', content: 'instructions as served' }
  for (const [id, args, result] of [['a', { name: 'alias' }, full], ['b', { name: 'alias', file_path: 'ref.md' }, full],
    ['c', { name: 'alias' }, { ...full, success: false }], ['d', { name: 'alias' }, { success: true, status: 'unchanged' }]]) {
    const event = { tool_id: id, name: 'skill_view', args }
    projections.accept('tool.start', event)
    projections.accept('tool.complete', { ...event, result, result_text: 'short preview' })
    projections.accept('tool.complete', { ...event, result })
  }
  const skills = appended.filter(e => e.data.source?.kind === 'skill-invocation')
  assert.deepEqual(skills.map(e => [e.data.source.name, e.data.content[0].text]), [['resolved', full.content]])
  const results = appended.filter(e => e.type === 'tool/result')
  assert.equal(results.length, 4)
  assert.deepEqual(results.filter(e => e.data.meta?.pshermesSkillRead).map(e => e.data.message.toolCallId), ['hermes:1:a'])
})

// dsh folds both types, so a settlement is whichever the attempt actually appended: a
// tool-only attempt has no content blocks and therefore settles as assistant/attempt.
const settledOf = appended => appended.filter(event => event.type === 'assistant/message' || event.type === 'assistant/attempt').at(-1)

test('a settlement reports usage in the buckets dsh token-meter folds', () => {
  const { projections, appended } = harness()
  projections.accept('message.delta', { text: 'answer' })
  projections.complete({ usage: { input: 30075, output: 11, cacheRead: 4, cacheWrite: 2, totalTokens: 30086 } })
  // dsh declares TokenUsage with inputTokens mandatory and derives its own buckets from it;
  // emitting the derived shape instead would leave the panel reading undefined.
  assert.deepEqual(settledOf(appended).data.usage, { inputTokens: 30075, outputTokens: 11,
    cacheReadTokens: 4, cacheWriteTokens: 2 })
})

test('an attempt without usage omits the field instead of reporting zero', () => {
  const { projections, appended } = harness()
  // Hermes reports session totals only, so a settlement there must never claim a per-attempt figure.
  projections.accept('message.delta', { text: 'answer' })
  projections.complete({})
  assert.equal('usage' in settledOf(appended).data, false)
})

test('a partial usage sample keeps only the buckets it actually reports', () => {
  const { projections, appended } = harness()
  projections.accept('message.delta', { text: 'answer' })
  // A provider that omits cache traffic must not have zeros invented for it.
  projections.complete({ usage: { input: 10, output: 2, totalTokens: 12 } })
  assert.deepEqual(settledOf(appended).data.usage, { inputTokens: 10, outputTokens: 2 })
})

test('a retried attempt is announced where dsh closes the usage slot', () => {
  const { projections, appended } = harness()
  // dsh declares LlmRetryStartedEventData as {retryId, turn, step, retry}; it reads turn and
  // step to drop the failed slot so the retry adds instead of replacing.
  projections.retrying()
  const retry = appended.filter(event => event.type === 'llm/retry-started').at(-1)
  assert.equal(retry.data.turn, 1)
  assert.equal(retry.data.step, 0)
  assert.equal(retry.data.retry, 1)
  assert.equal(typeof retry.data.retryId, 'string')
})

test('a retry inside an open step announces that step, not the next one', () => {
  const { projections, appended } = harness()
  projections.accept('message.delta', { text: 'partial' })
  projections.retrying()
  const retry = appended.filter(event => event.type === 'llm/retry-started').at(-1)
  assert.equal(retry.data.step, 1)
})

test('a failed attempt keeps the category the runtime reported', () => {
  const { projections, appended } = harness()
  projections.accept('message.delta', { text: 'partial' })
  const error = Object.assign(new Error('quota exhausted'), { code: 'quota' })
  projections.fail(error)
  const settled = appended.filter(event => event.type === 'assistant/message').at(-1)
  assert.deepEqual(settled.data.failure, { code: 'quota', message: 'quota exhausted' })
})

test('a native model duration is recorded as measured by the runtime', () => {
  const { projections, appended } = harness()
  projections.accept('message.delta', { text: 'answer' })
  projections.complete({ durationMs: 2480 })
  // dsh's assistant/message has no duration field, so this rides beside usage as an extra
  // observation; the value is the runtime's own measurement, never a pshermes receipt time.
  assert.equal(settledOf(appended).data.timing.durationMs, 2480)
  assert.equal(settledOf(appended).data.timing.durationSource, 'native')
})

test('a runtime that measures nothing reports no duration rather than a receipt time', () => {
  const { projections, appended } = harness()
  projections.accept('message.delta', { text: 'answer' })
  projections.complete({})
  assert.equal('timing' in settledOf(appended).data, false)
})

test('a turn mixing attributed and unattributed attempts is marked partial', () => {
  const { projections } = harness()
  projections.accept('message.delta', { text: 'step one' })
  projections.complete({ usage: { input: 10, output: 2 } })
  // A later attempt reports nothing; the turn total is then understated, so it must say so.
  projections.accept('message.delta', { text: 'step two' })
  projections.complete({})
  // The runtime attaches this to turn/end; there is no total to present as complete.
  assert.deepEqual(projections.accounting(), { attributed: 1, unattributed: 1, complete: false })
})

test('a turn whose every attempt reported usage is complete', () => {
  const { projections } = harness()
  projections.accept('message.delta', { text: 'only' })
  projections.complete({ usage: { input: 10, output: 2 } })
  projections.accept('message.delta', { text: 'more' })
  projections.complete({ usage: { input: 4, output: 1 } })
  assert.deepEqual(projections.accounting(), { attributed: 2, unattributed: 0, complete: true })
})

test('a settlement that cannot be appended does not count as attributed', () => {
  const appended = []
  let fail = false
  const session = { append: (type, data, options) => {
    if (fail && type === 'assistant/message') throw new Error('append refused')
    const event = { seq: appended.length, type, data, ...options }
    appended.push(event)
    return event
  } }
  const projections = createProjection({ session, turn: 1, nativeSessionId: 'native', startTurn: () => {}, emit: () => {} })
  projections.accept('message.delta', { text: 'answer' })
  fail = true
  assert.throws(() => projections.complete({ usage: { input: 10, output: 2 } }), /append refused/)
  // dsh folds nothing for a settlement that was never stored, so nothing may be claimed.
  assert.deepEqual(projections.accounting(), { attributed: 0, unattributed: 0, complete: true })
})

test('a tool-only attempt keeps the usage its message reported', () => {
  const { projections, appended } = harness()
  // Pi reports usage on every assistant message, including one that carries only tool calls,
  // whose extracted text is empty. Dropping it would omit every tool-using attempt's tokens.
  projections.observe({ usage: { input: 500, output: 20 }, durationMs: 900 })
  projections.accept('tool.start', { tool_id: 't1', name: 'read', nativeArgs: { path: 'a' } })
  projections.accept('tool.complete', { tool_id: 't1', name: 'read', result_text: 'ok' })
  const settled = settledOf(appended)
  assert.deepEqual(settled.data.usage, { inputTokens: 500, outputTokens: 20 })
  assert.deepEqual(settled.data.timing, { durationMs: 900, durationSource: 'native' })
})

test('a failed attempt keeps the usage it already reported', () => {
  const { projections, appended } = harness()
  projections.observe({ usage: { input: 700, output: 5 } })
  projections.accept('message.delta', { text: 'partial' })
  projections.fail(Object.assign(new Error('overloaded'), { code: 'provider-unavailable' }))
  const settled = settledOf(appended)
  assert.deepEqual(settled.data.usage, { inputTokens: 700, outputTokens: 5 })
  assert.deepEqual(projections.accounting(), { attributed: 1, unattributed: 0, complete: true })
})

test('a text-plus-tool response counts as one attributed attempt, not one plus a gap', () => {
  const { projections } = harness()
  // Pi reports usage once per assistant message; the tool execution that follows is the same
  // model call's presentation, not a second attempt that reported nothing.
  projections.observe({ usage: { input: 100, output: 10 } })
  projections.accept('message.interim', { text: 'let me read', usage: { input: 100, output: 10 } })
  projections.accept('tool.start', { tool_id: 't1', name: 'read', nativeArgs: { path: 'a' } })
  projections.accept('tool.complete', { tool_id: 't1', name: 'read', result_text: 'ok' })
  projections.observe({ usage: { input: 200, output: 20 } })
  projections.accept('message.interim', { text: 'done', usage: { input: 200, output: 20 } })
  assert.deepEqual(projections.accounting(), { attributed: 2, unattributed: 0, complete: true })
})

test('a runtime that reports no usage still counts each settlement it makes', () => {
  const { projections } = harness()
  // Hermes settles a tool-first response before its final message, and neither carries usage,
  // so both must be counted as unattributed rather than collapsed into one.
  projections.accept('tool.start', { tool_id: 't1', name: 'read', nativeArgs: { path: 'a' } })
  projections.accept('tool.complete', { tool_id: 't1', name: 'read', result_text: 'ok' })
  projections.complete({ text: 'done' })
  assert.deepEqual(projections.accounting(), { attributed: 0, unattributed: 2, complete: false })
})

test('a cache-hit rate rides beside the counts instead of inside them', () => {
  const { projections, appended } = harness()
  projections.accept('message.delta', { text: 'answer' })
  projections.complete({ usage: { input: 500, output: 10, cacheHitPct: 2 } })
  const settled = settledOf(appended)
  assert.deepEqual(settled.data.usage, { inputTokens: 500, outputTokens: 10, cacheHitPct: 2 })
  // dsh's bucketsFrom reads only the four token fields, so the rate cannot be mistaken for one.
  assert.equal(settled.data.usage.cacheReadTokens, undefined)
})

test('a runtime’s cumulative bookkeeping never reaches the durable usage', () => {
  const { projections, appended } = harness()
  projections.accept('message.delta', { text: 'answer' })
  projections.complete({ usage: { input: 500, output: 10, cacheRead: 100, cumulativeCacheRead: 100 } })
  const settled = settledOf(appended)
  assert.deepEqual(settled.data.usage, { inputTokens: 500, outputTokens: 10, cacheReadTokens: 100 })
})
