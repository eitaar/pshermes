import assert from 'node:assert/strict'
import test from 'node:test'
import { startBackend } from '../src/backend.js'

const log = { error() {}, warn() {}, info() {}, debug() {} }

test('a gateway that exits before readiness reports the last thing it said', async () => {
  // Any executable that refuses the `serve` argument will do: node itself exits non-zero and
  // prints the reason, which is exactly what the operator needs to see.
  await assert.rejects(startBackend(process.execPath, 'token', log, {}), error => {
    assert.match(error.message, /^Hermes exited before readiness: /)
    assert.match(error.message, /serve/)
    return true
  })
})
