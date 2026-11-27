import { basename } from 'node:path'
import { ownershipManifestName, prepareModelConfiguration, publishModelConfiguration } from './model-configuration.js'

/** What the Host's settings service throws when a namespace moved since it was read. */
export const settingsConflictCode = 'SETTINGS_CONFLICT'
/** A live apply the seam refused before writing anything; the apply is refused, not failed. */
export const liveRefusedCode = 'pshermes/live-refused'
const refused = error => error?.code === settingsConflictCode || error?.code === liveRefusedCode

const busyError = 'Managed runtimes must be idle before applying configuration'
/** The apply route and the setup route refuse a concurrent publication with the same two copies. */
export const applyRunningError = 'Configuration apply is already running'
/**
 * Apply recovers a configuration this Host already activated. The first publication belongs to the
 * Setup route, which locates the live profile and Hermes home and checks the target against them;
 * apply has no live-location identity to check, so it could publish to a foreign one.
 */
export const firstPublishError = 'Configuration has never been published; use Setup to publish it first'
/**
 * Every plan writes the ownership manifest, and its `before` holds the bytes already on disk. Those
 * bytes are absent exactly when no manifest exists yet -- nothing has been published.
 */
const isFirstPublication = plan => Array.isArray(plan?.writes) && plan.writes.some(write =>
  basename(write.file) === ownershipManifestName && write.before === undefined)
export const applyBusyError = busyError
const waitMessage = 'Configuration apply is running; wait for the apply to finish'
/** Legacy runtimes have no managed publication to exclude. */
export function withRuntimeWork(engine, operation, options) {
  return engine ? engine.withWork(operation, options) : operation()
}

/**
 * Publish once. With no per-model rows there is nothing a runtime must verify afterwards: a publish
 * changes only the loopback pointer row and each harness's default, so activation is the next spawn
 * (Pi), the restarted backend (Hermes) or the next Host start (dsh).
 */
export function createApplyEngine({ directory, snapshot, deps }) {
  let applying // completion signal, independent of the result of publication
  // Whoever holds `applying` names the copy a concurrent request refuses with, so an arriving
  // request describes the operation actually in flight rather than guessing.
  const claim = refusal => Object.assign(Promise.withResolvers(), { refusal })
  let activeWork = 0
  return {
    get applying() { return Boolean(applying) },
    get admissionHold() { return applying ? { message: waitMessage } : undefined },
    // Everything that makes an apply refuse, on one surface: work in flight or a running runtime.
    get busy() { return Boolean(applying) || activeWork > 0 },
    isIdle: () => deps.isIdle(),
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
    /**
     * The same registration for work whose duration the caller ends itself (a stream outliving one
     * call). Synchronous, so the caller's own lease check and this call cannot be split by an apply.
     */
    holdWork() {
      if (applying) throw Object.assign(new Error(waitMessage), { notDispatched: true })
      activeWork++
      let released = false
      return () => { if (!released) { released = true; activeWork-- } }
    },
    /**
     * A setup publication claims the same completion signal an apply does, so work that waits for
     * an apply waits for this too — recovery that boots a stopped backend would otherwise run
     * inside the publication window and the publish would land against a running Hermes.
     * Synchronous before the first await, like `requestApply`: the entry gate only proves nothing
     * was running a moment earlier.
     */
    async withPublication(operation) {
      if (applying) throw Object.assign(new Error(applyRunningError), { notDispatched: true })
      // A lease already held is work in flight, which is exactly what must not publish.
      if (activeWork) throw Object.assign(new Error(busyError), { notDispatched: true })
      applying = claim(busyError)
      // Kept alongside the claim so `requestApply`'s own activeWork check also sees it.
      activeWork++
      try { return await operation() } finally {
        applying.resolve()
        applying = undefined
        activeWork--
      }
    },
    async requestApply() {
      if (applying) return { ok: false, error: applying.refusal }
      if (activeWork) return { ok: false, error: busyError }
      applying = claim(applyRunningError)
      let committed = false
      try {
        if (!await deps.isIdle()) return { ok: false, error: busyError }
        const fresh = await (deps.prepare ?? prepareModelConfiguration)(directory)
        // Refused before publishing. A first publication has no live identity to check, so Setup must
        // publish it; an already-published configuration keeps this route as its recovery path.
        if (isFirstPublication(fresh)) return { ok: false, error: firstPublishError }
        await (deps.publish ?? publishModelConfiguration)(fresh)
        committed = true
        // Hermes reads its config at backend start, so a changed file only applies to a fresh backend.
        let hermes = 'failed'
        try {
          const result = await deps.restartHermesBackend(fresh.environments.hermes)
          if (result.ok) hermes = 'applied'
        } catch { /* Published Pi files remain usable; Hermes keeps serving its old backend. */ }
        snapshot.swap(fresh)
        return { ok: true, perRuntime: { hermes, pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' } }
      } catch (error) {
        const partial = committed
        return { ok: false, error: error.message, ...(partial ? { committed: true } : {}),
          // A refusal before any write is the seam's own answer, in its own words; the dashboard
          // renders it as a refusal rather than a generic failure. A partial save stays a failure.
          ...(!partial && refused(error) ? { refused: true } : {}) }
      } finally {
        applying.resolve()
        applying = undefined
      }
    },
  }
}
