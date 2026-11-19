import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { dshSettingsSections, hasNonVolatileDshDrift, ownershipManifestName, prepareModelConfiguration,
  publishModelConfiguration } from './model-configuration.js'
import { clearPending, readPending, stageDshActivation } from './pending-holds.js'

/** Hash exact publication bytes and their targets, not a second model projection. */
export function publishedConfigurationIdentity(writes) {
  return createHash('sha256').update(JSON.stringify(writes.map(({ file, content }) => [file, content]))).digest('hex')
}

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

/** Publish once; only verified runtime activation earns release of its captured hold. */
export function createApplyEngine({ directory, snapshot, deps }) {
  let applying // completion signal, independent of the result of publication
  // Whoever holds `applying` names the copy a concurrent request refuses with, so an arriving
  // request describes the operation actually in flight rather than guessing.
  const claim = refusal => Object.assign(Promise.withResolvers(), { refusal })
  let activeWork = 0
  let piGeneration = 0
  let piPendingGeneration
  // The post-release verification has no caller to await it, so tests observe it through here.
  let verifyAfterRelease = Promise.resolve()
  // Every path that clears Pi's hold passes the same fence: current generation, no apply running.
  const spawnVerified = async generation => {
    if (applying || !piGeneration || generation !== piGeneration) return
    const verified = snapshot.current
    const result = await clearPending(directory, 'pi', piPendingGeneration)
    if (result.cleared && !applying && generation === piGeneration) {
      snapshot.activate('pi', verified)
      await deps.piSpawnVerified?.()
    }
  }
  /**
   * Verification counts as work: a second apply waits for it rather than racing it, and two
   * verification children never overlap. Queued behind the previous one so nothing is overwritten.
   * The caller has already taken the lease synchronously, so the refusal is not a microtask late.
   */
  const verifyReleased = (generation, route) => {
    const run = async () => {
      try { if (await deps.verifyPiSpawn?.(route)) await spawnVerified(generation) }
      finally { activeWork-- }
    }
    verifyAfterRelease = verifyAfterRelease.then(run, run)
    return verifyAfterRelease
  }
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
    get piGeneration() { return piGeneration },
    get verifyAfterRelease() { return verifyAfterRelease },
    piSpawnVerified: spawnVerified,
    async requestApply() {
      if (applying) return { ok: false, error: applying.refusal }
      if (activeWork) return { ok: false, error: busyError }
      applying = claim(applyRunningError)
      let committed = false
      // The live seam may have serialized dsh's own bytes before a later step failed: that is
      // written state the refusal must disclose, even though nothing here was published.
      let seamLanded = false
      let verifyGeneration, verifyRoute, thisGeneration
      try {
        if (!await deps.isIdle()) return { ok: false, error: busyError }
        // One capture for holds and generations: a re-read could observe an edit mid-apply and
        // decide on a state this apply never published against.
        const captured = await readPending(directory)
        const fresh = await (deps.prepare ?? prepareModelConfiguration)(directory)
        // Refused before publishing. A first publication has no live identity to check, so Setup must
        // publish it; an already-published configuration keeps this route as its recovery path.
        if (isFirstPublication(fresh)) return { ok: false, error: firstPublishError }
        // dsh's volatile namespaces can be written live through the Host's settings seam; a row-level
        // difference cannot, and then the whole plan publishes raw and waits for the next restart.
        // A raw publication this Host has not adopted yet owns that restart: a live edit would clear
        // the marker the owner is still waiting on, so dsh stays on the raw semantics until adoption.
        const sections = deps.liveDshApply === undefined || captured.dshActivation !== undefined
          ? undefined : liveDshSections(fresh)
        let dsh = 'pending-host-restart'
        if (sections !== undefined) {
          try {
            if (await deps.liveDshApply(sections, fresh) === 'applied') { dsh = 'applied'; seamLanded = true }
          } catch (error) {
            // A replace that already landed is a partial save, whatever failed after it.
            seamLanded = error.landed === true
            // The owner edited dsh settings concurrently, or the seam refused a foreign profile:
            // refused before anything is published.
            if (refused(error)) throw error
            // dsh may already have serialized its own bytes, which no rollback undoes (spec §4.6): the
            // hold stands, and this apply must neither rewrite its profile nor promise a restart.
            dsh = 'failed'
          }
        }
        // Once the seam has touched the profile, only the remaining writes publish raw: a plan that
        // still carried the dsh write would be refused as changed after preflight.
        const seamOwnsDsh = dsh !== 'pending-host-restart'
        await (deps.publish ?? publishModelConfiguration)(seamOwnsDsh
          ? { ...fresh, writes: fresh.writes.filter(write => write.file !== fresh.targets.dsh) } : fresh)
        committed = true
        // Only an untouched profile waits for a restart; a failed live write is no evidence of adoption.
        if (!seamOwnsDsh) await stageDshActivation(directory, captured.generations.dsh, publishedConfigurationIdentity(fresh.writes))
        // Gated on the hold alone: without one a live conversation clears natively, so a
        // verification child would be a wasted spawn.
        if (captured.holds.pi !== 'none') {
          verifyGeneration = captured.generations.pi
          // From the plan just published, not the pre-activation snapshot: a default change would
          // otherwise be verified against the model this apply replaced.
          verifyRoute = publishedPiDefault(fresh)
        }
        let hermes = 'failed'
        try {
          const result = await deps.restartHermesBackend(fresh.environments.hermes)
          if (result.ok) {
            const { cleared } = await clearPending(directory, 'hermes', captured.generations.hermes)
            hermes = cleared ? 'applied' : 'applied-hold-remains'
          }
        } catch { /* Failed activation keeps its hold; published Pi files remain usable. */ }
        snapshot.swap(fresh)
        if (hermes === 'applied') snapshot.activate('hermes', snapshot.current)
        // A live-applied dsh needs no restart, so its captured hold is its activation fence: cleared
        // only beside the activation, so no window exists where the old slice answers unheld.
        if (dsh === 'applied' && (await clearPending(directory, 'dsh', captured.generations.dsh)).cleared) {
          snapshot.activate('dsh', snapshot.current)
        }
        piPendingGeneration = captured.generations.pi
        piGeneration++
        thisGeneration = piGeneration
        return { ok: true, perRuntime: { hermes, pi: 'applied-at-next-spawn', dsh } }
      } catch (error) {
        const partial = committed || seamLanded
        return { ok: false, error: error.message, ...(partial ? { committed: true } : {}),
          // A refusal before any write is the seam's own answer, in its own words; the dashboard
          // renders it as a refusal rather than a generic failure. A partial save stays a failure.
          ...(!partial && refused(error) ? { refused: true } : {}) }
      } finally {
        applying.resolve()
        applying = undefined
        // Released before spawning: start() waits for this transaction, so spawning inside deadlocks.
        // This apply's own generation, not the disk one: spawnVerified compares in-host counters.
        if (verifyGeneration !== undefined && thisGeneration !== undefined) {
          const generation = thisGeneration
          const route = verifyRoute
          // Leased here, not inside the queued job: an apply issued next must refuse at once.
          activeWork++
          verifyReleased(generation, route).catch(() => {})
        }
      }
    },
  }
}

/**
 * The dsh sections this apply can write live, or undefined when it cannot: a row-level difference has
 * no live path, and unparsable before bytes are a defect state with no apply path at all.
 */
function liveDshSections(fresh) {
  try {
    return hasNonVolatileDshDrift(fresh) ? undefined : dshSettingsSections(fresh)
  } catch { return undefined }
}

/** The published plan's own Pi default entry, which is the claim this apply verifies. */
function publishedPiDefault(fresh) {
  const entry = fresh.entries?.pi?.find(entry => entry.id === fresh.registry?.defaults?.pi)
  return entry === undefined ? undefined : { model: entry.model, provider: entry.provider }
}
