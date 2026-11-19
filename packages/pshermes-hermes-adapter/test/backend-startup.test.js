import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startBackend } from '../src/backend.js'

const log = { error() {}, warn() {}, info() {}, debug() {} }

test('a gateway that exits before readiness reports the last thing it said', async t => {
  // A live owner rendezvous on this machine (a real Hermes serving right now) would make startBackend
  // attach instead of spawn, so the test owns an empty lock dir for its duration.
  const root = await mkdtemp(join(tmpdir(), 'pshermes-backend-startup-'))
  const old = process.env.HERMES_GATEWAY_LOCK_DIR
  process.env.HERMES_GATEWAY_LOCK_DIR = root
  t.after(async () => {
    if (old === undefined) delete process.env.HERMES_GATEWAY_LOCK_DIR
    else process.env.HERMES_GATEWAY_LOCK_DIR = old
    await rm(root, { recursive: true, force: true })
  })
  // Any executable that refuses the `serve` argument will do: node itself exits non-zero and
  // prints the reason, which is exactly what the operator needs to see.
  await assert.rejects(startBackend(process.execPath, 'token', log, {}), error => {
    assert.match(error.message, /^Hermes exited before readiness: /)
    assert.match(error.message, /serve/)
    return true
  })
})
