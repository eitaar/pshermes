import assert from 'node:assert/strict'
import test from 'node:test'
import { mountAgent } from '../src/agent.js'

const route = { provider: 'custom:pshermes', model: 'openai/gpt-6.2-sol', reasoningEffort: 'high' }

// dsh's Model contract is current() + select(selection): void. Its session controller calls
// select synchronously, then reads the modelSelection projection it recorded.
async function harness({ setModel, nativeProviderFor, effortsFor } = {}) {
  const events = []
  const notifications = []
  const submits = []
  const session = { id: 'session-a', header: { cwd: process.cwd() }, append: (type, data) => { events.push({ type, data }) } }
  const selection = () => {
    const last = events.filter(event => event.type === 'model/selection').at(-1)?.data
    return last === undefined ? undefined : { lastUsed: last, next: last }
  }
  const ctx = {
    logger: () => ({ info() {}, warn() {}, error() {} }),
    get: () => undefined,
    plugin: () => ({ dispose: () => {} }),
    sessions: { get: () => session },
    sessionProjections: { snapshot: (_session, keys) => ({ asOfSeq: events.length,
      values: keys.includes('modelSelection') && selection() !== undefined ? { modelSelection: selection() } : {} }) },
    sessionQuery: { readSession: async () => ({ events: [] }) },
    agents: { get: () => undefined, enter: () => () => {}, announce: async () => {} },
    on() {},
    async effect(factory) {
      const cleanup = []
      for await (const dispose of factory()) cleanup.push(dispose)
      return async () => { for (const dispose of cleanup.reverse()) await dispose() }
    },
  }
  const calls = []
  const config = { sessionId: session.id, modelRoute: { ...route } }
  const runtime = { submit: async request => { submits.push(request) }, steer: async () => {},
    readSettings: async () => ({ status: 'ready' }),
    // The native runtimes move config.modelRoute on success; a queued switch depends on that.
    setModel: async value => { calls.push(value)
      const confirmed = await setModel?.(value)
      const route = confirmed && typeof confirmed === 'object' ? confirmed : value
      config.modelRoute = { model: route.model, provider: route.provider,
        ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }) }
      return confirmed },
    dispose() {} }
  const handle = await mountAgent(ctx, config, {
    label: 'Hermes', lazyStart: true, skillCatalog: false, runtimeCommands: false, nativeSkillResolution: true,
    createRuntime: () => runtime,
    ...(nativeProviderFor === undefined ? {} : { nativeProviderFor }),
    ...(effortsFor === undefined ? {} : { effortsFor }),
    scope: { createScope: () => ({ ctx, rawDispose() {} }) },
    events: { agentEvents: () => ({ emit: (name, payload) => notifications.push({ name, ...payload }) }) },
  })
  return { agent: handle.agent, recordSelection: handle.recordSelection, events, calls, submits, notifications, config }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('a dsh model selection is recorded where dsh reads it', async () => {
  const { agent, events } = await harness()
  assert.equal(agent.model.current().model, 'openai/gpt-6.2-sol')
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'low' })
  assert.deepEqual(events, [{ type: 'model/selection', data: { provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'low' } }])
  assert.deepEqual(agent.model.current(), { provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'low' })
})

test('recording the same selection twice appends one event', async () => {
  const { agent, events } = await harness()
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-sol', reasoningEffort: 'high' })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-sol', reasoningEffort: 'high' })
  assert.deepEqual(events, [{ type: 'model/selection', data: { provider: 'pshermes', model: 'openai/gpt-6.2-sol', reasoningEffort: 'high' } }])
})

test('an unmatched shape is ignored instead of recorded', async () => {
  const { agent, events } = await harness()
  agent.model.select({ model: 'openai/gpt-6.2-astra' })
  agent.model.select(null)
  assert.deepEqual(events, [])
})

test('a different model reaches the native route and keeps the harness provider', async () => {
  const { agent, calls } = await harness()
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'low' })
  await tick()
  assert.deepEqual(calls, [{ model: 'openai/gpt-6.2-astra', provider: 'custom:pshermes', reasoningEffort: 'low' }])
})

test('an effort-only change reaches the native route', async () => {
  const { agent, calls } = await harness()
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-sol', reasoningEffort: 'low' })
  await tick()
  assert.deepEqual(calls, [{ model: 'openai/gpt-6.2-sol', provider: 'custom:pshermes', reasoningEffort: 'low' }])
})

test('selecting the route the harness already runs starts no switch', async () => {
  const { agent, calls } = await harness()
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-sol', reasoningEffort: 'high' })
  await tick()
  assert.deepEqual(calls, [])
})

test('a refused switch returns the recording to the confirmed route and can be retried', async () => {
  const { agent, events, calls, notifications } = await harness({
    setModel: async () => { throw new Error('Hermes is busy running a turn') } })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'low' })
  await tick()
  assert.deepEqual(events.map(event => event.data), [
    { provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'low' },
    { provider: 'pshermes', model: 'openai/gpt-6.2-sol', reasoningEffort: 'high' },
  ])
  assert.deepEqual(agent.model.current(), { provider: 'pshermes', model: 'openai/gpt-6.2-sol', reasoningEffort: 'high' })
  assert.equal(notifications.at(-1).name, 'agent/error')
  assert.match(notifications.at(-1).error.message, /busy/)
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'low' })
  await tick()
  assert.equal(calls.length, 2)
})

test('a message sent during a switch waits for the switch instead of being refused', async () => {
  let release
  const { agent, submits } = await harness({ setModel: () => new Promise(resolve => { release = resolve }) })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'low' })
  agent.followup({ id: 'm1', source: { rpcId: 'r1' }, content: [{ type: 'text', text: 'hi' }] })
  await tick()
  assert.deepEqual(submits, [])
  release()
  await tick()
  await tick()
  assert.equal(submits.length, 1)
  assert.equal(submits[0].requestId, 'r1')
})

test('the target model decides which native row the switch names', async () => {
  const { agent, calls } = await harness({ nativeProviderFor: async model => model === 'openai/gpt-6.2-astra' ? 'custom:pshermes-chat' : 'custom:pshermes' })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra' })
  await tick()
  assert.deepEqual(calls, [{ model: 'openai/gpt-6.2-astra', provider: 'custom:pshermes-chat' }])
})

test('a second selection waits for the running switch instead of racing it', async () => {
  const gates = []
  const { agent, calls, events } = await harness({
    setModel: value => new Promise((resolve, reject) => { gates.push({ value, resolve, reject }) }) })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra' })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.1-terra' })
  await tick()
  assert.equal(calls.length, 1)
  gates[0].resolve()
  await tick()
  await tick()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].model, 'openai/gpt-6.1-terra')
  gates[1].reject(new Error('Hermes is busy running a turn'))
  await tick()
  // The first switch landed, so the failed second one reports that confirmed route rather than
  // leaving the harness on a model the UI would not show.
  assert.deepEqual(agent.model.current(), { provider: 'pshermes', model: 'openai/gpt-6.2-astra' })
  assert.deepEqual(events.filter(event => event.type === 'model/selection').map(event => event.data.model),
    ['openai/gpt-6.2-astra', 'openai/gpt-6.1-terra', 'openai/gpt-6.2-astra'])
})

test('switching back before the first switch lands still ends on the newest model', async () => {
  const gates = []
  const { agent, calls, config } = await harness({
    setModel: value => new Promise((resolve, reject) => { gates.push({ value, resolve, reject }) }) })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra' })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-sol' })
  await tick()
  assert.equal(calls.length, 1)
  gates[0].resolve()
  await tick()
  await tick()
  assert.deepEqual(calls.map(call => call.model), ['openai/gpt-6.2-astra', 'openai/gpt-6.2-sol'])
  gates[1].resolve()
  await tick()
  await tick()
  assert.equal(config.modelRoute.model, 'openai/gpt-6.2-sol')
  assert.deepEqual(agent.model.current(), { provider: 'pshermes', model: 'openai/gpt-6.2-sol' })
})

test('a message whose awaited switch fails stays replayable', async () => {
  const { agent, submits, notifications } = await harness({
    setModel: async () => { throw new Error('Hermes is busy running a turn') } })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra' })
  agent.followup({ id: 'm1', source: { rpcId: 'r1' }, content: [{ type: 'text', text: 'hi' }] })
  await tick()
  await tick()
  await tick()
  assert.deepEqual(submits, [])
  const failure = notifications.findLast(entry => entry.name === 'agent/error')
  assert.equal(failure.error.notDispatched, true)
})

test('the target model supplies the reasoning levels the switch validates against', async () => {
  const { agent, calls } = await harness({ effortsFor: async () => ['none', 'high'] })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'high' })
  await tick()
  assert.deepEqual(calls, [{ model: 'openai/gpt-6.2-astra', provider: 'custom:pshermes', efforts: ['none', 'high'], reasoningEffort: 'high' }])
})

test('an endpoint-applied change records the selection without switching again', async () => {
  const { agent, recordSelection, calls, events } = await harness()
  recordSelection({ provider: 'pshermes', model: 'openai/gpt-6.2-astra' })
  recordSelection({ provider: 'pshermes', model: 'openai/gpt-6.2-astra' })
  await tick()
  assert.deepEqual(events, [{ type: 'model/selection', data: { provider: 'pshermes', model: 'openai/gpt-6.2-astra' } }])
  assert.deepEqual(calls, [])
  assert.deepEqual(agent.model.current(), { provider: 'pshermes', model: 'openai/gpt-6.2-astra' })
})

test('a message waits for the whole switch chain, including a selection queued while waiting', async () => {
  const gates = []
  const { agent, submits } = await harness({
    setModel: value => new Promise((resolve, reject) => { gates.push({ value, resolve, reject }) }) })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra' })
  agent.followup({ id: 'm1', source: { rpcId: 'r1' }, content: [{ type: 'text', text: 'hi' }] })
  // The turn is already waiting on the first switch when the next selection arrives.
  await tick()
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.1-terra' })
  gates[0].resolve()
  await tick()
  await tick()
  // The second switch is still changing the route, so the turn must not submit yet.
  assert.deepEqual(submits, [])
  gates[1].resolve()
  await tick()
  await tick()
  assert.equal(submits.length, 1)
})

test('a confirmed effort replaces the requested one in the recording', async () => {
  const { agent, events } = await harness({ setModel: async value => ({ ...value, reasoningEffort: 'medium' }) })
  agent.model.select({ provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'high' })
  await tick()
  await tick()
  assert.deepEqual(events.map(event => event.data.reasoningEffort), ['high', 'medium'])
  assert.deepEqual(agent.model.current(), { provider: 'pshermes', model: 'openai/gpt-6.2-astra', reasoningEffort: 'medium' })
})
