import assert from 'node:assert/strict'
import test from 'node:test'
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

test('a configuration directory that cannot be quoted is refused before projection', () => {
  assert.throws(() => prepareHermesAuthentication('C:/config/"quoted"'), /Unsupported configuration directory/)
})
