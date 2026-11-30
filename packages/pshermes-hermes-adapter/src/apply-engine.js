import { basename } from 'node:path'
import { ownershipManifestName, prepareModelConfiguration, publishModelConfiguration } from './model-configuration.js'

/** What the Host's settings service throws when a namespace moved since it was read. */
export const settingsConflictCode = 'SETTINGS_CONFLICT'
/** A live apply the seam refused before writing anything; the apply is refused, not failed. */
export const liveRefusedCode = 'pshermes/live-refused'
const refused = error => error?.code === settingsConflictCode || error?.code === liveRefusedCode

const busyError = 'Managed runtimes must be idle before applying configuration'
/** The dashboard names the same two conditions as the engine does. */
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

/**
 * Publish once. Exclusion is on the write side only: an apply refuses while a managed runtime is
 * serving a turn, and nothing a reader does consults a shared "applying" flag, because in-flight
 * inference already reads the collection captured when it was prepared.
 */
export function createApplyEngine({ directory, snapshot, deps }) {
  // A turn admitted after the idle check would be killed by the Hermes restart below, and its
  // mapping would be left pending with an unknown outcome. The flag closes that window from the
  // admission side: submission refuses while an apply is publishing and restarting.
  let applying = false
  return {
    isIdle: () => deps.isIdle(),
    isApplying: () => applying,
    async requestApply() {
      // A second apply would publish over the first and clear its admission window while that one
      // is still restarting the backend, re-admitting a prompt the restart would then kill.
      if (applying) return { ok: false, error: applyRunningError }
      applying = true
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
      } finally { applying = false }
    },
  }
}
