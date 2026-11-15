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
  // dsh's tokenUsage projection reads exactly these four bucket names.
  assert.deepEqual(settledOf(appended).data.usage, { uncachedInputTokens: 30075, outputTokens: 11,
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
  assert.deepEqual(settledOf(appended).data.usage, { uncachedInputTokens: 10, outputTokens: 2 })
})

test('a retried attempt is announced where dsh closes the usage slot', () => {
  const { projections, appended } = harness()
  // dsh's tokenUsage projection reads turn and step from this event to drop the failed slot,
  // so a retry adds to the total instead of replacing the attempt it retried.
  projections.retrying()
  const retry = appended.filter(event => event.type === 'llm/retry-started').at(-1)
  assert.deepEqual(retry.data, { turn: 1, step: 0 })
})

test('a retry inside an open step announces that step, not the next one', () => {
  const { projections, appended } = harness()
  projections.accept('message.delta', { text: 'partial' })
  projections.retrying()
  const retry = appended.filter(event => event.type === 'llm/retry-started').at(-1)
  assert.deepEqual(retry.data, { turn: 1, step: 1 })
})

test('a failed attempt keeps the category the runtime reported', () => {
  const { projections, appended } = harness()
  projections.accept('message.delta', { text: 'partial' })
  const error = Object.assign(new Error('quota exhausted'), { code: 'quota' })
  projections.fail(error)
  const settled = appended.filter(event => event.type === 'assistant/message').at(-1)
  assert.deepEqual(settled.data.failure, { code: 'quota', message: 'quota exhausted' })
})
