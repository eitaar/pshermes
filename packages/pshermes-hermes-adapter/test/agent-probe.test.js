import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProbe, sessionId } from '../fixtures/agent-probe.mjs'

async function host({ seed = [] } = {}) {
  const native = { id: 'ordinary-dsh' }
  const registry = new Map([[native.id, native]])
  const records = [...seed]
  const notifications = []
  const requests = []
  const subscriptions = []
  let listener
  let stopped = 0
  const session = {
    id: sessionId,
    append(type, data, options) {
      const event = { seq: records.length, type, data, ...options }
      records.push(event)
      for (const [name, handler] of subscriptions) if (name === 'session/event') handler(session, event)
      return event
    },
  }
  const ctx = {
    logger: () => ({ info() {}, error() {} }),
    sessions: { get: id => id === sessionId ? session : undefined, flush: async () => {} },
    sessionQuery: { readSession: async () => ({ events: [...records] }) },
    agents: {
      get: id => registry.get(id),
      setFactory() { throw new Error('The native factory must not be replaced') },
      enter(agent) {
        assert.equal(registry.has(agent.id), false)
        registry.set(agent.id, agent)
        return () => registry.delete(agent.id)
      },
      async announce(agent) { assert.equal(registry.get(agent.id), agent) },
    },
    on(name, handler) { subscriptions.push([name, handler]) },
    async effect(factory) {
      const disposers = []
      try { for await (const dispose of factory()) disposers.push(dispose) }
      catch (error) { for (const dispose of disposers.reverse()) await dispose(); throw error }
      let disposed = false
      return async () => {
        if (disposed) return
        disposed = true
        for (const dispose of disposers.reverse()) await dispose()
      }
    },
  }
  const gateway = {
    onEvent(handler) { listener = handler; return () => { listener = undefined } },
    async advertiseServerRequests() { return [] },
    onServerRequest() { return () => {} },
    respond() {},
    respondError() {},
    close() {},
    async request(method, params) {
      requests.push({ method, params })
      if (method === 'session.create') return { session_id: 'native-hermes' }
      if (method === 'session.interrupt') {
        setImmediate(() => listener?.('message.complete', { status: 'interrupted' }, 'native-hermes'))
        return { status: 'interrupted' }
      }
      assert.equal(method, 'prompt.submit')
      return { status: 'streaming' }
    },
  }
  const handle = await mountProbe(ctx, session, {
    createScope: () => ({ ctx, rawDispose: () => {} }),
    agentEvents: (_ctx, agent) => ({ emit: (name, payload) => notifications.push({ agent, name, ...payload }) }),
    startBackend: async () => ({ port: 1, stop() { stopped++ } }),
    connectGateway: async () => gateway,
  })
  return { ctx, ...handle, native, registry, records, notifications, requests, subscriptions,
    publish: (type, payload) => listener?.(type, payload, 'native-hermes'),
    stopped: () => stopped,
  }
}

const message = text => ({ id: 'message-1', source: { kind: 'user', rpcId: 'rpc-1' }, content: [{ type: 'text', text }] })

test('registered Hermes Agent coexists with native Agent and publishes real-subject stream/status', async t => {
  const h = await host()
  t.after(h.dispose)
  assert.equal(h.registry.get(h.native.id), h.native)
  assert.equal(h.ctx.agents.get(sessionId), h.agent)
  assert.equal(h.subscriptions.some(([name]) => name === 'pshermes/prompt'), false)
  assert.equal(h.agent.followup(message('hello')), undefined)
  assert.equal(h.agent.status, 'running')
  assert.equal(h.agent.inbox.nextTurn.length, 1)
  await new Promise(setImmediate)
  h.publish('message.delta', { text: 'hello from Hermes' })
  assert.equal(h.agent.inbox.nextTurn.length, 0)
  assert.equal(h.records.some(e => e.type === 'assistant/message'), false)
  h.publish('message.complete', { text: 'hello from Hermes' })
  await h.agent.whenIdle()
  assert.equal(h.agent.status, 'idle')
  assert.equal(h.records.at(-1).data.reason.kind, 'completed')
  assert.equal(h.notifications.filter(e => e.name === 'agent/assistant-stream').length > 2, true)
  assert.equal(h.notifications.every(e => e.agent === h.agent), true)
  assert.deepEqual(h.notifications.filter(e => e.name === 'agent/status').map(e => e.status), ['running', 'idle'])
  assert.equal(h.registry.get(h.native.id), h.native)
})

test('native cancel forwards one Hermes interrupt and drains before Agent detachment', async () => {
  const h = await host()
  h.agent.followup(message('long response'))
  await new Promise(setImmediate)
  h.publish('message.delta', { text: 'prefix' })
  h.agent.cancel({ kind: 'user' })
  h.agent.cancel({ kind: 'user' })
  await h.agent.whenIdle()
  assert.equal(h.requests.filter(r => r.method === 'session.interrupt').length, 1)
  assert.equal(h.records.find(e => e.type === 'assistant/message').data.interrupted, true)
  assert.equal(h.agent.status, 'idle')
  await h.dispose()
  assert.equal(h.ctx.agents.get(sessionId), undefined)
  assert.equal(h.registry.get(h.native.id), h.native)
  assert.equal(h.stopped(), 1)
  assert.throws(() => h.agent.followup(message('after disposal')), /disposed/)
})

test('a restored view refuses new input without a verified native session mapping', async t => {
  const h = await host({ seed: [{ seq: 0, type: 'user/message', data: message('old input') }] })
  t.after(h.dispose)
  assert.equal(h.ctx.agents.get(sessionId), h.agent)
  assert.throws(() => h.agent.followup(message('new input')), /history-only.*native Hermes resume/)
  assert.deepEqual(h.requests, [])
  assert.equal(h.agent.status, 'idle')
  assert.equal(h.registry.get(h.native.id), h.native)
})

test('probe refuses unsupported operations instead of pretending to implement a complete driver', async t => {
  const h = await host()
  t.after(h.dispose)
  assert.throws(() => h.agent.steer(message('steer')), /single text/)
  assert.throws(() => h.agent.inject(message('context')), /single text/)
  assert.throws(() => h.agent.runMaintenance(() => {}), /single text/)
  h.agent.followup(message('busy'))
  assert.throws(() => h.agent.followup(message('overlap')), /busy/)
  await new Promise(setImmediate)
  h.publish('message.complete', { text: 'done' })
  await h.agent.whenIdle()
})
