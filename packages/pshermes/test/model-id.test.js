import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalModelId, modelIdParts } from '../src/model-id.js'

test('a stable id is its own canonical form and names no registration', () => {
  assert.deepEqual(modelIdParts('work/alpha'), { connection: 'work', model: 'alpha' })
  assert.equal(canonicalModelId('work/alpha'), 'work/alpha')
})

test('a legacy id keeps its model but loses the registration', () => {
  assert.deepEqual(modelIdParts('openai@reg-1/gpt-6.2-sol'), { connection: 'openai', model: 'gpt-6.2-sol', registration: 'reg-1' })
  assert.equal(canonicalModelId('openai@reg-1/gpt-6.2-sol'), 'openai/gpt-6.2-sol')
  // Re-login mints a new registration: the canonical id must not move with it.
  assert.equal(canonicalModelId('openai@reg-2/gpt-6.2-sol'), canonicalModelId('openai@reg-1/gpt-6.2-sol'))
})

test('only the first segment is the connection, so a slashed model name survives', () => {
  assert.deepEqual(modelIdParts('plan@reg/org/m'), { connection: 'plan', model: 'org/m', registration: 'reg' })
  assert.equal(canonicalModelId('plan@reg/org/m'), 'plan/org/m')
  // An @ inside the model part is data, not a registration.
  assert.equal(canonicalModelId('work/owner@host/m'), 'work/owner@host/m')
})

test('a string that is not a model id is returned unchanged', () => {
  for (const value of ['', 'alpha', '/alpha', 'work/', '@reg/alpha', 'work@/alpha', 42, undefined, null]) {
    assert.equal(canonicalModelId(value), value)
    assert.equal(modelIdParts(value), undefined)
  }
})
