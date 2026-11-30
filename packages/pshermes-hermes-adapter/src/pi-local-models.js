import { discoverProviderModels } from '@pshermes/provider/model-discovery'

import { isPlanModel, nativeThinking, planCompat, siwcName } from '@pshermes/provider/local-model-capabilities'

const provider = 'pshermes'
const endpoints = { 'openai-responses': '/v1/responses', 'openai-completions': '/v1/chat/completions' }
const defaults = { input: ['text'], reasoning: false, contextWindow: 128000, maxTokens: 16384,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }

/** A declaration only overlaps a live descriptor where it is more specific: what the upstream
 * catalog says about protocols and reasoning stays authoritative. */
export const declaredDescriptor = (capabilities, base = defaults) => {
  if (capabilities === null || typeof capabilities !== 'object') return undefined
  return { ...base,
    ...(Array.isArray(capabilities.input) ? { input: capabilities.input } : {}),
    ...(Number.isSafeInteger(capabilities.contextWindow) ? { contextWindow: capabilities.contextWindow } : {}),
    ...(Number.isSafeInteger(capabilities.maxTokens) ? { maxTokens: capabilities.maxTokens } : {}) }
}

export default function (pi) {
  let listener
  // Declared overrides travel with the Host's request: the child cannot read the plan, and the
  // native rows now name only the default model.
  let declared = new Map()
  pi.on('session_start', (_event, ctx) => {
    const registry = ctx.modelRegistry
    const source = registry.getProvider(provider)
    if (!/^http:\/\/127\.0\.0\.1:\d+\/v1\/?$/.test(source?.baseUrl)) return
    const configured = new Map(source.getModels().map(model => [model.id, model]))
    let last, key
    // The plan flag only exists on the catalog rows, so it has to be remembered here to reach the
    // catalog channel below: a catalog-only install has no declaration to carry it.
    const planIds = new Set()
    pi.registerProvider(provider, { async refreshModels({ allowNetwork, credential, baseUrl, signal }) {
      if (baseUrl !== source.baseUrl) return []
      // Pi recomposes this provider cache-only before it asks for a network refresh.
      if (!allowNetwork) return last
      if (credential?.type !== 'api_key' || !credential.key) {
        last = []
        return last
      }
      const result = await discoverProviderModels({ provider: { baseUrl }, apiKey: credential.key,
        fetch: (url, init) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(13_000)]) }) })
      signal.throwIfAborted()
      if (result.reason === 'unreachable' && key === credential.key) return last
      key = credential.key
      const rows = result.ok ? result.candidates : []
      const unique = new Set()
      const models = []
      for (const { model: id, endpoints: paths, levels, siwc } of rows) {
        const plan = siwc === true || isPlanModel(id)
        if (!/^[^/\s]+\/.+$/u.test(id) || unique.has(id)) {
          last = []
          planIds.clear()
          return last
        }
        unique.add(id)
        if (plan) planIds.add(id)
        // The default model always has a bootstrap row, so a declaration has to overlay it rather
        // than stand in for it, or the published model keeps the generic limits.
        const configuredRow = configured.get(id)
        const known = declaredDescriptor(declared.get(id), configuredRow) ?? configuredRow
        const api = paths?.includes(endpoints[known?.api]) ? known.api : Object.keys(endpoints).find(api => paths?.includes(endpoints[api]))
        const planName = siwcName(id) ?? (plan ? `openai/${id.slice(id.indexOf('/') + 1)}` : undefined)
        if (api) models.push({ ...(known ?? defaults), id, name: planName ?? known?.name ?? id, api, baseUrl,
          ...nativeThinking(levels), ...(plan ? { compat: { ...known?.compat, ...planCompat } } : {}) })
      }
      last = models
      return last
    } })
    if (!process.send) return
    let refreshing
    listener = async message => {
      if (message?.type !== 'pshermes/pi-models' || typeof message.id !== 'string') return
      if (message.capabilities !== null && typeof message.capabilities === 'object') {
        declared = new Map(Object.entries(message.capabilities))
      }
      let models
      try {
        if (message.refresh && ctx.isIdle()) {
          refreshing ??= registry.refresh({ providers: [provider], allowNetwork: true, signal: AbortSignal.timeout(15_000) })
            .finally(() => { refreshing = undefined })
        }
        const result = await refreshing
        if (result?.aborted || result?.errors.size) throw new Error('Pi catalog refresh failed')
        models = registry.getAvailable().filter(model => model.provider === provider).map(model => {
          const plan = planIds.has(model.id) || isPlanModel(model.id)
          const levels = model.reasoning && model.thinkingLevelMap
            ? Object.keys(model.thinkingLevelMap).filter(level => level !== 'off' && model.thinkingLevelMap[level] != null) : undefined
          if (levels === undefined && !plan) return model.id
          return { id: model.id, ...(levels === undefined ? {} : { levels }), ...(plan ? { siwc: true } : {}) }
        })
      } catch { /* Never expose a credential or a native error over this channel. */ }
      if (process.connected) process.send({ type: message.type, id: message.id, models }, () => {})
    }
    process.on('message', listener)
  })
  pi.on('session_shutdown', () => { if (listener) process.off('message', listener) })
}
