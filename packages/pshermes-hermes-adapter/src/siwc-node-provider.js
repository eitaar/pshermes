import { authError } from './central-auth-store.js'

/** Delegate conversion/streaming to the installed provider; own only admission and credentials. */
export function createManagedSiwcProvider({ base, lazyStream, authority, authorize, fetch: transport = globalThis.fetch }) {
  if (base.id !== 'openai' || typeof authorize !== 'function') throw authError('arguments-invalid')
  const refuse = () => { throw authError('central-only') }
  const chat = model => (model.type ?? 'chat') === 'chat' && model.api === 'openai-responses'
  const configured = async () => { try { return await authority.isConfigured() } catch { return false } }
  const wrap = method => (model, context, options = {}) => lazyStream(model, async () => {
    if (!chat(model) || model.provider !== 'openai' || model.baseUrl?.replace(/\/$/, '') !== 'https://api.openai.com/v1') throw authError('route-invalid')
    if (await authorize(model, options) !== true) throw authError('admission-required')
    const receipt = await authority.begin({ signal: options.signal })
    let dispatched = false
    let terminal = false
    let settled = false
    const settle = async () => {
      if (settled) return
      settled = true
      if (terminal || !dispatched) await authority.finish(receipt.requestId)
      else await authority.uncertain(receipt.requestId)
    }
    async function* events() {
      try {
        const stream = method(model, context, { ...options, apiKey: receipt.accessToken, maxRetries: 0,
          fetch: async (url, init = {}) => {
            if (dispatched || String(url) !== 'https://api.openai.com/v1/responses' || init.method !== 'POST') throw authError('route-invalid')
            const headers = new Headers(init.headers)
            for (const key of ['x-api-key', 'api-key', 'chatgpt-account-id', 'openai-organization', 'openai-project']) headers.delete(key)
            headers.set('authorization', `Bearer ${receipt.accessToken}`)
            dispatched = true
            const response = await transport(url, { ...init, headers, redirect: 'error' })
            if (response.status >= 400 && response.status < 500) terminal = true
            return response
          },
          onProviderStreamEvent: async (event, currentModel) => {
            if (['response.completed', 'response.failed', 'response.incomplete'].includes(event.type)) terminal = true
            await options.onProviderStreamEvent?.(event, currentModel)
          },
        })
        for await (const event of stream) {
          if (event.type === 'done' || event.type === 'error') {
            const message = event.type === 'done' ? event.message : event.error
            try {
              await settle()
              if (event.type === 'done' && !terminal) throw authError('request-uncertain')
            } catch {
              yield { type: 'error', reason: 'error', error: { ...message, stopReason: 'error', errorMessage: 'Central request completion could not be verified' } }
              return
            }
          }
          // Provider error bodies may echo Authorization; never persist their diagnostic text.
          yield event.type === 'error'
            ? { ...event, error: { ...event.error, errorMessage: 'Managed ChatGPT request failed' } }
            : event
        }
      } finally { await settle() }
    }
    return events()
  })
  return {
    ...base,
    getAllModels: () => base.getModels().filter(chat),
    filterAllModels: models => models.filter(chat),
    refreshModels: async () => {},
    auth: {
      oauth: { ...base.auth.oauth, isSubscription: true, login: refuse, refresh: refuse, toAuth: refuse },
      apiKey: {
        name: 'pshermes central ChatGPT authentication',
        check: async () => await configured() ? { type: 'oauth', source: 'pshermes' } : undefined,
        // This marker only selects native SIWC shaping; the paired stream never sends it.
        resolve: async () => await configured() ? { source: 'pshermes', auth: { apiKey: 'pshermes-central-siwc' } } : undefined,
      },
    },
    stream: wrap(base.stream),
    streamSimple: wrap(base.streamSimple),
    fetchDeferred: refuse,
    cancelDeferred: refuse,
    generateImages: refuse,
    classify: refuse,
  }
}
