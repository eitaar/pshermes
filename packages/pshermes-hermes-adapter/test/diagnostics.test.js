import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyFailure, turnUsageDelta } from '../src/diagnostics.js'

test('a provider error keeps the code the harness reported', () => {
  const failure = classifyFailure({ code: 'rate_limit_exceeded', message: 'slow down' })
  assert.deepEqual(failure, { code: 'rate_limit_exceeded', message: 'slow down' })
})

test('a quota refusal is classified as quota rather than an unknown failure', () => {
  assert.equal(classifyFailure(new Error('429 You exceeded your current quota')).code, 'quota')
})

test('an authentication failure keeps the auth category it was raised with', () => {
  const error = Object.assign(new Error('no credential'), { code: 'auth/request-uncertain' })
  assert.deepEqual(classifyFailure(error), { code: 'auth/request-uncertain', message: 'no credential' })
})

test('an unclassified error is unknown, never a guessed category', () => {
  assert.deepEqual(classifyFailure(new Error('something odd')), { code: 'unknown', message: 'something odd' })
})

test('a non-error rejection still yields a readable message', () => {
  assert.deepEqual(classifyFailure('just a string'), { code: 'unknown', message: 'just a string' })
})

test('a session cache-hit percentage becomes token counts the buckets can hold', () => {
  // Hermes reports only a percentage and only when it is non-zero; dsh's TokenUsage has no rate
  // field, so the share of this turn's input that was cached is expressed as token counts.
  const delta = turnUsageDelta(
    { input: 2000, output: 10, cache_hit_pct: 25 },
    { input: 1000, output: 5 },
  )
  assert.deepEqual(delta, { input: 1000, output: 5, cacheRead: 250, cacheWrite: 0 })
})

test('a missing cache percentage leaves the cache buckets out', () => {
  const delta = turnUsageDelta({ input: 1500, output: 8 }, { input: 1000, output: 5 })
  assert.deepEqual(delta, { input: 500, output: 3 })
})

test('an out-of-range cache percentage is ignored rather than clamped into a claim', () => {
  for (const pct of [-5, 140, Number.NaN]) {
    const delta = turnUsageDelta({ input: 2000, output: 10, cache_hit_pct: pct }, { input: 1000, output: 5 })
    assert.equal(delta.cacheRead, undefined, `pct ${pct} must not become a number`)
  }
})
