import { startBackend, discoverBackend } from './backend.js'
import { connectGateway } from './gateway.js'
import { mountAgent } from './agent.js'
import { openMappings } from './mapping.js'
import { createRuntime } from './runtime.js'
import { installConversations } from './conversations.js'
import { shareBackend } from './shared-backend.js'
import { createPiRuntime } from './pi-runtime.js'
import { openChangeStore } from './pi-changes-store.js'
import { createPiChanges } from './pi-changes-service.js'
import { createPiDeletion } from './pi-deletion.js'
import { prepareModelConfiguration } from './model-configuration.js'
import { initializeHostAuthentication } from './native-auth.js'
import { guardDshAdmission, installDshAuthentication } from './dsh-auth.js'
import { registerHermesModelRoutes } from './hermes-model-routes.js'
import { hostModule } from './host-modules.js'
import { openStartupLock } from './startup-lock.js'
import { readPending, admissionHoldMessage } from './pending-holds.js'

export { startBackend } from './backend.js'
export const name = 'pshermes-hermes-adapter'
export const inject = ['sessions', 'sessionQuery', 'agents', 'storageDomain', 'llm',
  'pshermesSessions', 'sessionPersistence', 'workspaceRegistry', 'connection', 'sessionController', 'attachments',
  'sessionProjections']

/** Keep the native dsh agent loop; managed ChatGPT adds admission guards only. */
export async function apply(ctx, config = {}) {
  const registryDirectory = config.modelRegistryDir ?? process.env.PSHERMES_MODEL_CONFIG_DIR
  const holdGate = registryDirectory === undefined ? undefined
    : harness => readPending(registryDirectory).then(p => admissionHoldMessage(p.holds, harness))
  // One pshermes per configuration directory. A lock whose holder is gone is free,
  // so a crash, an aborted sign-in and a reboot all start the same way.
  const startupLock = registryDirectory === undefined ? undefined : await openStartupLock(registryDirectory)
  if (startupLock) {
    // The pshermes CLI holds the lock for the dsh it launched and hands the nonce over;
    // a plugin loaded into a dsh started any other way takes the lock itself.
    const inherited = config.startupLockNonce ?? process.env.PSHERMES_STARTUP_LOCK_NONCE
    if (inherited) await startupLock.adopt(inherited)
    else await startupLock.acquire()
    ctx.effect?.(() => () => startupLock.release(), 'pshermes-startup.lock')
  }
  let authority
  const central = registryDirectory === undefined ? undefined : await prepareModelConfiguration(registryDirectory)
  if (central) {
    if (central.writes.some(output => output.content !== output.before)) {
      throw new Error('Model configuration: native files differ from preflight; use the pshermes startup command with stopped runtimes')
    }
    if (Object.values(central.registry.providers).some(provider => provider.enabled !== false && provider.auth === 'chatgpt')) {
      authority = await initializeHostAuthentication(registryDirectory)
      const models = central.entries.dsh.filter(entry => entry.definition.auth === 'chatgpt').map(entry => entry.model)
      if (models.length) {
        const { isAgentLoopRequest } = await hostModule('@deepseek-ai/dsh-llm')
        installDshAuthentication(ctx, { authority, models, isAgentLoopRequest, holdGate })
        ctx.effect(() => guardDshAdmission(ctx, authority), 'pshermes-dsh.admission')
      }
    }
    const unset = Object.fromEntries(Object.values(central.registry.providers).filter(provider => provider.apiKeyEnv !== undefined).map(provider => [provider.apiKeyEnv, undefined]))
    config = { ...config, pi: { ...config.pi, environment: { ...unset, ...central.environments.pi }, agentDir: central.registry.runtimes.pi.directory,
        centralAuthentication: false,
        centralAuthenticationProvider: central.entries.pi.find(entry => entry.definition.auth === 'chatgpt')?.provider } }
  }
  await registerHermesModelRoutes(ctx, { modelRoutes: config.modelRoutes })
  const mappings = await openMappings(ctx)
  ctx.effect(() => () => mappings.close(), 'pshermes-hermes.mapping')
  const unset = central && Object.fromEntries(Object.values(central.registry.providers).filter(provider => provider.apiKeyEnv !== undefined).map(provider => [provider.apiKeyEnv, undefined]))
  const backend = shareBackend(central
    ? (...args) => startBackend(...args, { ...unset, ...central.environments.hermes }) : startBackend, discoverBackend)
  ctx.effect(() => () => backend.dispose(), 'pshermes-hermes.shared-backend')
  // The managed route is a native provider row, so the gateway runs in the user's own home with
  // the ambient environment: no projected home and no scrubbed-environment variant.
  const deps = { startBackend: backend.start, discoverBackend: backend.start, connectGateway, mappings, holdGate }
  const handles = new Map()
  const mount = async options => {
    const selected = central?.entries.hermes.find(entry => options.modelRoute
      ? entry.provider === options.modelRoute.provider && entry.model === options.modelRoute.model
      : entry.id === central.registry.defaults.hermes)
    // Only a managed ChatGPT route may depend on the central registration: an API-key session
    // must keep working when that registration is missing or revoked.
    // The managed credential follows the route: a conversation that switches to an API-key
    // provider must stop depending on the ChatGPT admission gate.
    const authenticationDeps = { ...deps, nativeSkillResolution: true, ...(authority === undefined ? {} : {
      authentication: authority,
      managedAuthentication: route => needsManagedAuthentication(central?.entries.hermes.find(entry =>
        entry.provider === route?.provider && entry.model === route?.model)) }) }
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
      ?? seatRoute(central?.entries.hermes.find(entry => entry.id === central.registry.defaults.hermes))
    await mount({ ...config, modelRoute: seat })
  }
  // Which model a new manual conversation starts on is the registry's decision, and the provider
  // travels with it: the same wire model can be reachable through more than one provider.
  const hermesDefault = central?.entries.hermes.find(entry => entry.id === central.registry.defaults.hermes)
  await installConversations(ctx, config, { mappings, mount, holdGate, catalog: entryCatalog(central?.entries.hermes, 'hermes'),
    defaultEntry: hermesDefault === undefined ? undefined : { model: hermesDefault.model, provider: hermesDefault.provider },
    readSettings: id => ctx.sessions.get(id) ? handles.get(id)?.readSettings() : undefined,
    setReasoning: (id, effort) => ctx.sessions.get(id) ? handles.get(id)?.setReasoning(effort) : undefined,
    setModel: (id, selection) => ctx.sessions.get(id) ? handles.get(id)?.setModel(selection) : undefined,
    discard: id => ctx.sessions.get(id) ? handles.get(id)?.discard?.() : undefined,
    compact: id => ctx.sessions.get(id) ? handles.get(id)?.compact?.() : undefined,
  })
  const piMappings = await openMappings(ctx, 'pi')
  ctx.effect(() => () => piMappings.close(), 'pshermes-pi.mapping')
  const changeStore = await openChangeStore(ctx)
  ctx.effect(() => () => changeStore.close(), 'pshermes-pi.changes')
  const changes = createPiChanges({ store: changeStore,
    native: ctx.get('pshermesNativeChanges') ?? { summary: () => undefined, diff: async () => undefined },
    log: message => ctx.logger?.('pshermes')?.warn?.('%s', message) })
  // The official observer is isolated by the layer patch; root stays free for us.
  if (ctx.get('workspaceChanges') === undefined) ctx.provide('workspaceChanges', changes)
  const piHandles = new Map()
  const pi = await installConversations(ctx, config, { harness: 'pi', mappings: piMappings, holdGate,
    catalog: entryCatalog(central?.entries.pi, 'pi'),
    defaultEntry: central === undefined ? undefined
      : (entry => ({ model: entry.model, provider: entry.provider }))(central.entries.pi.find(entry => entry.id === central.registry.defaults.pi)),
    mount: async options => {
      const selected = central?.entries.pi.find(entry => entry.model === options.modelRoute?.model
        && entry.provider === options.modelRoute?.provider)
      const handle = await mountAgent(ctx, { ...options, efforts: allowedEfforts(selected, 'pi') },
        { mappings: piMappings, createRuntime: createPiRuntime, lazyStart: true, label: 'Pi', changes, holdGate })
      piHandles.set(options.sessionId, handle)
      return handle
    },
    readSettings: id => ctx.sessions.get(id) ? piHandles.get(id)?.readSettings() : undefined,
    setReasoning: (id, effort) => ctx.sessions.get(id) ? piHandles.get(id)?.setReasoning(effort) : undefined,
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
}

/**
 * The seat is a Hermes conversation too, so it pins the registry default rather than following
 * whatever the user's own Hermes config defaults to.
 */
export const seatRoute = selected => selected === undefined ? undefined
  : { model: selected.model, provider: selected.provider }

/** The reasoning levels one eligible model accepts on its own harness. */
/** The reasoning levels one eligible model accepts on its own harness. */
export const allowedEfforts = (entry, harness) => entry === undefined ? undefined : Object.keys(entry.reasoning)
  // Hermes declares `none: null` to mean "no reasoning", so every declared level is usable there;
  // Pi maps an unavailable level to null, and only a representable level may be offered.
  .filter(level => harness === 'hermes' || entry.reasoning[level] !== null
    || !Object.values(entry.reasoning).some(value => value !== null))

/** What a harness can run: the registry's eligible entries, with the efforts each accepts. */
const entryCatalog = (entries, harness) => (entries ?? []).map(entry => ({
  model: entry.model, provider: entry.provider,
  reasoning: { efforts: allowedEfforts(entry, harness)
    .map(id => ({ id, name: ['none', 'off'].includes(id) ? 'Off' : id[0].toUpperCase() + id.slice(1) })) },
}))

/** Only a ChatGPT entry carries the managed credential; everything else brings its own key. */
export const needsManagedAuthentication = entry => entry?.definition?.auth === 'chatgpt'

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
