import test from 'node:test'
import assert from 'node:assert/strict'
import { localProvider, localProviderName, ownedGroup, ownedGroupName, ownedNative } from '../src/local-model-capabilities.js'

test('API-key connections get their own picker group; SIWC keeps the shared one', () => {
  assert.equal(localProvider('openai/gpt-5'), 'pshermes-openai')
  assert.equal(localProvider('cmd/org/model'), 'pshermes-cmd')
  assert.equal(localProvider('plan@reg1/org/m'), 'pshermes')
  assert.equal(localProvider('noseparator'), 'pshermes')
  assert.equal(localProviderName('pshermes-openai'), 'openai')
  assert.equal(localProviderName('pshermes'), 'pshermes')
})

test('owned Pi/Hermes catalogs group by connection while the harness keeps its native provider', () => {
  assert.equal(ownedGroup('pshermes', 'cmdc/gpt-5'), 'pshermes-cmdc')
  assert.equal(ownedGroup('pshermes', 'plan@reg1/org/m'), 'pshermes')
  assert.equal(ownedGroup('custom:pshermes', 'cmd/org/model'), 'custom:pshermes-cmd')
  assert.equal(ownedGroupName('pshermes', 'pshermes'), 'openai')
  assert.equal(ownedGroupName('custom:pshermes', 'custom:pshermes-cmd'), 'cmd')
  assert.equal(ownedNative('pshermes', 'pshermes-cmdc'), 'pshermes')
  assert.equal(ownedNative('pshermes', 'pshermes'), 'pshermes')
  assert.equal(ownedNative('custom:pshermes', 'custom:pshermes-cmd'), 'custom:pshermes')
  assert.equal(ownedNative('custom:pshermes', 'other'), 'other')
})
