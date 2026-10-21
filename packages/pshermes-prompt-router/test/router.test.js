import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../src/index.js'

function host() {
  const calls = []
  class Controller {
    async prompt(request, signal) {
      calls.push({ request, signal, via: 'original' })
      return { accepted: true, original: true }
    }
  }
  const service = new Controller()
  const listeners = []
  const disposers = []
  const ctx = {
    sessionController: service,
    parallel: async (_event, attempt) => {
      for (const listener of listeners) await listener(attempt)
    },
    on: (_event, listener) => { listeners.push(listener) },
    effect: (setup) => { disposers.push(setup()) },
  }
  return { ctx, service, calls, listeners, disposers }
}

test('a session with a registered handler never reaches the original prompt', async () => {
  const { ctx, calls, listeners } = host()
  const original = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(ctx.sessionController), 'prompt').value
  apply(ctx)
  listeners.push(async attempt => {
    if (attempt.sessionId !== 'session-a') return
    attempt.handled = true
    attempt.result = { accepted: true, routed: true }
  })
  const result = await ctx.sessionController.prompt({ sessionId: 'session-a', content: [] })
  assert.deepEqual(result, { accepted: true, routed: true })
  assert.equal(calls.length, 0)
  assert.notEqual(
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ctx.sessionController), 'prompt').value,
    original,
  )
})

test('every other session is delegated to the original method unchanged', async () => {
  const { ctx, calls, listeners } = host()
  apply(ctx)
  listeners.push(async attempt => {
    if (attempt.sessionId !== 'session-a') return
    attempt.handled = true
  })
  const signal = new AbortController().signal
  const result = await ctx.sessionController.prompt({ sessionId: 'session-b' }, signal)
  assert.deepEqual(result, { accepted: true, original: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].request.sessionId, 'session-b')
  assert.equal(calls[0].signal, signal)
})

test('disposing the plugin restores the original method', async () => {
  const { ctx, disposers } = host()
  const prototype = Object.getPrototypeOf(ctx.sessionController)
  const before = Object.getOwnPropertyDescriptor(prototype, 'prompt')
  apply(ctx)
  assert.notEqual(Object.getOwnPropertyDescriptor(prototype, 'prompt').value, before.value)
  for (const dispose of disposers) dispose()
  const after = Object.getOwnPropertyDescriptor(prototype, 'prompt')
  assert.equal(after.value, before.value)
  assert.equal(after.writable, before.writable)
  assert.equal(after.configurable, before.configurable)
})
