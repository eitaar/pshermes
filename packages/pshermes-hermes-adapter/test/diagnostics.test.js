import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyFailure } from '../src/diagnostics.js'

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
