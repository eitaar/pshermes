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
const settledOf = appended => appended.filter(event => event.type === 'assistant/message').at(-1)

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
