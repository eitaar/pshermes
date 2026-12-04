import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as registry from '../src/model-registry.js'

const chat = { id: 'work/chat', endpoints: ['/v1/chat/completions'] }
const both = { id: 'work/both', endpoints: ['/v1/chat/completions', '/v1/responses'] }

test('the loopback names a companion only for Hermes and keeps an already saved Hermes row', () => {
  assert.equal(typeof registry.nativeRowFor, 'function')
  const { nativeRowFor } = registry
  assert.deepEqual([
    nativeRowFor('hermes', chat),
    nativeRowFor('hermes', both),
    nativeRowFor('hermes'),
    nativeRowFor('hermes', { id: 'work/plan', siwc: true }),
    nativeRowFor('hermes', chat, 'custom:pshermes'),
    nativeRowFor('hermes', both, 'custom:pshermes-chat'),
    nativeRowFor('hermes', undefined, 'custom:old-upstream'),
    nativeRowFor('pi', chat),
    nativeRowFor('dsh', chat),
  ], [
    'custom:pshermes-chat', 'custom:pshermes', 'custom:pshermes', 'custom:pshermes',
    'custom:pshermes', 'custom:pshermes-chat', 'custom:pshermes', 'pshermes', 'pshermes',
  ])
})
