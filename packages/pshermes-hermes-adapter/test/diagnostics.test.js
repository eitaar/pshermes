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

test('a cache-hit rate never becomes token counts it cannot vouch for', () => {
  // The percentage is cumulative for the session while the input delta is this turn's, so
  // multiplying one by the other states a cached-token count that neither measurement supports.
  const delta = turnUsageDelta(
    { input: 2000, output: 10, cache_hit_pct: 25 },
    { input: 1000, output: 5 },
  )
  assert.equal(delta.cacheRead, undefined, 'a rate is not evidence of a token count')
  assert.equal(delta.cacheWrite, undefined)
})

test('a reported cache-hit rate travels as a rate', () => {
  const delta = turnUsageDelta(
    { input: 2000, output: 10, cache_hit_pct: 25 },
    { input: 1000, output: 5 },
  )
  assert.equal(delta.cacheHitPct, 25, 'the rate is kept, labelled as the rate it is')
})

test('a missing or out-of-range cache-hit rate is omitted', () => {
  assert.equal(turnUsageDelta({ input: 1500, output: 8 }, { input: 1000, output: 5 }).cacheHitPct, undefined)
  for (const pct of [-5, 140, Number.NaN]) {
    const delta = turnUsageDelta({ input: 2000, output: 10, cache_hit_pct: pct }, { input: 1000, output: 5 })
    assert.equal(delta.cacheHitPct, undefined, `pct ${pct} is not a rate`)
  }
})
