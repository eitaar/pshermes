import { createApplyEngine } from '../src/apply-engine.js'
import { applyWiring as wiring } from '../fixtures/apply-lease.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8')
test('index installs dashboard routes with the canonical directory and apply engine', () => {
  const calls = []
  const options = wiring({ installDashboardService: (ctx, input) => calls.push({ ctx, input }) })
  assert.equal(calls.length, 1)
  assert.equal(typeof calls[0].ctx.provide, 'function')
  assert.equal(calls[0].input.directory, '/registry')
  assert.equal(calls[0].input.applyEngine.deps, options.deps)
  // The setup route resolves the installed dsh/Pi schemas from the Host's own entry.
  assert.equal(calls[0].input.dshEntry, process.argv[1])
})

for (const [name, agents, idle] of [
  ['all runtimes idle', { list: () => [{ status: 'idle' }, { status: 'idle' }] }, true],
  ['dsh running', { list: () => [{ status: 'idle' }, { status: 'running' }] }, false],
  ['unknown status', { list: () => [{ status: 'unknown' }] }, false],
  ['unavailable registry', undefined, false],
  ['missing enumeration', { get() {} }, false],
]) test(`index apply idle gate: ${name}`, async () => {
  assert.equal(await wiring({ agents }).deps.isIdle(), idle)
})

test('index restarts Hermes using fresh environment plus unset keys and verifies the gateway', async () => {
  const calls = []
  let options
  options = wiring({ backend: { restart: async (...args) => {
    calls.push('restart')
    assert.deepEqual(options.environment(), { KEY: 'fresh', REMOVED: undefined })
    assert.equal(args[0], 'hermes')
    return { port: 42 }
  } }, connectGateway: async backend => {
    assert.equal(backend.port, 42)
    calls.push('verify')
    return { close() { calls.push('close') } }
  } })
  assert.deepEqual(await options.deps.restartHermesBackend({ KEY: 'fresh' }), { ok: true })
  assert.deepEqual(calls, ['restart', 'verify', 'close'])
})

test('index reports external ownership and gateway failure without claiming activation', async () => {
  for (const phase of ['restart', 'gateway']) {
    const options = wiring({ backend: { restart: async () => {
      if (phase === 'restart') throw new Error('Externally owned Hermes backend cannot be restarted')
      return {}
    } }, connectGateway: async () => { throw new Error('gateway unavailable') } })
    const result = await options.deps.restartHermesBackend({ KEY: 'fresh' })
    assert.equal(result.ok, false)
    assert.match(result.detail, phase === 'restart' ? /Externally owned/ : /gateway/)
  }
})

test('index mounted Pi options read environment at spawn time rather than mount time', () => {
  const block = source.match(/const piOptions = (\{[\s\S]*?\n      \})/)?.[1]
  assert.ok(block, 'Pi mount keeps a dynamic config getter')
  const config = { pi: { environment: { KEY: 'old' } } }
  const route = { model: 'm', provider: 'pshermes' }
  // The getter also carries the declared capabilities, so the snapshot belongs to its scope.
  const options = new Function('options', 'selected', 'allowedEfforts', 'config', 'route', 'snapshot', `return (${block})`)(
    { sessionId: 'pi' }, undefined, () => [], config, route, { current: { entriesFor: () => [] } })
  config.pi = { environment: { KEY: 'fresh' } }
  assert.deepEqual(options.pi.environment, { KEY: 'fresh' })
  // The mount passes the repaired route, never the raw one, or Pi starts on a provider it cannot resolve.
  assert.deepEqual(options.modelRoute, route)
})

for (const name of ['mappings', 'piMappings']) test(`index apply refuses unknown native outcome in ${name} without a live agent`, async () => {
  const rows = []
  const applied = wiring({ agents: { list: () => [] }, [name]: { entries: () => rows } })
  rows.push(['view', { pending: true }])
  assert.equal(await applied.deps.isIdle(), false)
})

for (const name of ['mappings', 'piMappings']) test(`index apply reports busy for unreadable ${name}`, async t => {
  const table = { entries: () => [] }
  const options = wiring({ agents: { list: () => [] }, [name]: table })
  table.entries = () => { throw new Error('Cannot read /private/config/mappings.json') }
  const prepare = t.mock.fn(), publish = t.mock.fn()
  const engine = createApplyEngine({ ...options, deps: { ...options.deps, prepare, publish } })
  assert.deepEqual(await engine.requestApply(), { ok: false, error: 'Managed runtimes must be idle before applying configuration' })
  assert.equal(prepare.mock.callCount(), 0)
  assert.equal(publish.mock.callCount(), 0)
})
