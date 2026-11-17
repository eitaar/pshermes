import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
