import { lazyStream } from '@earendil-works/pi-ai'
import { builtinProviders } from '@earendil-works/pi-ai/providers/all'
import { openNativeAuthentication } from './native-auth.js'
import { createManagedSiwcProvider } from './siwc-node-provider.js'

export default async function (pi) {
  // A fixed code per gate: the WebUI shows this reason instead of "not activated".
  const failed = reason => process.send?.({ type: 'pshermes/siwc-failed', pid: process.pid, reason })
  try {
    const authority = await openNativeAuthentication(process.env.PSHERMES_MODEL_CONFIG_DIR)
    let admitted = false
    let active = false
    pi.registerProvider(createManagedSiwcProvider({ base: builtinProviders().find(provider => provider.id === 'openai'),
      lazyStream, authority, authorize: () => admitted && active }))
    pi.on('input', (event, ctx) => { admitted = ctx.model?.provider === 'openai' && event.source === 'rpc' })
    pi.on('agent_start', () => { active = true })
    pi.on('agent_end', (event, ctx) => {
      active = false
      if (['error', 'aborted'].includes(event.messages.at(-1)?.stopReason)) {
        admitted = false
        ctx.abort()
      }
    })
    pi.on('agent_settled', () => { active = false })
    pi.on('session_shutdown', () => { admitted = active = false })
    pi.on('cache_warming_decision', (_event, ctx) => ctx.model?.provider === 'openai' ? { action: 'stop' } : undefined)
    pi.on('session_before_compact', (_event, ctx) => {
      if (ctx.model?.provider !== 'openai') return
      ctx.ui.notify('Managed ChatGPT compaction is not enabled; no auxiliary request was sent.', 'warning')
      return { cancel: true }
    })
    pi.on('session_start', async (_event, ctx) => {
      try {
        await ctx.modelRegistry.refresh({ allowNetwork: false, providers: ['openai'] })
      } catch { return failed('refresh-refused') }
      if (ctx.model?.provider !== 'openai') return failed('not-openai')
      if (!ctx.modelRegistry.isUsingOAuth(ctx.model)) return failed('not-oauth')
      if (ctx.modelRegistry.getProvider('openai')?.auth.oauth?.isSubscription !== true) return failed('not-subscription')
      if (!await authority.isConfigured()) return failed('authority-inactive')
      process.send?.({ type: 'pshermes/siwc-ready', pid: process.pid, provider: ctx.model.provider, model: ctx.model.id })
    })
  } catch {
    failed('init-refused')
    throw new Error('Managed ChatGPT authentication initialization refused')
  }
}
