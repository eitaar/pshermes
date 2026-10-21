import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { after, mock, test } from 'node:test'
import { apply } from '../src/index.js'

// Do not mix test failures into the real PoC mount log.
mock.method(fs, 'appendFileSync', () => {})
syncBuiltinESMExports()
after(() => { mock.restoreAll(); syncBuiltinESMExports() })

function host() {
  const state = { live: false, closed: false }
  const handle = {
    header: { cwd: '/poc' }, inheritedEventCount: 0,
    async read() { return { events: [], eventState: 'owned' } },
    async flush() {},
    async close() { state.closed = true },
  }
  const workspace = {
    id: 'poc', path: '/poc', sessionIds: [],
    async attachSession(id) { this.sessionIds = [id] },
  }
  const ctx = {
    logger: () => ({ error() {} }),
    workspaceRegistry: { resolveByPath: async () => workspace },
    sessionPersistence: { stat: async () => true, open: async () => handle },
    sessions: {
      get: () => undefined,
      prepare: id => ({ id, header: handle.header }),
      enter() { state.live = true; return () => { state.live = false } },
      announce() {},
    },
    // Cordis is an external boundary: model synchronous setup and reverse cleanup.
    effect(setup) {
      const result = setup()
      if (typeof result === 'function') return result
      const disposers = [...result]
      return async () => {
        for (const dispose of disposers.reverse()) await dispose()
      }
    },
  }
  return { ctx, handle, workspace, state }
}

test('a stopped host releases the session write handle even if publication is refused', async () => {
  const { ctx, handle, state } = host()
  const stopped = new Error('host stopped during flush')
  handle.flush = async () => { ctx.effect = () => { throw stopped } }
  await assert.rejects(apply(ctx, { cwd: '/poc' }), error => error === stopped)
  assert.equal(state.closed, true)
  assert.equal(state.live, false)
})

test('setup and cleanup failures both reach the caller', async () => {
  const { ctx, handle } = host()
  const setupError = new Error('flush failed')
  const cleanupError = new Error('write lease release failed')
  handle.flush = async () => { throw setupError }
  handle.close = async () => { throw cleanupError }
  await assert.rejects(apply(ctx, { cwd: '/poc' }), error => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [setupError, cleanupError])
    return true
  })
})

test('an attachment failure removes the live session and releases its write handle', async () => {
  const { ctx, workspace, state } = host()
  const error = new Error('workspace cwd mismatch')
  workspace.attachSession = async () => { throw error }
  await assert.rejects(apply(ctx, { cwd: '/poc' }), received => received === error)
  assert.equal(state.live, false)
  assert.equal(state.closed, true)
})

test('missing workspace membership fails activation and releases owned resources', async () => {
  const { ctx, workspace, state } = host()
  workspace.attachSession = async () => {}
  await assert.rejects(apply(ctx, { cwd: '/poc' }), /filtered from sessionIds/)
  assert.equal(state.live, false)
  assert.equal(state.closed, true)
})

for (const persisted of [false, true]) {
  test(`${persisted ? 'restored' : 'new'} session stays live and attached after successful activation`, async () => {
    const { ctx, handle, workspace, state } = host()
    ctx.sessionPersistence.stat = async () => persisted
    ctx.sessionPersistence.create = async () => handle
    await apply(ctx, { cwd: '/poc' })
    assert.deepEqual(workspace.sessionIds, ['session-pshermes-poc'])
    assert.equal(state.live, true)
    assert.equal(state.closed, false)
  })
}

test('attachment and cleanup failures both reach the caller', async () => {
  const { ctx, handle, workspace, state } = host()
  const attachmentError = new Error('workspace cwd mismatch')
  const cleanupError = new Error('write lease release failed')
  workspace.attachSession = async () => { throw attachmentError }
  handle.close = async () => { throw cleanupError }
  await assert.rejects(apply(ctx, { cwd: '/poc' }), error => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [attachmentError, cleanupError])
    return true
  })
  assert.equal(state.live, false)
})
