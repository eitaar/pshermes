import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shareBackend } from '../src/shared-backend.js'

test('concurrent conversations share readiness and cannot stop the owned backend', async () => {
  let starts = 0
  let stops = 0
  let died = false
  const pool = shareBackend(async () => { starts++; return { port: 1, owned: true, stop() { stops++ }, exited: () => died } }, async () => undefined)
  const [first, second] = await Promise.all([pool.start('binary', 'token', {}), pool.start('binary', 'another', {})])
  assert.equal(starts, 1)
  first.stop(); second.stop()
  assert.equal(stops, 0)
  died = true
  await pool.start()
  assert.equal(starts, 2)
  pool.dispose()
  assert.equal(stops, 1)
  await assert.rejects(pool.start(), /disposed/)
})

test('an external owner disappearing is reported, not replaced', async () => {
  let starts = 0
  const pool = shareBackend(async () => { starts++; return { port: 1, owned: false, stop() {} } }, async () => undefined)
  await pool.start('binary', 'token', {})
  await assert.rejects(pool.start(), /Externally owned/)
  assert.equal(starts, 1)
  pool.dispose()
})

test('late readiness after plugin disposal releases the owned process', async () => {
  let ready
  let stopped = 0
  const pool = shareBackend(() => new Promise(resolve => { ready = resolve }), async () => undefined)
  const pending = pool.start('binary', 'token', {})
  const rejected = assert.rejects(pending, /disposed/)
  pool.dispose()
  ready({ port: 1, owned: true, stop() { stopped++ } })
  await rejected
  assert.equal(stopped, 1)
})
