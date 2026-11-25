import { isDeepStrictEqual } from 'node:util'
import { hostModule } from './host-modules.js'
import { thinkingLevels } from './model-registry.js'

const provider = 'pshermes'
const endpoints = { 'openai-responses': '/v1/responses', 'openai-completions': '/v1/chat/completions' }
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

// Only SIWC offering IDs carry a registration before the first slash.
import { siwcName as planModel, catalogLevels, nativeThinking } from './local-model-capabilities.js'
const planCompat = { supportsMaxOutputTokens: false, supportsLongCacheRetention: false,
  supportsMidConvoSystemMessages: true, supportsAdditionalTools: true }
const planInstructions = body => ({ ...body, input: body.input.map(item =>
  item.role === 'system' ? { ...item, role: 'developer' } : item) })

function descriptor(row, baseUrl, entry, defaults) {
  const preferred = entry?.definition.api
  const supports = api => Object.hasOwn(endpoints, api) && row.supported_endpoints.includes(endpoints[api])
  const api = supports(preferred) ? preferred : Object.keys(endpoints).find(supports)
  if (!api) return
  const caps = entry?.capabilities
  const efforts = entry?.reasoning
  const reasoning = !!efforts && Object.values(efforts).some(value => value !== null)
  return {
    ...(planModel(row.id) ? { compat: planCompat } : {}),
    provider, id: row.id, name: planModel(row.id) ?? entry?.name ?? row.id, api, baseUrl, cost, reasoning,
    ...(reasoning ? { thinkingLevelMap: Object.fromEntries(thinkingLevels
      .filter(level => efforts[level] !== null).map(level => [level, efforts[level] ?? null])) } : {}),
    ...(planModel(row.id) ? nativeThinking(catalogLevels(row.supported_reasoning_levels)) : {}),
    input: caps?.input ?? defaults.defaultInput, contextWindow: caps?.contextWindow ?? defaults.defaultContextWindow,
    maxTokens: caps?.maxTokens ?? defaults.defaultMaxTokens,
  }
}

/** One registered sender. PiAiAdapter captures the published collection when it prepares a call. */
export async function registerLocalSender(ctx, { entries, inferenceKey }, readListing, dshEntry) {
  const api = name => hostModule(`@earendil-works/pi-ai/api/${name}.lazy`, dshEntry, { conditions: new Set(['node', 'import']) })
  const [{ PiAiAdapter, Config }, { resolveRetryPolicy, resolveImageAttachmentAccess, attributionHeaders }, responses, completions] = await Promise.all([
    hostModule('@deepseek-ai/dsh-llm-pi-ai', dshEntry), hostModule('@deepseek-ai/dsh-llm', dshEntry),
    api('openai-responses'), api('openai-completions'),
  ])
  const protocols = { 'openai-responses': responses.openAIResponsesApi(), 'openai-completions': completions.openAICompletionsApi() }
  const defaults = Config({ providers: { pshermes: {} } }).providers.get().pshermes
  const known = new Map(entries.map(entry => [entry.model, entry]))
  const fixed = { ...defaults, provider, displayName: provider, modelErrors: new Map(),
    configuredMaxTokens: new Map(entries.map(entry => [entry.model, entry.capabilities.maxTokens])),
    imageOffloadCountQuantum: Math.min(10, defaults.maxRequestImages),
    retryPolicy: resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, provider),
  }
  const noRedirect = (input, init) => fetch(input, { ...init, redirect: 'error' })
  const dispatch = method => (model, context, opts) => protocols[model.api][method](model, context, {
    ...opts, fetch: noRedirect, ...(planModel(model.id) ? { temperature: undefined, onPayload: planInstructions } : {}),
  })
  const wire = { id: provider, name: provider, auth: { apiKey: { name: provider,
    resolve: async ({ credential }) => ({ source: provider, auth: { apiKey: credential.key } }) } },
    stream: dispatch('stream'), streamSimple: dispatch('streamSimple') }
  let models = []
  const collection = rows => new Map([[provider, { ...fixed, piProvider: { ...wire, getModels: () => rows } }]])
  let profiles = collection(models)
  const lifetime = new AbortController()
  const adapter = new PiAiAdapter({
    profiles: () => profiles, resolveApiKey: async () => inferenceKey,
    prepareHeaders: (request, headers) => ctx.waterfall('llm-pi-ai/request-headers', request, headers, () => headers),
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, path => ctx.get('fs')?.processPathFromHostPath(path), ref),
  })
  ctx.effect(() => ctx.llm.registerAdapter([provider], adapter), 'pshermes-provider.sender')
  ctx.effect(() => () => lifetime.abort(), 'pshermes-provider.catalog')
  function publish(next) {
    if (lifetime.signal.aborted || isDeepStrictEqual(models, next)) return
    profiles = collection(next)
    models = next
    ctx.emit('llm/models-updated', provider)
  }
  async function update() {
    try {
      const { baseURL, data } = await readListing(AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]), attributionHeaders())
      lifetime.signal.throwIfAborted()
      publish(data.map(row => descriptor(row, baseURL, known.get(row.id), defaults)).filter(Boolean))
    } catch (error) {
      publish([])
      throw error
    }
  }
  let pending
  return async signal => {
    signal?.throwIfAborted()
    lifetime.signal.throwIfAborted()
    pending ??= update().finally(() => { pending = undefined })
    await pending
    signal?.throwIfAborted()
  }
}
