import { startBackend, discoverBackend } from './backend.js'
import { connectGateway } from './gateway.js'
import { mountAgent } from './agent.js'
import { openMappings } from './mapping.js'
import { createRuntime } from './runtime.js'
import { installConversations } from './conversations.js'
import { shareBackend } from './shared-backend.js'
import { installModelRouting } from './model-routing.js'
import { createPiRuntime } from './pi-runtime.js'
import { openChangeStore } from './pi-changes-store.js'
import { createPiChanges } from './pi-changes-service.js'
import { guardOwnedCreation } from './owned-creation.js'
import { createPiDeletion } from './pi-deletion.js'
import { prepareModelConfiguration } from './model-configuration.js'
import { assertManagedHost } from './host-lifecycle.js'

export { startBackend } from './backend.js'
export const name = 'pshermes-hermes-adapter'
export const inject = ['sessions', 'sessionQuery', 'agents', 'storageDomain',
  'pshermesSessions', 'sessionPersistence', 'workspaceRegistry', 'connection', 'sessionController']

/** Mount beside the native dsh factory; never intercept SessionController.prompt. */
export async function apply(ctx, config = {}) {
  if (typeof config.sessionId !== 'string' || !config.sessionId) throw new Error('Hermes config.sessionId is required')
  const registryDirectory = config.modelRegistryDir ?? process.env.PSHERMES_MODEL_CONFIG_DIR
  await assertManagedHost(registryDirectory)
  const central = registryDirectory === undefined ? undefined : await prepareModelConfiguration(registryDirectory)
  if (central) {
    if (central.writes.some(output => output.content !== output.before)) {
      throw new Error('Model configuration: native files differ from preflight; use the pshermes startup command with stopped runtimes')
    }
    const unset = Object.fromEntries(Object.values(central.registry.providers).map(provider => [provider.apiKeyEnv, undefined]))
    config = { ...config, modelRoutes: central.registry.modelRoutes,
      pi: { ...config.pi, environment: { ...unset, ...central.environments.pi }, agentDir: central.registry.runtimes.pi.directory } }
  }
  const mappings = await openMappings(ctx)
  ctx.effect(() => () => mappings.close(), 'pshermes-hermes.mapping')
  const unset = central && Object.fromEntries(Object.values(central.registry.providers).map(provider => [provider.apiKeyEnv, undefined]))
  const backend = shareBackend(central
    ? (...args) => startBackend(...args, { ...unset, ...central.environments.hermes }) : startBackend, discoverBackend)
  ctx.effect(() => () => backend.dispose(), 'pshermes-hermes.shared-backend')
  const deps = { startBackend: backend.start, discoverBackend: backend.start, connectGateway, mappings }
  const handles = new Map()
  const mount = async options => {
    const handle = await mountAgent(ctx, options, deps)
    handles.set(options.sessionId, handle)
    return handle
  }
  await mount(config)
  const conversations = await installConversations(ctx, config, { mappings, mount,
    readSettings: id => ctx.sessions.get(id) ? handles.get(id)?.readSettings() : undefined,
    setReasoning: (id, effort) => ctx.sessions.get(id) ? handles.get(id)?.setReasoning(effort) : undefined,
    discard: id => ctx.sessions.get(id) ? handles.get(id)?.discard?.() : undefined,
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
  // Explicit Pi choices use distribution eligibility, not the model-first routing preference.
  const piConfig = central ? { ...config, modelRoutes: Object.fromEntries(central.entries.pi.map(entry => [entry.model, {
    harness: 'pi', provider: entry.provider, reasoningEfforts: Object.keys(entry.reasoning).filter(level =>
      entry.reasoning[level] !== null || !Object.values(entry.reasoning).some(value => value !== null)),
  }])) } : config
  const pi = await installConversations(ctx, piConfig, { harness: 'pi', mappings: piMappings,
    defaultModel: central?.entries.pi.find(entry => entry.id === central.registry.defaults.pi).model,
    mount: async options => {
      const handle = await mountAgent(ctx, options, { mappings: piMappings, createRuntime: createPiRuntime, lazyStart: true, label: 'Pi', changes })
      piHandles.set(options.sessionId, handle)
      return handle
    },
    readSettings: id => ctx.sessions.get(id) ? piHandles.get(id)?.readSettings() : undefined,
    setReasoning: (id, effort) => ctx.sessions.get(id) ? piHandles.get(id)?.setReasoning(effort) : undefined,
    discard: id => ctx.sessions.get(id) ? piHandles.get(id)?.discard?.() : undefined,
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
  guardOwnedCreation(ctx, id => {
    if (piMappings.deletion(id)) throw new Error('Pi session deletion is pending')
    if (piHandles.has(id)) return 'pshermes-pi-owned'
    if (handles.has(id)) return 'pshermes-hermes-owned'
    return undefined
  })
  installModelRouting(ctx, config, { createHermes: conversations.create, createPi: pi.create })
}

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
