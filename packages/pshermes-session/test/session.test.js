import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { after, mock, test } from 'node:test'
import { apply } from '../src/index.js'

// Do not mix test failures into the real PoC mount log.
mock.method(fs, 'appendFileSync', () => {})
syncBuiltinESMExports()
after(() => { mock.restoreAll(); syncBuiltinESMExports() })

function host() {
  const state = { live: false, closed: false, events: [], stored: [] }
  const handle = {
    header: { cwd: '/poc' }, inheritedEventCount: 0,
    async read() { return { events: [...state.stored], eventState: 'detached' } },
    async append(events) {
      for (const event of events) {
        assert.equal(event.seq, state.stored.length, 'stored events must be contiguous')
        state.stored.push(event)
      }
    },
    async flush() {},
    async close() { state.closed = true },
  }
  const workspace = {
    id: 'poc', path: '/poc', sessionIds: [],
    async attachSession(id) { this.sessionIds = [id] },
    async detachSession(id) { this.sessionIds = this.sessionIds.filter(x => x !== id) },
  }
  const ctx = {
    provide() {},
    logger: () => ({ error() {} }),
    agents: { get: () => undefined },
    connection: { fetch: { register: () => () => {} } },
    workspaceRegistry: { resolveByPath: async () => workspace },
    sessionPersistence: { stat: async () => true, open: async () => handle },
    sessionQuery: { readSession: async () => ({ events: [...state.events] }) },
    sessions: {
      get: () => undefined,
      prepare(id, options) {
        state.events = [...(options.seed ?? [])]
        if (options.seed && state.events.at(-1)?.type !== 'session/end-seed') {
          state.events.push({ seq: state.events.length, type: 'session/end-seed', time: 1, data: {} })
        }
        return { id, header: handle.header }
      },
      enter() { state.live = true; return () => { state.live = false } },
      announce() {},
    },
    // Cordis is an external boundary: model setup, rollback and reverse cleanup.
    effect(setup) {
      const result = setup()
      if (typeof result === 'function') return result
      const disposers = []
      const dispose = async () => {
        for (const release of disposers.splice(0).reverse()) await release()
      }
      if (result[Symbol.asyncIterator]) {
        return (async () => {
          try {
            for await (const release of result) disposers.push(release)
          } catch (error) {
            await dispose().catch(() => {})
            throw error
          }
          return dispose
        })()
      }
      disposers.push(...result)
      return dispose
    },
  }
  return { ctx, handle, workspace, state }
}

test('a stopped host releases the session write handle even if publication is refused', async () => {
  const { ctx, handle, state } = host()
  const stopped = new Error('host stopped during read')
  const read = handle.read
  handle.read = async () => {
    const result = await read()
    ctx.effect = () => { throw stopped }
    return result
  }
  await assert.rejects(apply(ctx, { cwd: '/poc', sessionId: 'session-pshermes-poc' }), error => error === stopped)
  assert.equal(state.closed, true)
  assert.equal(state.live, false)
})

test('resume markers are stored without duplicating history before session announcement', async () => {
  const { ctx, state } = host()
  state.stored = [
    { seq: 0, type: 'turn/start', time: 0, data: { turn: 1 } },
    { seq: 1, type: 'turn/end', time: 1, data: { turn: 1, reason: { kind: 'blocked' } } },
  ]
  ctx.sessions.announce = () => assert.deepEqual(state.stored, state.events)
  await apply(ctx, { cwd: '/poc', sessionId: 'session-pshermes-poc' })
  assert.equal(state.stored.length, 3)
  assert.equal(state.stored.at(-1)?.type, 'session/end-seed')
})

test('a persisted session is restored when its cwd is the same directory through a link', async t => {
  const { ctx, handle } = host()
  const root = fs.mkdtempSync(join(tmpdir(), 'pshermes-session-link-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const real = join(root, 'real')
  fs.mkdirSync(real)
  const link = join(root, 'link')
  fs.symlinkSync(real, link, 'junction')
  handle.header = { cwd: link }
  await apply(ctx, { cwd: real, sessionId: 'session-pshermes-poc' })
})

test('a persisted session from another directory refuses with the session and the fix in the message', async t => {
  const { ctx, handle } = host()
  handle.header = { cwd: '/elsewhere' }
  await assert.rejects(apply(ctx, { cwd: '/poc', sessionId: 'session-pshermes-poc' }), error => {
    assert.match(error.message, /session-pshermes-poc/)
    assert.match(error.message, /remove that session directory/)
    return true
  })
})

test('setup and cleanup failures both reach the caller', async () => {
  const { ctx, handle } = host()
  const setupError = new Error('flush failed')
  const cleanupError = new Error('write lease release failed')
  handle.flush = async () => { throw setupError }
  handle.close = async () => { throw cleanupError }
  await assert.rejects(apply(ctx, { cwd: '/poc', sessionId: 'session-pshermes-poc' }), error => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [setupError, cleanupError])
    return true
  })
})

test('an attachment failure removes the live session and releases its write handle', async () => {
  const { ctx, workspace, state } = host()
  const error = new Error('workspace cwd mismatch')
  workspace.attachSession = async () => { throw error }
  await assert.rejects(apply(ctx, { cwd: '/poc', sessionId: 'session-pshermes-poc' }), received => received === error)
  assert.equal(state.live, false)
  assert.equal(state.closed, true)
})

test('missing workspace membership fails activation and releases owned resources', async () => {
  const { ctx, workspace, state } = host()
  workspace.attachSession = async () => {}
  await assert.rejects(apply(ctx, { cwd: '/poc', sessionId: 'session-pshermes-poc' }), /filtered from sessionIds/)
  assert.equal(state.live, false)
  assert.equal(state.closed, true)
})

for (const persisted of [false, true]) {
  test(`${persisted ? 'restored' : 'new'} session stays live and attached after successful activation`, async () => {
    const { ctx, handle, workspace, state } = host()
    ctx.sessionPersistence.stat = async () => persisted
    ctx.sessionPersistence.create = async () => handle
    await apply(ctx, { cwd: '/poc', sessionId: 'session-pshermes-poc' })
    assert.deepEqual(workspace.sessionIds, ['session-pshermes-poc'])
    assert.equal(state.live, true)
    assert.equal(state.closed, false)
  })
}

test('reserved owner preset is set only on new session headers', async () => {
  for (const persisted of [false, true]) {
    const { ctx, handle } = host()
    ctx.sessionPersistence.stat = async () => persisted
    ctx.sessionPersistence.create = async () => handle
    const prepare = ctx.sessions.prepare
    let meta
    ctx.sessions.prepare = (id, options) => { meta = options.meta; return prepare(id, options) }
    await apply(ctx, { cwd: '/poc', sessionId: 'session-hermes', agentPreset: 'pshermes-hermes-owned' })
    assert.equal(meta.agentPreset, persisted ? undefined : 'pshermes-hermes-owned')
  }
})

test('attachment and cleanup failures both reach the caller', async () => {
  const { ctx, handle, workspace, state } = host()
  const attachmentError = new Error('workspace cwd mismatch')
  const cleanupError = new Error('write lease release failed')
  workspace.attachSession = async () => { throw attachmentError }
  handle.close = async () => { throw cleanupError }
  await assert.rejects(apply(ctx, { cwd: '/poc', sessionId: 'session-pshermes-poc' }), error => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [attachmentError, cleanupError])
    return true
  })
  assert.equal(state.live, false)
})
