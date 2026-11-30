import { isDeepStrictEqual } from 'node:util'
import { hostModule } from './host-modules.js'
import { thinkingLevels } from './model-registry.js'

const provider = 'pshermes'
const endpoints = { 'openai-responses': '/v1/responses', 'openai-completions': '/v1/chat/completions' }
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

// Only SIWC offering IDs carry a registration before the first slash.
import { isPlanModel, catalogLevels, nativeThinking, planCompat, localProvider, localProviderName } from '@pshermes/provider/local-model-capabilities'
const planInstructions = body => ({ ...body, input: body.input.map(item =>
  item.role === 'system' ? { ...item, role: 'developer' } : item) })

function descriptor(row, baseUrl, entry, defaults) {
  const plan = isPlanModel(row)
  const preferred = entry?.definition.api
  const supports = api => Object.hasOwn(endpoints, api) && row.supported_endpoints.includes(endpoints[api])
  const api = supports(preferred) ? preferred : Object.keys(endpoints).find(supports)
  if (!api) return
  const caps = entry?.capabilities
  const efforts = entry?.reasoning
  const reasoning = !!efforts && Object.values(efforts).some(value => value !== null)
  return {
    ...(plan ? { compat: planCompat, siwc: true } : {}),
    provider: localProvider(row.id, plan), id: row.id, api, baseUrl, cost, reasoning,
    // The SIWC group is headed openai, so its rows drop the repeated prefix.
    name: plan ? row.id.slice(row.id.indexOf('/') + 1) : entry?.name ?? row.id.slice(row.id.indexOf('/') + 1),
    ...(reasoning ? { thinkingLevelMap: Object.fromEntries(thinkingLevels
      .filter(level => efforts[level] !== null).map(level => [level, efforts[level] ?? null])) } : {}),
    ...nativeThinking(catalogLevels(row.supported_reasoning_levels)),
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
  // Keyed by the catalog id the listing uses: a declaration names its wire model separately, and
  // matching on that name left every override unused.
  const known = new Map(entries.map(entry => [entry.id, entry]))
  // One sender per picker group; every group shares this loopback endpoint and key.
  const profilesFor = new Map()
  const fixedFor = id => {
    if (profilesFor.has(id)) return profilesFor.get(id)
    const fixed = { ...defaults, provider: id, displayName: id === provider ? 'openai' : localProviderName(id), modelErrors: new Map(),
      configuredMaxTokens: new Map(id === provider ? entries.map(entry => [entry.id, entry.capabilities.maxTokens]) : []),
      imageOffloadCountQuantum: Math.min(10, defaults.maxRequestImages),
      retryPolicy: resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, id),
    }
    profilesFor.set(id, fixed)
    return fixed
  }
  const noRedirect = (input, init) => fetch(input, { ...init, redirect: 'error' })
  const dispatch = method => (model, context, opts) => protocols[model.api][method](model, context, {
    ...opts, fetch: noRedirect, ...(model.siwc === true || isPlanModel(model.id) ? { temperature: undefined, onPayload: planInstructions } : {}),
  })
  const senders = new Map()
  const senderFor = id => {
    if (!senders.has(id)) senders.set(id, { id, name: localProviderName(id), auth: { apiKey: { name: id,
      resolve: async ({ credential }) => ({ source: id, auth: { apiKey: credential.key } }) } },
      stream: dispatch('stream'), streamSimple: dispatch('streamSimple') })
    return senders.get(id)
  }
  let models = []
  const collection = rows => {
    const groups = new Map([[provider, []]])
    for (const row of rows) {
      if (!groups.has(row.provider)) groups.set(row.provider, [])
      groups.get(row.provider).push(row)
    }
    return new Map([...groups].map(([id, list]) =>
      [id, { ...fixedFor(id), piProvider: { ...senderFor(id), getModels: () => list } }]))
  }
  let profiles = collection(models)
  const lifetime = new AbortController()
  const adapter = new PiAiAdapter({
    profiles: () => profiles, resolveApiKey: async () => inferenceKey,
    prepareHeaders: (request, headers) => ctx.waterfall('llm-pi-ai/request-headers', request, headers, () => headers),
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, path => ctx.get('fs')?.processPathFromHostPath(path), ref),
  })
  let registration
  ctx.effect(() => { registration = ctx.llm.registerAdapter([provider], adapter); return registration }, 'pshermes-provider.sender')
  ctx.effect(() => () => lifetime.abort(), 'pshermes-provider.catalog')
  function publish(next) {
    if (lifetime.signal.aborted || isDeepStrictEqual(models, next)) return
    profiles = collection(next)
    models = next
    registration?.replace([...profiles.keys()])
    for (const id of profiles.keys()) ctx.emit('llm/models-updated', id)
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
