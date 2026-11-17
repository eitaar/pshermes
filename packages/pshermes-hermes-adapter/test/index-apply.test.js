import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8')
function wiring({ agents, backend = {}, connectGateway = async () => ({ close() {} }), installDashboardService = () => {} } = {}) {
  const block = source.match(/  const restartHermesBackend = [\s\S]*?(?=  \/\/ The managed route)/)?.[0]
  assert.ok(block, 'index exposes the apply engine through the Host service registry')
  const snapshot = { current: { unsetEnv: { KEY: undefined, REMOVED: undefined }, hermesEnvironment: { KEY: 'stale' } } }
  const options = new Function('ctx', 'snapshot', 'backend', 'connectGateway', 'config', 'randomBytes',
    'registryDirectory', 'createApplyEngine', 'installDashboardService', `let hermesEnvironment; ${block}; return { ...applyEngine, environment: () => hermesEnvironment }`)(
    { get: () => agents, logger: () => ({}), provide: name => assert.equal(name, 'pshermesApplyEngine') },
    snapshot, backend, connectGateway, { hermesBinary: 'hermes' }, () => ({ toString: () => 'token' }),
    '/registry', value => value, installDashboardService)
  return options
}

test('index installs dashboard routes with the canonical directory, snapshot and apply engine', () => {
  const calls = []
  const options = wiring({ installDashboardService: (ctx, input) => calls.push({ ctx, input }) })
  assert.equal(calls.length, 1)
  assert.equal(typeof calls[0].ctx.provide, 'function')
  assert.equal(calls[0].input.directory, '/registry')
  assert.equal(calls[0].input.snapshot, options.snapshot)
  assert.equal(calls[0].input.applyEngine.deps, options.deps)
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
  const options = new Function('options', 'selected', 'allowedEfforts', 'config', `return (${block})`)(
    { sessionId: 'pi' }, undefined, () => [], config)
  config.pi = { environment: { KEY: 'fresh' } }
  assert.deepEqual(options.pi.environment, { KEY: 'fresh' })
})
