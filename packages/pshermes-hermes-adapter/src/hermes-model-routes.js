import { hostModule } from './host-modules.js'

/** Hermes-owned sessions name their provider `custom:<namespace>`; dsh has no adapter for that
 *  name, so image admission's model lookup fails and dsh wraps it as session/agent-busy.
 *  Register route metadata only — inference stays inside Hermes. */
export async function registerHermesModelRoutes(ctx, { modelRoutes, loadLlm = () => hostModule('@deepseek-ai/dsh-llm') } = {}) {
  const models = new Map()
  for (const [model, routes] of Object.entries(modelRoutes ?? {})) {
    for (const route of routes ?? []) {
      if (route?.harness !== 'hermes' || typeof route.provider !== 'string') continue
      models.set(route.provider, [...(models.get(route.provider) ?? []), model])
    }
  }
  if (!models.size) return
  const { LlmAdapter } = await loadLlm()
  const info = (provider, model) => ({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  class HermesRouteMetadata extends LlmAdapter {
    providerInfo(provider) { return { id: provider, name: provider } }
    async listModels(provider) { return (models.get(provider) ?? []).map(model => info(provider, model)) }
    async resolveModel(provider, model) { return info(provider, model) }
    async *stream() { throw new Error('Hermes-owned models run inside Hermes, not dsh') }
  }
  ctx.effect(() => ctx.llm.registerAdapter([...models.keys()], new HermesRouteMetadata()), 'pshermes-hermes.routes')
}
