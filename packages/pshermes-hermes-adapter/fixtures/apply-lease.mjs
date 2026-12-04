import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isInheritedPiWorkOnly } from '../src/pi-runtime.js'
import { createApplyEngine } from '../src/apply-engine.js'

/** Pause an actual apply at a deterministic boundary; no clock or native backend needed. */
export async function applyFixture(t, phase = 'prepare', fail = false) {
  const directory = await mkdtemp(join(tmpdir(), 'apply-lease-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const entered = Promise.withResolvers(), barrier = Promise.withResolvers()
  const pause = async at => {
    if (at !== phase) return
    entered.resolve()
    await barrier.promise
    if (fail && at !== 'idle') throw new Error('Configuration step failed')
  }
  const activated = []
  let restarts = 0
  const engine = createApplyEngine({ directory, snapshot: { swap() {}, activate: name => activated.push(name) }, deps: {
    isIdle: async () => { await pause('idle'); return !(fail && phase === 'idle') },
    prepare: async () => { await pause('prepare'); return { writes: [], environments: { hermes: {} } } },
    publish: () => pause('publish'), restartHermesBackend: async () => { restarts++; await pause('restart'); return { ok: true } },
  } })
  return { engine, directory, activated, restarts: () => restarts, release: barrier.resolve, entered: entered.promise }
}

const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8')
export function applyWiring({ agents, mappings = { entries: () => [] }, piMappings = { entries: () => [] },
  pendingChildren = new Map(), backend = {}, connectGateway = async () => ({ close() {} }), installDashboardService = () => {} } = {}) {
  const block = source.match(/  const restartHermesBackend = [\s\S]*?(?=  \/\/ The managed route)/)?.[0]
  assert.ok(block, 'index exposes the apply engine through the Host service registry')
  const snapshot = { current: { unsetEnv: { KEY: undefined, REMOVED: undefined }, hermesEnvironment: { KEY: 'stale' } } }
  const options = new Function('ctx', 'snapshot', 'backend', 'connectGateway', 'config', 'randomBytes',
    'mappings', 'piMappings', 'pendingChildren', 'isInheritedPiWorkOnly', 'registryDirectory', 'localProviderDirectory', 'createApplyEngine', 'installDashboardService', 'ready', 'dshEntry', 'liveLocations', 'localProvider', `let hermesEnvironment; ${block}; return { ...applyEngine, inheritedPi, environment: () => hermesEnvironment }`)(
    { get: () => agents, logger: () => ({}), provide: name => assert.equal(name, 'pshermesApplyEngine') },
    snapshot, backend, connectGateway, { hermesBinary: 'hermes' }, () => ({ toString: () => 'token' }),
    mappings, piMappings, pendingChildren, isInheritedPiWorkOnly, '/registry', '/registry', value => value, installDashboardService, { state: 'active' },
    process.argv[1], {}, { state: 'listening' })
  return options
}
