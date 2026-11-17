import { createHash } from 'node:crypto'
import { prepareModelConfiguration, publishModelConfiguration } from './model-configuration.js'
import { clearPending, readPending, stageDshActivation } from './pending-holds.js'

/** Hash exact publication bytes and their targets, not a second model projection. */
export function publishedConfigurationIdentity(writes) {
  return createHash('sha256').update(JSON.stringify(writes.map(({ file, content }) => [file, content]))).digest('hex')
}

const busyError = 'Managed runtimes must be idle before applying configuration'
const waitMessage = 'Configuration apply is running; wait for the apply to finish'

/** Legacy runtimes have no managed publication to exclude. */
export function withRuntimeWork(engine, operation, options) {
  return engine ? engine.withWork(operation, options) : operation()
}

/** Publish once; only verified runtime activation earns release of its captured hold. */
export function createApplyEngine({ directory, snapshot, deps }) {
  let applying // completion signal, independent of the result of publication
  let activeWork = 0
  let piGeneration = 0
  let piPendingGeneration
  return {
    get applying() { return Boolean(applying) },
    get admissionHold() { return applying ? { message: waitMessage } : undefined },
    waitForApply() { return applying?.promise ?? Promise.resolve() },
    async withWork(operation, { wait = false } = {}) {
      while (applying) {
        if (!wait) throw Object.assign(new Error(waitMessage), { notDispatched: true })
        await applying.promise
      }
      // No await between observing the lease and registering work (including nested startup).
      activeWork++
      try { return await operation() } finally { activeWork-- }
    },
    get piGeneration() { return piGeneration },
    async piSpawnVerified(generation) {
      if (applying || !piGeneration || generation !== piGeneration) return
      const verified = snapshot.current
      const result = await clearPending(directory, 'pi', piPendingGeneration)
      if (result.cleared && !applying && generation === piGeneration) {
        snapshot.activate('pi', verified)
        await deps.piSpawnVerified?.()
      }
    },
    async requestApply() {
      if (applying) return { ok: false, error: 'Configuration apply is already running' }
      if (activeWork) return { ok: false, error: busyError }
      applying = Promise.withResolvers()
      let committed = false
      try {
        if (!await deps.isIdle()) return { ok: false, error: busyError }
        // Capture before preflight: any later edit must keep its hold, even during restart.
        const { generations } = await readPending(directory)
        const fresh = await (deps.prepare ?? prepareModelConfiguration)(directory)
        await (deps.publish ?? publishModelConfiguration)(fresh)
        committed = true
        await stageDshActivation(directory, generations.dsh, publishedConfigurationIdentity(fresh.writes))
        let hermes = 'failed'
        try {
          const result = await deps.restartHermesBackend(fresh.environments.hermes)
          if (result.ok) {
            const { cleared } = await clearPending(directory, 'hermes', generations.hermes)
            hermes = cleared ? 'applied' : 'applied-hold-remains'
          }
        } catch { /* Failed activation keeps its hold; published Pi files remain usable. */ }
        snapshot.swap(fresh)
        if (hermes === 'applied') snapshot.activate('hermes', snapshot.current)
        piPendingGeneration = generations.pi
        piGeneration++
        return { ok: true, perRuntime: { hermes, pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' } }
      } catch (error) {
        return { ok: false, error: error.message, ...(committed ? { committed: true } : {}) }
      } finally {
        applying.resolve()
        applying = undefined
      }
    },
  }
}
