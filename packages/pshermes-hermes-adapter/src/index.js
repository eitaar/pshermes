import { startBackend, discoverBackend } from './backend.js'
import { connectGateway } from './gateway.js'
import { mountAgent } from './agent.js'
import { openMappings } from './mapping.js'
import { createRuntime } from './runtime.js'
import { installConversations } from './conversations.js'
import { shareBackend } from './shared-backend.js'
import { installModelRouting } from './model-routing.js'

export { startBackend } from './backend.js'
export const name = 'pshermes-hermes-adapter'
export const inject = ['sessions', 'sessionQuery', 'agents', 'storageDomain',
  'pshermesSessions', 'sessionPersistence', 'workspaceRegistry', 'connection', 'sessionController']

/** Mount beside the native dsh factory; never intercept SessionController.prompt. */
export async function apply(ctx, config = {}) {
  if (typeof config.sessionId !== 'string' || !config.sessionId) throw new Error('Hermes config.sessionId is required')
  const mappings = await openMappings(ctx)
  ctx.effect(() => () => mappings.close(), 'pshermes-hermes.mapping')
  const backend = shareBackend(startBackend, discoverBackend)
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
  })
  installModelRouting(ctx, config, { createHermes: conversations.create })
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
