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

test('a cache-hit rate is converted by its own denominator, not multiplied in', () => {
  // Hermes and dsh share the denominator: cacheRead / (uncached + cacheRead + cacheWrite).
  // Solving for the cached count is c = u * r / (1 - r); multiplying u by r would understate it.
  const delta = turnUsageDelta({ input: 8000, output: 10, cache_hit_pct: 20 }, undefined)
  assert.equal(delta.cacheRead, 2000, '20% of 10,000 billed input is 2,000 cached')
})

test('the converted cache read is what dsh divides back to the same rate', () => {
  const delta = turnUsageDelta({ input: 7500, output: 4, cache_hit_pct: 25 }, undefined)
  const billed = delta.input + (delta.cacheRead ?? 0)
  assert.equal(delta.cacheRead / billed, 0.25, 'dsh derives exactly the rate Hermes reported')
})

test('a cache read is a cumulative figure, so a later turn reports only its own share', () => {
  // Turn one: 1000 uncached input at 0% cached, so no cached count exists yet.
  const first = turnUsageDelta({ input: 1000, output: 5 }, undefined)
  assert.equal(first.cacheRead, undefined)
  const baseline = { input: 1000, output: 5, cacheRead: 0 }
  // Turn two: 4000 uncached input cumulative at a 25% session rate. That rate means the cached
  // count is 4000 * 0.25 / 0.75 = 1333 cumulative, so this turn added all 1333 of it.
  const second = turnUsageDelta({ input: 4000, output: 9, cache_hit_pct: 25 }, baseline)
  assert.equal(second.input, 3000)
  assert.equal(second.cacheRead, 1333)
  // The whole session must divide back to the rate Hermes reported.
  const billed = 4000 + 1333
  assert.equal(Math.round(1333 / billed * 100), 25)
})

test('a rate of 100 percent has no finite conversion and is omitted', () => {
  const delta = turnUsageDelta({ input: 2000, output: 10, cache_hit_pct: 100 }, undefined)
  assert.equal(delta.cacheRead, undefined, 'dividing by 1 - r is undefined at 100%')
})

test('a missing or out-of-range rate leaves the cache bucket out', () => {
  assert.equal(turnUsageDelta({ input: 1500, output: 8 }, undefined).cacheRead, undefined)
  for (const pct of [-5, 140, Number.NaN]) {
    const delta = turnUsageDelta({ input: 2000, output: 10, cache_hit_pct: pct }, undefined)
    assert.equal(delta.cacheRead, undefined, `pct ${pct} is not a rate`)
  }
})
