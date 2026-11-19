import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { prepareHermesAuthentication } from '../src/hermes-auth-configuration.js'

test('the managed provider is a key_cmd invocation, not an installed plugin', () => {
  const configuration = prepareHermesAuthentication('C:/config/pshermes')
  assert.match(configuration.command, /hermes-auth-helper\.mjs/)
  assert.match(configuration.command, /C:\/config\/pshermes/)
  const entry = { definition: { auth: 'chatgpt' } }
  assert.equal(configuration.keyCommandFor(entry), configuration.command)
  assert.equal(configuration.keyCommandFor({ definition: { auth: 'api-key' } }), '')
  assert.equal(configuration.keyCommandFor(undefined), '')
})

// With no launcher left, the Host loads this module from wherever it is installed; the helper it
// writes into Hermes' config must be its own sibling, or the next projection reports drift.
test('the helper path is derived from this module when no override is present', () => {
  const previous = process.env.PSHERMES_AUTH_HELPER
  delete process.env.PSHERMES_AUTH_HELPER
  try {
    const configuration = prepareHermesAuthentication('C:/config/pshermes')
    assert.equal(configuration.helper, fileURLToPath(new URL('../src/hermes-auth-helper.mjs', import.meta.url)))
  } finally {
    if (previous !== undefined) process.env.PSHERMES_AUTH_HELPER = previous
  }
})

test('an explicit helper override still wins over the derived path', () => {
  const previous = process.env.PSHERMES_AUTH_HELPER
  process.env.PSHERMES_AUTH_HELPER = 'C:/other-install/src/hermes-auth-helper.mjs'
  try {
    const configuration = prepareHermesAuthentication('C:/config/pshermes')
    assert.equal(configuration.helper, 'C:/other-install/src/hermes-auth-helper.mjs')
    assert.match(configuration.command, /other-install/)
  } finally {
    if (previous === undefined) delete process.env.PSHERMES_AUTH_HELPER
    else process.env.PSHERMES_AUTH_HELPER = previous
  }
})

test('a configuration directory that cannot be quoted is refused before projection', () => {
  assert.throws(() => prepareHermesAuthentication('C:/config/"quoted"'), /Unsupported configuration directory/)
})
