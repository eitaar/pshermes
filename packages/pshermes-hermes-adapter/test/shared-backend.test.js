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

test('only the shared owner can request shutdown and disposal waits for verified async exit', async () => {
  let finish
  let stops = 0
  const exit = new Promise(resolve => { finish = resolve })
  const pool = shareBackend(async () => ({ owned: true, stop() { assert.fail('unverified stop used') },
    stopAndWait() { stops++; return exit } }), async () => undefined)
  const borrowed = await pool.start('binary', 'fixture-token', {})
  const borrowedStop = borrowed.stopAndWait()
  assert.equal(stops, 0)
  await borrowedStop
  let disposed = false
  const disposal = pool.dispose().then(() => { disposed = true })
  assert.equal(stops, 1)
  await Promise.resolve()
  assert.equal(disposed, false)
  finish()
  await disposal
  assert.equal(disposed, true)
})

test('async shutdown failure is propagated rather than claimed as a completed disposal', async () => {
  const failure = new Error('exit unverified')
  const pool = shareBackend(async () => ({ owned: true, stop() {}, stopAndWait: async () => { throw failure } }), async () => undefined)
  await pool.start('binary', 'fixture-token', {})
  await assert.rejects(pool.dispose(), error => error === failure)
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

test('shared backend restart waits for exit and retains original launch arguments', async () => {
  const events = []
  let environment = 'old'
  const pool = shareBackend(async (...args) => {
    events.push(['start', ...args, environment])
    return { owned: true, port: events.length, stopAndWait: async () => { events.push(['stop']) } }
  }, async () => undefined)
  await pool.start('binary', 'token', 'log')
  environment = 'fresh'
  const next = await pool.restart('ignored', 'ignored', 'ignored')
  assert.deepEqual(events, [['start', 'binary', 'token', 'log', 'old'], ['stop'], ['start', 'binary', 'token', 'log', 'fresh']])
  assert.equal(next.owned, false, 'borrowers cannot stop the shared process')
  await pool.dispose()
  await assert.rejects(pool.restart(), /disposed/)
})

test('shared backend restart refuses an external owner without stopping it', async () => {
  let starts = 0
  const pool = shareBackend(async () => {
    starts++
    return { owned: false, stop: () => assert.fail('must not stop external owner') }
  }, async () => undefined)
  await pool.start('binary', 'token', {})
  await assert.rejects(pool.restart(), /Externally owned/)
  assert.equal(starts, 1)
})

test('shared backend cannot certify a fresh environment when first start attaches externally', async () => {
  const pool = shareBackend(async () => ({ owned: false, stop() {} }), async () => undefined)
  await assert.rejects(pool.restart('binary', 'token', {}), /Externally owned/)
})

test('shared backend restart does not launch a replacement after an unverified exit', async () => {
  let starts = 0
  const pool = shareBackend(async () => {
    starts++
    return { owned: true, stopAndWait: async () => { throw new Error('exit unverified') } }
  }, async () => undefined)
  await pool.start('binary', 'token', {})
  await assert.rejects(pool.restart(), /exit unverified/)
  assert.equal(starts, 1)
})
