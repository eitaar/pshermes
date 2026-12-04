import { randomBytes } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { startBackend, discoverBackend } from './backend.js'
import { createApplyEngine } from './apply-engine.js'
import { installProviderHostRoutes } from './local-provider-host.js'
import { installLocalProvider } from './local-provider.js'
import { createHermesLocalModels } from './hermes-local-models.js'
import { installDashboardService } from './dashboard-service.js'
import { connectGateway } from './gateway.js'
import { mountAgent } from './agent.js'
import { openMappings } from './mapping.js'
import { createRuntime } from './runtime.js'
import { installConversations } from './conversations.js'
import { shareBackend } from './shared-backend.js'
import { createPiRuntime, isInheritedPiWorkOnly } from './pi-runtime.js'
import { prepareModelConfiguration, localNativeProvider } from './model-configuration.js'
import { dshDefaultRoute, repairProfilePatch, seedDshDefault } from './dsh-default.js'
import { localPickerEntry, ownedGroup, ownedGroupName, isPlanModel } from '@pshermes/provider/local-model-capabilities'
import { CHAT_ROW } from './model-registry.js'
// The picker heads one group per connection; the harness still receives its native provider.
export const grouped = (entry, native) => {
  const provider = ownedGroup(native, entry.model, entry.siwc === true || isPlanModel(entry.model))
  const slash = entry.model.indexOf('/')
  return { ...entry, provider, nativeProvider: native, providerName: ownedGroupName(native, provider),
    ...(provider === native || slash < 1 ? {} : { displayName: entry.model.slice(slash + 1) }) }
}
import { createConfigurationSnapshot, allowedEfforts } from './configuration-snapshot.js'
export { allowedEfforts } from './configuration-snapshot.js'
import { installDshManagedKeys } from './dsh-auth.js'
import { registerHermesModelRoutes } from './hermes-model-routes.js'
import { openStartupLock } from './startup-lock.js'
import { defaultModelRegistryDir, readinessOf, orUndefined } from './readiness.js'

export { startBackend } from './backend.js'
export const name = 'pshermes-hermes-adapter'
/** How long after the mount dsh's own editor is asked for the default-model seed. */
export const dshSeedDelayMs = 1500
export const inject = ['sessions', 'sessionQuery', 'agents', 'storageDomain', 'llm',
  'pshermesSessions', 'sessionPersistence', 'workspaceRegistry', 'connection', 'sessionController', 'attachments',
  'sessionProjections']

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
  // dsh owns its default after the first seed: an existing override is the owner's choice, so the
  // seed runs once and `apply` never writes that row again.
  if (prepared !== undefined && (readiness.state === 'active' || readiness.state === 'stale')) {
    const route = dshDefaultRoute({ registry: prepared.registry, entries: prepared.entries.dsh,
      defaultId: prepared.savedDefaults?.dsh ?? prepared.registry.defaults.dsh })
    try {
      // Not awaited: dsh's own configuration editor waits for the profile to settle, so a mount that
      // awaited it never finished (measured: port bound, no URL, no error, no pending I/O).
      // shortcut: a fixed post-mount delay, revisit if dsh exposes a ready event.
      const seed = setTimeout(() => {
        seedDshDefault({ editor: ctx.get?.('configEditor'), route }).then(result => {
          if (result === 'seeded') ctx.logger?.('pshermes')?.info?.('%s', 'seeded the dsh default model')
        }, error => {
          // A Host without a writable profile still starts: the owner picks a model in the picker.
          ctx.logger?.('pshermes')?.warn?.('dsh default seed skipped: %s', error?.message ?? 'unknown')
        })
      }, dshSeedDelayMs)
      seed.unref?.()
      ctx.effect?.(() => () => clearTimeout(seed), 'pshermes-dsh-default.seed')
    } catch (error) {
      ctx.logger?.('pshermes')?.warn?.('dsh default seed skipped: %s', error?.message ?? 'unknown')
    }
  }
  // The Host's own entry is what dsh modules resolve against, exactly as `host-modules.js` does;
  // the setup route's native schema preflight needs the same root.
  const dshEntry = process.argv[1]
  // F4: dsh's profile boot provides `profileContext` (`patchPath` = this profile's cordis.patch.yml)
  // before any entry mounts; a Host not booted from a profile has no live identity and skips this.
  const liveLocations = { profilePatch: ctx.get?.('profileContext')?.patchPath }
  // Once: a profile written by an older release still carries the retired bridge rows and the
  // isolate key, which would leave dsh without its default service now that the modules are gone.
  if (liveLocations.profilePatch !== undefined) {
    try {
      const retired = await repairProfilePatch({ patchPath: liveLocations.profilePatch })
      if (retired.length) ctx.logger?.('pshermes')?.info?.('%s', `retired ${[...new Set(retired)].join(', ')} from the dsh profile`)
    } catch (error) {
      // A profile this Host cannot write stays as the owner wrote it: nothing is removed halfway.
      ctx.logger?.('pshermes')?.warn?.('dsh profile repair skipped: %s', error?.message ?? 'unknown')
    }
  }
  const localDsh = readiness.state === 'active' ? prepared?.localDsh : undefined
  // The shipped bundle row carries no configuration, and this release no longer writes one into it,
  // so an unset value means "the loopback this registry declares" rather than "the cutover failed".
  const { localProviderDirectory: configuredProviderDirectory } = initialConfig
  const localProviderDirectory = configuredProviderDirectory ?? localDsh?.directory
  // The Host serves that loopback itself, so a fresh profile needs no second terminal.
  const localProvider = await installLocalProvider(ctx, { plan: prepared, external: configuredProviderDirectory })
  // Hermes has no per-child channel; its live listing is provider-scoped and verified once, then
  // shared by every owned view. The inference key is the same local key the projection publishes.
  const hermesLocal = createHermesLocalModels({ directory: localDsh?.directory,
    inferenceKey: localDsh?.inferenceKey, log: message => ctx.logger?.('pshermes')?.warn?.('%s', message) })
  // dsh's profile patch is no longer a projection target, so the cutover only checks that the
  // loopback this Host serves is the one the registry declares.
  if (localDsh && configuredProviderDirectory !== undefined && configuredProviderDirectory !== localDsh.directory) {
    throw new Error('Local provider cutover requires its published Host profile')
  }
  if (!localDsh && localProviderDirectory !== undefined) installProviderHostRoutes(ctx, localProviderDirectory)
  if (readiness.state !== 'active' && readiness.state !== 'stale') {
    // Sign-in and initialization start here, so the dashboard is the one service
    // that exists before a configuration is applied; model routes and admissions wait for it.
    installDashboardService(ctx, { directory: registryDirectory, ready, liveLocations, localProviderDirectory, localProvider })
    return
  }
  // Declared before any listener consults it: a stream or apply arriving mid-mount must read
  // `undefined` (no lease yet), not hit an uninitialized binding. Assigned where the engine mounts.
  let applyEngine
  const central = prepared
  const snapshot = createConfigurationSnapshot(central)
  // A harness never talks to a managed provider itself, so the only secret dsh is answered is the
  // loopback's inference key; an API-key mount still needs it because dsh cannot see generated/dsh.env.
  // Read through the gate so a swapped slice answers for the configuration actually in force.
  const dshEnvironment = () => snapshot.current.dshEnvironment
  const dshKeysProjected = Object.keys(snapshot.current.dshEnvironment).length > 0
  if (readiness.state === 'active' && dshKeysProjected) installDshManagedKeys(ctx, { environments: dshEnvironment })
  if (localDsh) await installProviderHostRoutes(ctx, localDsh.directory, localDsh, dshEntry)
  const piConfig = initialConfig.pi
  const config = { ...initialConfig, get pi() {
    const current = snapshot.current
    return { ...piConfig, environment: { ...current.unsetEnv, ...current.piEnvironment }, agentDir: current.piAgentDir,
      // The loopback route is the provider declaration's fact, not any model's.
      localModels: current.local }
  } }
  await registerHermesModelRoutes(ctx, { modelRoutes: config.modelRoutes })
  const mappings = await openMappings(ctx)
  ctx.effect(() => () => mappings.close(), 'pshermes-hermes.mapping')
  const piMappings = await openMappings(ctx, 'pi')
  ctx.effect(() => () => piMappings.close(), 'pshermes-pi.mapping')
  // The backend must read the home the projection wrote: an operator's differing HERMES_HOME would
  // leave Hermes loading a file pshermes never wrote, which surfaces as "Unknown provider" on the
  // first model change instead of as a publish error.
  let hermesEnvironment = { ...snapshot.current.unsetEnv, ...snapshot.current.hermesEnvironment }
  if (snapshot.current.hermesAgentDir !== undefined) hermesEnvironment.HERMES_HOME = snapshot.current.hermesAgentDir
  const backend = shareBackend((...args) => startBackend(...args, hermesEnvironment), discoverBackend)
  ctx.effect(() => () => backend.dispose(), 'pshermes-hermes.shared-backend')
  const pendingChildren = new Map()
  const restartHermesBackend = async freshEnvironment => {
    hermesEnvironment = { ...snapshot.current.unsetEnv, ...freshEnvironment }
    if (snapshot.current.hermesAgentDir !== undefined) hermesEnvironment.HERMES_HOME = snapshot.current.hermesAgentDir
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
    deps: { restartHermesBackend, isIdle: async () => {
      const agents = ctx.get('agents')
      if (typeof agents?.list !== 'function' || !agents.list().every(agent => agent.status === 'idle')) return false
      // A lost adapter promise (or a disposed view) does not establish native settlement.
      try {
        return !mappings.entries().some(([id, row]) => row.pending && !inheritedHermes.has(id))
          && !piMappings.entries().some(([id, row]) => row.pending && !isInheritedPiWorkOnly(id, row, inheritedPi, pendingChildren))
      } catch { return false }
    } } })
  ctx.provide('pshermesApplyEngine', applyEngine)
  installDashboardService(ctx, { directory: registryDirectory, applyEngine, ready, liveLocations, localProviderDirectory, localProvider })
  // The managed route uses a native provider row in the user's own home and ambient environment.
  const deps = { startBackend: backend.start, discoverBackend: backend.start, connectGateway, mappings, applyEngine, inheritedPending: inheritedHermes }
  const handles = new Map()
  const mount = async options => {
    const stored = options.modelRoute ? options.modelRoute : snapshot.current.defaultEntryFor('hermes')
    // A stored route can still name the provider its model was declared on, which a loopback
    // install cannot start; there the harness always talks to its one native row. An absent route
    // still resolves inside the runtime, so the caller's value is passed through unchanged.
    const localRow = localNativeProvider('hermes')
    // A route that already names one of this install's own rows is the row Hermes resumed on, so it
    // is kept: rewriting the Chat Completions companion to the Responses row would make
    // `verifyModel` reject the resumed session and refuse every later prompt.
    const route = options.modelRoute && snapshot.current.local
      && options.modelRoute.provider !== localRow && options.modelRoute.provider !== localRow + CHAT_ROW
      ? { ...options.modelRoute, provider: localRow }
      : options.modelRoute
    // A loopback install names its own row on the route while the registry still names the
    // provider each model was declared on, so only the model identifies the entry there.
    const selected = snapshot.current.entriesFor('hermes')?.find(entry => entry.model === stored?.model
      && (snapshot.current.local || entry.provider === stored?.provider))
    // Only a managed ChatGPT route may depend on the central registration: an API-key session
    // must keep working when that registration is missing or revoked.
    // The managed credential follows the route: a conversation that switches to an API-key
    // provider must stop depending on the ChatGPT admission gate.
    const authenticationDeps = { ...deps, nativeSkillResolution: true, nativeProviderFor,
      effortsFor: model => allowedEfforts(snapshot.current.entriesFor('hermes')?.find(entry => entry.model === model), 'hermes') }
    const handle = await mountAgent(ctx, { ...options, modelRoute: route, efforts: allowedEfforts(selected, 'hermes') }, authenticationDeps)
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
      ?? snapshot.current.defaultEntryFor('hermes')
    const handle = await mount({ ...config, modelRoute: seat })
    // Direct mounts need the same durable ownership row as published conversations for recovery.
    if (!storedSeat) await mappings.rememberView(config.sessionId, { cwd: handle.agent.session.header.cwd,
      ...(seat ? { modelRoute: seat } : {}) })
  }
  // Which model a new manual conversation starts on is the registry's decision, and the provider
  // travels with it: the same wire model can be reachable through more than one provider.
  // Hermes speaks one protocol per provider row, so the row follows what the model advertises: a
  // Chat-Completions-only model goes through the companion row, and an unverified listing falls back
  // to the SIWC test it always used. The picker and the create route share this rule, or a
  // conversation would start on a row whose protocol the model does not speak.
  const hermesNamespace = () => snapshot.current.entriesFor('hermes')
    ?.find(entry => entry.providerId === 'pshermes')?.provider
    ?? (snapshot.current.local ? localNativeProvider('hermes') : undefined)
  const hermesNativeRow = (model, row) => {
    const chatOnly = Array.isArray(row?.endpoints) ? !row.endpoints.includes('/v1/responses')
      : !(row?.siwc === true || isPlanModel(model))
    return chatOnly ? hermesNamespace() + CHAT_ROW : hermesNamespace()
  }
  // Hoisted: the configured-session mount above can run before this line during apply().
  async function nativeProviderFor(model) {
    // Fresh after a Host start nothing is verified yet, and a guess here is what decides where the
    // first prompt goes; ask once, and fall back to the published Responses row if even that fails.
    const rows = await hermesLocal.read(true) ?? await hermesLocal.read(false)
    const row = rows?.find(entry => (entry.id ?? entry) === model)
    return row === undefined ? hermesNamespace() : hermesNativeRow(model, row)
  }
  await installConversations(ctx, config, { mappings, mount, getCatalog: () => snapshot.current.catalogFor('hermes'),
    isLocal: () => snapshot.current.local, nativeProviderFor,
    // The Hermes picker serves a provider-scoped live catalog: every owned view shares it, and
    // merged rows reuse the applied local entry's native provider (custom:<namespace>), never a
    // bare registry id. An unverified listing leaves the applied rows unchanged.
    async getSessionCatalog(_id, refresh) {
      const catalog = snapshot.current.catalogFor('hermes')
      const ids = await hermesLocal.read(refresh)
      if (ids === undefined) return catalog
      const namespace = hermesNamespace()
      if (!namespace) return catalog
      const applied = new Map(catalog.filter(entry => entry.provider === namespace).map(entry => [entry.model, entry]))
      return [...catalog.filter(entry => entry.provider !== namespace),
        ...ids.map(row => {
          const model = row.id ?? row
          return grouped(localPickerEntry(row, applied.get(model) ?? { model, provider: namespace, reasoning: { efforts: [] } }),
            hermesNativeRow(model, row))
        })]
    },
    getDefaultEntry: () => snapshot.current.defaultEntryFor('hermes'),
    readSettings: id => ctx.sessions.get(id) ? handles.get(id)?.readSettings() : undefined,
    setReasoning: (id, effort, levels) => ctx.sessions.get(id) ? handles.get(id)?.setReasoning(effort, levels) : undefined,
    setModel: (id, selection) => ctx.sessions.get(id) ? handles.get(id)?.setModel(selection) : undefined,
    // A model or effort changed through this harness endpoint moved no dsh selection, so dsh would
    // keep reporting the previous model; the endpoint records what it actually applied.
    recordSelection: (id, selection) => ctx.sessions.get(id) ? handles.get(id)?.recordSelection(selection) : undefined,
    discard: id => ctx.sessions.get(id) ? handles.get(id)?.discard?.() : undefined,
    compact: id => ctx.sessions.get(id) ? handles.get(id)?.compact?.() : undefined,
  })
  const piHandles = new Map()
  await installConversations(ctx, config, { harness: 'pi', mappings: piMappings,
    isLocal: () => snapshot.current.local,
    getCatalog: () => snapshot.current.catalogFor('pi'),
    async getSessionCatalog(id, refresh) {
      const ids = ctx.sessions.get(id) ? await piHandles.get(id)?.readLocalModels(refresh) : undefined
      const catalog = snapshot.current.catalogFor('pi')
      if (!ids) return catalog.map(entry => entry.provider === 'pshermes' ? grouped(localPickerEntry(entry.model, entry), 'pshermes') : entry)
      const local = new Map(catalog.filter(entry => entry.provider === 'pshermes').map(entry => [entry.model, entry]))
      return [...catalog.filter(entry => entry.provider !== 'pshermes'), ...ids.map(row => {
        const model = row.id ?? row
        return grouped(localPickerEntry(row, local.get(model) ?? { model, provider: 'pshermes', reasoning: { efforts: [{ id: 'off', name: 'Off' }] } }), 'pshermes')
      })]
    },
    getDefaultEntry: () => snapshot.current.defaultEntryFor('pi'),
    mount: async options => {
      // The same repair as Hermes: a persisted route from before the loopback cutover names the
      // upstream provider, and Pi would be launched with a provider it cannot resolve.
      const route = snapshot.current.local && options.modelRoute
        ? { ...options.modelRoute, provider: localNativeProvider('pi') }
        : options.modelRoute
      const selected = snapshot.current.entriesFor('pi')?.find(entry => entry.model === route?.model
        && (snapshot.current.local || entry.provider === route?.provider))
      const piOptions = { ...options, modelRoute: route, efforts: allowedEfforts(selected, 'pi'),
        // Declared capabilities travel to the child with every catalog read: its own rows name only
        // the default model, so nothing else can tell it what a declared model accepts.
        get pi() {
          const capabilities = Object.fromEntries((snapshot.current.entriesFor('pi') ?? [])
            .filter(entry => entry.capabilities !== undefined)
            .map(entry => [entry.model, entry.capabilities]))
          return { ...config.pi, ...(Object.keys(capabilities).length ? { capabilities } : {}) }
        },
      }
      const handle = await mountAgent(ctx, piOptions,
        { mappings: piMappings, createRuntime: createPiRuntime, lazyStart: true, label: 'Pi', applyEngine, pendingChildren, inheritedPending: inheritedPi,
          effortsFor: model => allowedEfforts(snapshot.current.entriesFor('pi')?.find(entry => entry.model === model), 'pi') })
      piHandles.set(options.sessionId, handle)
      return handle
    },
    readSettings: id => ctx.sessions.get(id) ? piHandles.get(id)?.readSettings() : undefined,
    setReasoning: (id, effort, levels) => ctx.sessions.get(id) ? piHandles.get(id)?.setReasoning(effort, levels) : undefined,
    setModel: (id, selection) => ctx.sessions.get(id) ? piHandles.get(id)?.setModel(selection) : undefined,
    recordSelection: (id, selection) => ctx.sessions.get(id) ? piHandles.get(id)?.recordSelection(selection) : undefined,
    discard: id => ctx.sessions.get(id) ? piHandles.get(id)?.discard?.() : undefined,
    compact: id => ctx.sessions.get(id) ? piHandles.get(id)?.compact?.() : undefined,
    respondUI: async (id, input) => {
      const handle = ctx.sessions.get(id) && piHandles.get(id)
      if (!handle) return false
      await handle.respondUI(input)
      return true
    },
  })
  // Archive is dsh's own: it hides the conversation and keeps every artifact, so an archived Pi
  // view needs no coordinator and the product makes no deletion promise it would have to keep.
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
