import { randomBytes } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { startBackend, discoverBackend } from './backend.js'
import { createApplyEngine, liveRefusedCode, publishedConfigurationIdentity } from './apply-engine.js'
import { installProviderHostRoutes } from './local-provider-host.js'
import { createHermesLocalModels } from './hermes-local-models.js'
import { installDashboardService } from './dashboard-service.js'
import { connectGateway } from './gateway.js'
import { mountAgent } from './agent.js'
import { openMappings } from './mapping.js'
import { createRuntime } from './runtime.js'
import { installConversations } from './conversations.js'
import { shareBackend } from './shared-backend.js'
import { createPiRuntime, isInheritedPiWorkOnly } from './pi-runtime.js'
import { verifyPiSpawn } from './pi-verification.js'
import { openChangeStore } from './pi-changes-store.js'
import { createPiChanges } from './pi-changes-service.js'
import { createPiDeletion } from './pi-deletion.js'
import { prepareModelConfiguration, localNativeProvider } from './model-configuration.js'
import { localPickerEntry, ownedGroup, ownedGroupName, siwcName } from './local-model-capabilities.js'
import { CHAT_ROW } from './model-registry.js'
// The picker heads one group per connection; the harness still receives its native provider.
const grouped = (entry, native) => {
  const provider = ownedGroup(native, entry.model)
  const slash = entry.model.indexOf('/')
  return { ...entry, provider, nativeProvider: native, providerName: ownedGroupName(native, provider),
    ...(provider === native || slash < 1 ? {} : { displayName: entry.model.slice(slash + 1) }) }
}
import { createConfigurationSnapshot, allowedEfforts, needsManagedAuthentication } from './configuration-snapshot.js'
export { allowedEfforts, needsManagedAuthentication } from './configuration-snapshot.js'
import { openHostAdmissions } from './native-auth.js'
import { guardDshAdmission, installDshAuthentication, installDshHoldGate, installDshManagedKeys } from './dsh-auth.js'
import { registerHermesModelRoutes } from './hermes-model-routes.js'
import { hostModule } from './host-modules.js'
import { openStartupLock } from './startup-lock.js'
import { readPending, clearPending, admissionHoldMessage, raiseStartupDrift } from './pending-holds.js'
import { defaultModelRegistryDir, readinessOf, orUndefined, referencedChatgptProviders, foreignProfileRefusal,
  sameLocation } from './readiness.js'

export { startBackend } from './backend.js'
export const name = 'pshermes-hermes-adapter'
export const inject = ['sessions', 'sessionQuery', 'agents', 'storageDomain', 'llm',
  'pshermesSessions', 'sessionPersistence', 'workspaceRegistry', 'connection', 'sessionController', 'attachments',
  'sessionProjections']

/**
 * dsh's two volatile namespaces are settings rows, so a live Apply writes them through the Host's
 * settings service rather than its profile bytes. The service resolves only on a profile-backed
 * Host, so it is looked up per apply: a required inject would deadlock every other mount.
 */
export const liveDshSettingsApply = async (ctx, { providers, default: configured }, { plan, admitChatgpt, localDsh } = {}) => {
  // An unprojected namespace is not an empty one: the plan has no live path, so neither does this.
  if (providers === undefined || configured === undefined) return 'fallback'
  // The seam persists to the running profile's patch, so a plan aimed at another file would rewrite
  // a foreign profile's rows. Setup's own live-location check refuses that; this is the same test.
  const running = ctx.get?.('profileContext')?.patchPath
  if (running !== undefined && plan?.registry?.runtimes?.dsh?.configFile !== undefined
    && !sameLocation(plan.registry.runtimes.dsh.configFile, running)) {
    throw Object.assign(new Error(foreignProfileRefusal), { code: liveRefusedCode })
  }
  // Admission hooks install at boot only. A plan that introduces dsh's first ChatGPT model onto a
  // Host that never installed the gate cannot admit it live, so the honest answer is a restart.
  if (admitChatgpt === false || !isDeepStrictEqual(localDsh, plan?.localDsh)) return 'fallback'
  const settings = ctx.get('settings')
  if (settings === undefined) return 'fallback'
  // Both namespaces are read before either write: the SDK detects a conflict only against a
  // supplied revision, and a native edit between the two edits is exactly that case.
  const revisions = new Map((await settings.describe?.() ?? []).map(row => [row.ns, row.revision]))
  await settings.replace('llm-pi-ai', { providers }, revisions.get('llm-pi-ai'))
  try {
    await settings.replace('agent-default-model', configured, revisions.get('agent-default-model'))
    await verifyDshRegistration(ctx.get('llm'), providers)
  } catch (error) {
    // dsh has serialized the first namespace into its own profile: no rollback undoes that, so the
    // refusal still has to disclose written state.
    error.landed = true
    throw error
  }
  return 'applied'
}

/**
 * The routes dsh's registry actually serves after the seam write. A resolved replace proves the
 * write, not that dsh adopted it: llm-pi-ai catches a route conflict, logs it and keeps the previous
 * registration, so the registry itself has to read back. An empty model list is NOT proof of either
 * outcome -- dsh answers `[]` for a missing credential as readily as for a missing route -- so a
 * provider whose expected models cannot be enumerated is unverified, and unverified keeps the hold.
 */
async function verifyDshRegistration(llm, providers) {
  const registered = new Set((llm?.listProviders?.() ?? []).map(provider => provider.id))
  const missing = Object.keys(providers).filter(provider => !registered.has(provider))
  if (missing.length) throw new Error(`Model configuration: dsh registration is missing providers: ${missing.join(', ')}`)
  for (const [provider, body] of Object.entries(providers)) {
    const expected = (body.models ?? []).map(model => model.id)
    // Nothing to confirm: the plan projects the provider without models, so its presence is the claim.
    if (!expected.length) continue
    const listed = new Set((await llm.listModels(provider)).map(model => model.id))
    if (!listed.size) throw new Error(`Model configuration: dsh registration could not confirm models for ${provider}: ${expected.join(', ')}`)
    const lacking = expected.filter(id => !listed.has(id))
    if (lacking.length) throw new Error(`Model configuration: dsh registration is missing models for ${provider}: ${lacking.join(', ')}`)
  }
}

/** Keep the native dsh agent loop; managed ChatGPT adds admission guards only. */
export async function apply(ctx, initialConfig = {}) {
  // Resolved once, before anything acquires state on it: an empty value names nothing and a
  // relative one names a different directory per working directory, so neither may take the lock.
  const candidate = orUndefined(initialConfig.modelRegistryDir) ?? orUndefined(process.env.PSHERMES_MODEL_CONFIG_DIR)
  const registryDirectory = candidate ?? defaultModelRegistryDir()
  // One pshermes per configuration directory. A lock whose holder is gone is free,
  // so a crash, an aborted sign-in and a reboot all start the same way. A relative candidate is
  // never locked: readiness classifies it as a defect and the dashboard shows it.
  const startupLock = isAbsolute(registryDirectory) ? await openStartupLock(registryDirectory) : undefined
  // One pshermes per configuration directory, taken by the Host that loaded this plugin; the
  // launcher-nonce handover died with the CLI, so acquiring is the only path left.
  if (startupLock) {
    await startupLock.acquire()
    ctx.effect?.(() => () => startupLock.release(), 'pshermes-startup.lock')
  }
  // Classify before mounting: an unpublished environment must expose no inference at all.
  let prepared
  const readiness = await readinessOf({ modelRegistryDir: registryDirectory },
    { prepare: async directory => (prepared = await prepareModelConfiguration(directory)) })
  const ready = readiness.state === 'validation' ? { state: readiness.state, defect: readiness.defect } : { state: readiness.state }
  // The Host's own entry is what dsh modules resolve against, exactly as `host-modules.js` does;
  // the setup route's native schema preflight needs the same root.
  const dshEntry = process.argv[1]
  // F4: dsh's profile boot provides `profileContext` (`patchPath` = this profile's cordis.patch.yml)
  // before any entry mounts, so the first publish can compare against the profile actually running.
  // A Host not booted from a profile has no live identity to compare, so the check is skipped there.
  const liveLocations = { profilePatch: ctx.get?.('profileContext')?.patchPath }
  const localDsh = readiness.state === 'active' ? prepared?.localDsh : undefined
  const { localProviderDirectory } = initialConfig
  // Hermes has no per-child channel; its live listing is provider-scoped and verified once, then
  // shared by every owned view. The inference key is the same local key the projection publishes.
  const hermesLocal = createHermesLocalModels({ directory: localDsh?.directory,
    inferenceKey: localDsh?.inferenceKey, log: message => ctx.logger?.('pshermes')?.warn?.('%s', message) })
  if (localDsh && (localProviderDirectory !== localDsh.directory || (liveLocations.profilePatch
    && !sameLocation(liveLocations.profilePatch, prepared.targets.dsh)))) throw new Error('Local provider cutover requires its published Host profile')
  if (!localDsh && localProviderDirectory !== undefined) installProviderHostRoutes(ctx, localProviderDirectory)
  if (readiness.state !== 'active' && readiness.state !== 'stale') {
    // Sign-in and initialization start here, so the dashboard is the one service
    // that exists before a configuration is applied; model routes and admissions wait for it.
    installDashboardService(ctx, { directory: registryDirectory, ready, dshEntry, liveLocations, localProviderDirectory })
    return
  }
  // Native drift is a Host-wide fact, and its persisted hold is what refuses work until an apply.
  if (readiness.state === 'stale') await raiseStartupDrift(registryDirectory)
  const pendingHold = harness => readPending(registryDirectory).then(p => admissionHoldMessage(p.holds, harness))
  // Declared before any listener consults it: a stream or apply arriving mid-mount must read
  // `undefined` (no lease yet), not hit an uninitialized binding. Assigned where the engine mounts.
  let applyEngine
  // Every admission shares one gate, dsh's included: an apply in flight refuses new work instead of
  // letting it read the slice it is about to replace. Resolved late, because the engine needs the
  // snapshot and the snapshot needs this mount.
  const holdGate = async harness => {
    if (applyEngine?.admissionHold) return applyEngine.admissionHold
    const hold = await pendingHold(harness)
    return applyEngine?.admissionHold ?? hold
  }
  let authority
  const dshActivation = (await readPending(registryDirectory)).dshActivation
  let dshActivationVerified = false
  const central = prepared
  const snapshot = createConfigurationSnapshot(central)
  // These on-disk bytes also produced the snapshot's construction-frozen dsh model list.
  dshActivationVerified = dshActivation !== undefined && dshActivation.fingerprint === publishedConfigurationIdentity(
    central.writes.map(({ file, before }) => ({ file, content: before })))
  let dshGated = false
  // Publication alone does not change the active slice — adoption happens at activate() — so dsh's
  // own credential answers come from the slice it actually activated, not from the latest publish.
  const dshEnvironment = () => snapshot.activeFor('dsh').dshEnvironment
  // Only a plan whose projected entries reference the managed provider needs an authority: a
  // registered-but-unreferenced ChatGPT provider would otherwise open admissions and, while signed
  // out, throw here before the dashboard could mount.
  if (referencedChatgptProviders(central).length) {
    authority = await openHostAdmissions(registryDirectory)
    const models = () => snapshot.activeFor('dsh').chatgptModelsForDsh
    if (models().length) {
      const { isAgentLoopRequest } = await hostModule('@deepseek-ai/dsh-llm')
      const dshMappings = await openMappings(ctx, 'dsh')
      ctx.effect(() => () => dshMappings.close(), 'pshermes-dsh.mapping')
      // A hold refuses streams, not credential resolution, so a stale mount must not be able to
      // answer an unadopted key through the override: no projection means no central answer.
      installDshAuthentication(ctx, { authority, models, isAgentLoopRequest, holdGate, mappings: dshMappings,
        environments: readiness.state === 'active' ? dshEnvironment : undefined,
        // Resolved per stream: the engine mounts after this install.
        applyEngine: () => applyEngine })
      ctx.effect(() => guardDshAdmission(ctx, authority, dshMappings), 'pshermes-dsh.admission')
      dshGated = true
    }
  }
  // An API-key route needs no authority, but its key still has to come from the central .env when
  // dsh was started without it, so the resolve override installs on its own here. A stale mount is
  // mid-drift and its hold refuses every turn, so only the verified generation gets the override.
  const dshKeysProjected = Object.keys(snapshot.activeFor('dsh').dshEnvironment).length > 0
  if (!dshGated && readiness.state === 'active' && dshKeysProjected) installDshManagedKeys(ctx, { environments: dshEnvironment })
  // An install with no managed credential has no authority hook, so its holds need their own listener.
  if (!dshGated) installDshHoldGate(ctx, holdGate, () => applyEngine)
  if (localDsh) await installProviderHostRoutes(ctx, localDsh.directory, localDsh, dshEntry)
  const piConfig = initialConfig.pi
  const config = { ...initialConfig, get pi() {
    const current = snapshot.current
    return { ...piConfig, environment: { ...current.unsetEnv, ...current.piEnvironment }, agentDir: current.piAgentDir,
      // The loopback route is the provider declaration's fact, not any model's.
      localModels: current.local,
      centralAuthentication: false,
      centralAuthenticationProvider: current.centralAuthenticationProvider }
  } }
  await registerHermesModelRoutes(ctx, { modelRoutes: config.modelRoutes })
  const mappings = await openMappings(ctx)
  ctx.effect(() => () => mappings.close(), 'pshermes-hermes.mapping')
  const piMappings = await openMappings(ctx, 'pi')
  ctx.effect(() => () => piMappings.close(), 'pshermes-pi.mapping')
  let hermesEnvironment = { ...snapshot.current.unsetEnv, ...snapshot.current.hermesEnvironment }
  const backend = shareBackend((...args) => startBackend(...args, hermesEnvironment), discoverBackend)
  ctx.effect(() => () => backend.dispose(), 'pshermes-hermes.shared-backend')
  const pendingChildren = new Map()
  const restartHermesBackend = async freshEnvironment => {
    hermesEnvironment = { ...snapshot.current.unsetEnv, ...freshEnvironment }
    try {
      const started = await backend.restart(config.hermesBinary ?? process.env.PSHERMES_HERMES_BIN,
        randomBytes(24).toString('hex'), ctx.logger('pshermes'))
      const gateway = await connectGateway(started)
      gateway.close()
      return { ok: true }
    } catch (error) { return { ok: false, detail: error.message } }
  }
  // Snapshot before exposing apply or mounting either harness; a remount is not a new Host lifetime.
  const pendingAtStartup = table => new Set(table.entries().filter(([, row]) => row.pending).map(([id]) => id))
  const inheritedHermes = pendingAtStartup(mappings)
  const inheritedPi = new Map(Array.from(pendingAtStartup(piMappings), id => [id, () => false]))
  applyEngine = createApplyEngine({ directory: registryDirectory, snapshot,
    deps: { liveDshApply: (sections, plan) => liveDshSettingsApply(ctx, sections, { plan, localDsh,
      // Admission hooks install at boot only; a Host that booted without any managed dsh model has
      // no gate, and nothing here may fabricate one mid-apply.
      admitChatgpt: dshGated || !(plan?.entries?.dsh ?? []).some(needsManagedAuthentication) }),
    restartHermesBackend, verifyPiSpawn: route => {
      // The route is the plan this apply published, supplied by the engine: reading the snapshot
      // here would verify a default the apply just replaced.
      if (!route) return false
      // The same installation resolution a real Pi conversation child uses, so an install whose
      // only valid Pi lives at an explicit cliPath verifies instead of failing.
      return verifyPiSpawn({ cwd: config.cwd ?? process.cwd(), modelRoute: route,
        environment: { ...snapshot.current.unsetEnv, ...snapshot.current.piEnvironment },
        agentDir: snapshot.current.piAgentDir, cliPath: config.pi?.cliPath, managedRoot: config.pi?.managedRoot })
    }, isIdle: async () => {
      const agents = ctx.get('agents')
      if (typeof agents?.list !== 'function' || !agents.list().every(agent => agent.status === 'idle')) return false
      // A lost adapter promise (or a disposed view) does not establish native settlement.
      try {
        return !mappings.entries().some(([id, row]) => row.pending && !inheritedHermes.has(id))
          && !piMappings.entries().some(([id, row]) => row.pending && !isInheritedPiWorkOnly(id, row, inheritedPi, pendingChildren))
      } catch { return false }
    } } })
  ctx.provide('pshermesApplyEngine', applyEngine)
  installDashboardService(ctx, { directory: registryDirectory, applyEngine, ready, dshEntry, liveLocations, localProviderDirectory: config.localProviderDirectory })
  // The managed route uses a native provider row in the user's own home and ambient environment.
  const deps = { startBackend: backend.start, discoverBackend: backend.start, connectGateway, mappings, holdGate, applyEngine, inheritedPending: inheritedHermes }
  const handles = new Map()
  const mount = async options => {
    const route = options.modelRoute ? options.modelRoute : snapshot.activeFor('hermes').defaultEntryFor('hermes')
    const selected = snapshot.activeFor('hermes').entriesFor('hermes')?.find(entry =>
      entry.provider === route?.provider && entry.model === route?.model)
    // Only a managed ChatGPT route may depend on the central registration: an API-key session
    // must keep working when that registration is missing or revoked.
    // The managed credential follows the route: a conversation that switches to an API-key
    // provider must stop depending on the ChatGPT admission gate.
    const authenticationDeps = { ...deps, nativeSkillResolution: true, authentication: authority,
      managedAuthentication: route => snapshot.activeFor('hermes').needsAuthentication(route?.provider, route?.model, 'hermes') }
    const handle = await mountAgent(ctx, { ...options, efforts: allowedEfforts(selected, 'hermes') }, authenticationDeps)
    handles.set(options.sessionId, handle)
    return handle
  }
  // A conversation is mounted only when this row names one. The plugin creates no permanent
  // seat, so nothing is pinned to a session id or to a working directory.
  if (typeof config.sessionId === 'string' && config.sessionId) {
    // A conversation that already has a durable mapping keeps its original route: only a fresh
    // one follows the current registry default, so changing that default does not re-point it.
    const storedSeat = [...mappings.views()].find(([id]) => id === config.sessionId)?.[1]
    // An explicit route on the plugin row wins, then the conversation's own durable mapping,
    // then the registry default; with none of those it keeps whatever Hermes defaults to.
    const seat = config.modelRoute ?? storedSeat?.modelRoute
      ?? snapshot.activeFor('hermes').defaultEntryFor('hermes')
    const handle = await mount({ ...config, modelRoute: seat })
    // Direct mounts need the same durable ownership row as published conversations for recovery.
    if (!storedSeat) await mappings.rememberView(config.sessionId, { cwd: handle.agent.session.header.cwd,
      ...(seat ? { modelRoute: seat } : {}) })
  }
  // Which model a new manual conversation starts on is the registry's decision, and the provider
  // travels with it: the same wire model can be reachable through more than one provider.
  await installConversations(ctx, config, { mappings, mount, holdGate, getCatalog: () => snapshot.activeFor('hermes').catalogFor('hermes'),
    isLocal: () => snapshot.activeFor('hermes').local,
    // The Hermes picker serves a provider-scoped live catalog: every owned view shares it, and
    // merged rows reuse the applied local entry's native provider (custom:<namespace>), never a
    // bare registry id. An unverified listing leaves the applied rows unchanged.
    async getSessionCatalog(_id, refresh) {
      const catalog = snapshot.activeFor('hermes').catalogFor('hermes')
      const ids = await hermesLocal.read(refresh)
      if (ids === undefined) return catalog
      const namespace = snapshot.activeFor('hermes').entriesFor('hermes')
        ?.find(entry => entry.providerId === 'pshermes')?.provider
        ?? (snapshot.activeFor('hermes').local ? localNativeProvider('hermes') : undefined)
      if (!namespace) return catalog
      const applied = new Map(catalog.filter(entry => entry.provider === namespace).map(entry => [entry.model, entry]))
      return [...catalog.filter(entry => entry.provider !== namespace),
        ...ids.map(row => {
          const model = row.id ?? row
          // Hermes speaks one protocol per provider row; a connection's Chat Completions models
          // are sent through the companion row, never through the Responses default.
          const native = siwcName(model) ? namespace : namespace + CHAT_ROW
          return grouped(localPickerEntry(row, applied.get(model) ?? { model, provider: namespace, reasoning: { efforts: [] } }), native)
        })]
    },
    getDefaultEntry: () => snapshot.activeFor('hermes').defaultEntryFor('hermes'),
    readSettings: id => ctx.sessions.get(id) ? handles.get(id)?.readSettings() : undefined,
    setReasoning: (id, effort, levels) => ctx.sessions.get(id) ? handles.get(id)?.setReasoning(effort, levels) : undefined,
    setModel: (id, selection) => ctx.sessions.get(id) ? handles.get(id)?.setModel(selection) : undefined,
    discard: id => ctx.sessions.get(id) ? handles.get(id)?.discard?.() : undefined,
    compact: id => ctx.sessions.get(id) ? handles.get(id)?.compact?.() : undefined,
  })
  const changeStore = await openChangeStore(ctx)
  ctx.effect(() => () => changeStore.close(), 'pshermes-pi.changes')
  const changes = createPiChanges({ store: changeStore,
    native: ctx.get('pshermesNativeChanges') ?? { summary: () => undefined, diff: async () => undefined },
    log: message => ctx.logger?.('pshermes')?.warn?.('%s', message) })
  // The official observer is isolated by the layer patch; root stays free for us.
  if (ctx.get('workspaceChanges') === undefined) ctx.provide('workspaceChanges', changes)
  const piHandles = new Map()
  const pi = await installConversations(ctx, config, { harness: 'pi', mappings: piMappings, holdGate,
    isLocal: () => snapshot.activeFor('pi').local,
    getCatalog: () => snapshot.activeFor('pi').catalogFor('pi'),
    async getSessionCatalog(id, refresh) {
      const ids = ctx.sessions.get(id) ? await piHandles.get(id)?.readLocalModels(refresh) : undefined
      const catalog = snapshot.activeFor('pi').catalogFor('pi')
      if (!ids) return catalog.map(entry => entry.provider === 'pshermes' ? grouped(localPickerEntry(entry.model, entry), 'pshermes') : entry)
      const local = new Map(catalog.filter(entry => entry.provider === 'pshermes').map(entry => [entry.model, entry]))
      return [...catalog.filter(entry => entry.provider !== 'pshermes'), ...ids.map(row => {
        const model = row.id ?? row
        return grouped(localPickerEntry(row, local.get(model) ?? { model, provider: 'pshermes', reasoning: { efforts: [{ id: 'off', name: 'Off' }] } }), 'pshermes')
      })]
    },
    getDefaultEntry: () => snapshot.activeFor('pi').defaultEntryFor('pi'),
    mount: async options => {
      const selected = snapshot.activeFor('pi').entriesFor('pi')?.find(entry => entry.model === options.modelRoute?.model
        && entry.provider === options.modelRoute?.provider)
      const piOptions = { ...options, efforts: allowedEfforts(selected, 'pi'),
        get pi() { return config.pi },
      }
      const handle = await mountAgent(ctx, piOptions,
        { mappings: piMappings, createRuntime: createPiRuntime, lazyStart: true, label: 'Pi', changes, holdGate, applyEngine, pendingChildren, inheritedPending: inheritedPi,
          piSpawnGeneration: () => applyEngine?.piGeneration, piSpawnVerified: generation => applyEngine?.piSpawnVerified(generation) })
      piHandles.set(options.sessionId, handle)
      return handle
    },
    readSettings: id => ctx.sessions.get(id) ? piHandles.get(id)?.readSettings() : undefined,
    setReasoning: (id, effort, levels) => ctx.sessions.get(id) ? piHandles.get(id)?.setReasoning(effort, levels) : undefined,
    setModel: (id, selection) => ctx.sessions.get(id) ? piHandles.get(id)?.setModel(selection) : undefined,
    discard: id => ctx.sessions.get(id) ? piHandles.get(id)?.discard?.() : undefined,
    compact: id => ctx.sessions.get(id) ? piHandles.get(id)?.compact?.() : undefined,
    respondUI: async (id, input) => {
      const handle = ctx.sessions.get(id) && piHandles.get(id)
      if (!handle) return false
      await handle.respondUI(input)
      return true
    },
  })
  ctx.provide('pshermesSessionDeletion', createPiDeletion(ctx, {
    mappings: piMappings, handles: piHandles, release: id => pi.release(id), changes: changeStore,
  }))
  if (dshActivationVerified) {
    // Installation succeeded; a later edit still wins inside the serialized conditional clear.
    try { await clearPending(registryDirectory, 'dsh', dshActivation.generation) }
    catch { throw new Error('Model configuration: pending: could not clear dsh activation') }
  }
}

/**
 * The seat is a Hermes conversation too, so it pins the registry default rather than following
 * whatever the user's own Hermes config defaults to.
 */
export const seatRoute = selected => selected === undefined ? undefined
  : { model: selected.model, provider: selected.provider }

/** Historical agentless fixtures/tests only; the installed entry uses mountAgent. */
export function install(ctx, config, deps) {
  if (typeof config.sessionId !== 'string' || !config.sessionId) throw new Error('Hermes config.sessionId is required')
  let runtime
  ctx.effect(() => () => runtime?.dispose(), 'pshermes-hermes-adapter.backend')
  ctx.on('pshermes/prompt', async attempt => {
    if (attempt.sessionId !== config.sessionId) return
    if (ctx.agents.get(config.sessionId)) throw new Error('Hermes target unexpectedly has a native Agent')
    const session = ctx.sessions.get(config.sessionId)
    if (!session) throw new Error('Hermes session is not live')
    const subject = { id: session.id, session }
    runtime ??= createRuntime(ctx, config, deps, frame => ctx.emit(subject, 'agent/assistant-stream', { agent: subject, frame }))
    await runtime.submit(attempt.request)
    attempt.handled = true
    attempt.result = { accepted: true }
  })
}
