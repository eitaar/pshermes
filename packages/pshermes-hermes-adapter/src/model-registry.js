export const harnesses = ['pi', 'hermes', 'dsh']
export const thinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
export const protocols = {
  'openai-completions': 'chat_completions',
  'openai-responses': 'codex_responses',
  'anthropic-messages': 'anthropic_messages',
}
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const word = value => typeof value === 'string' && value.length > 0 && value.length <= 256
  && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value)
const safeKey = value => word(value) && !['__proto__', 'prototype', 'constructor'].includes(value)
export const envKey = value => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
const reservedEnvironment = new Set(['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'COMSPEC',
  'DSH_HOME', 'HERMES_HOME', 'HERMES_CONFIG', 'HERMES_ENV', 'HERMES_PROFILE', 'PI_CODING_AGENT_DIR', 'PI_MANAGED_INSTALL_ROOT', 'XDG_STATE_HOME'])

export function defect(location, message) {
  // Locations are schema positions, never input values or native parser messages.
  throw new Error(`Model configuration: ${location}: ${message}`)
}
function shape(value, keys, location) {
  if (!record(value) || Object.keys(value).some(key => !keys.includes(key))) defect(location, 'invalid object or unknown field')
}
function dictionary(value, location) {
  if (!record(value) || !Object.keys(value).length || Object.keys(value).some(key => !safeKey(key))) defect(location, 'expected nonempty keyed inventory')
}
function strings(value, allowed, location) {
  if (!Array.isArray(value) || new Set(value).size !== value.length
    || value.some(item => allowed ? !allowed.includes(item) : !word(item))) defect(location, 'invalid or duplicate values')
}

/** Pure validation: no provider discovery, environment fallback or inference. */
export function validateRegistry(registry, secrets) {
  shape(registry, ['version', 'providers', 'models', 'defaults', 'modelRoutes', 'runtimes'], 'registry')
  if (registry.version !== 1) defect('version', 'expected 1')
  dictionary(registry.providers, 'providers')
  dictionary(registry.models, 'models')
  shape(registry.runtimes, harnesses, 'runtimes')
  for (const harness of harnesses) {
    shape(registry.runtimes[harness], [harness === 'dsh' ? 'configFile' : 'directory'], `runtimes.${harness}`)
    if (!word(registry.runtimes[harness][harness === 'dsh' ? 'configFile' : 'directory'])) defect(`runtimes.${harness}`, 'native location required')
  }
  const providers = new Map()
  Object.entries(registry.providers).forEach(([id, provider], index) => {
    const location = `providers[${index}]`
    shape(provider, ['baseUrl', 'api', 'apiKeyEnv', 'auth', 'enabled', 'native'], location)
    if (provider.enabled !== undefined && typeof provider.enabled !== 'boolean') defect(location, 'enabled must be boolean')
    let url
    try { url = new URL(provider.baseUrl) } catch { defect(location, 'absolute HTTP(S) endpoint required') }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) defect(location, 'endpoint must not contain credentials, query or fragment')
    if (provider.auth !== undefined) {
      if (provider.auth !== 'chatgpt' || Object.hasOwn(provider, 'apiKeyEnv') || id !== 'openai'
        || provider.api !== 'openai-responses' || provider.baseUrl !== 'https://api.openai.com/v1'
        || Object.values(provider.native ?? {}).some(value => value !== 'openai')) defect(location, 'ChatGPT requires the public OpenAI Responses identity without API-key fallback')
    } else if (!Object.hasOwn(protocols, provider.api) || !envKey(provider.apiKeyEnv)
      || reservedEnvironment.has(provider.apiKeyEnv.toUpperCase()) || /^(NODE_|LD_|DYLD_|PSHERMES_)/i.test(provider.apiKeyEnv)) defect(location, 'supported api and apiKeyEnv reference required')
    if (provider.native !== undefined) {
      shape(provider.native, harnesses, `${location}.native`)
      for (const value of Object.values(provider.native)) if (!safeKey(value) || !/^[a-z0-9][a-z0-9_-]*$/.test(value)) defect(location, 'native provider IDs must be lowercase names')
    }
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) defect(location, 'provider IDs must be lowercase names')
    if (provider.enabled !== false && provider.auth !== 'chatgpt' && (typeof secrets[provider.apiKeyEnv] !== 'string' || !secrets[provider.apiKeyEnv].trim())) defect(`${location}.apiKeyEnv`, 'missing or empty required credential in adjacent .env')
    providers.set(id, provider)
  })
  const entries = Object.fromEntries(harnesses.map(harness => [harness, []]))
  Object.entries(registry.models).forEach(([id, model], index) => {
    const location = `models[${index}]`
    shape(model, ['provider', 'model', 'name', 'capabilities', 'exclude', 'native'], location)
    if (!providers.has(model.provider) || !safeKey(model.model) || (model.name !== undefined && !word(model.name))) defect(location, 'known provider and exact API model identifier required')
    const provider = providers.get(model.provider)
    shape(model.capabilities, ['input', 'contextWindow', 'maxTokens', 'reasoning'], `${location}.capabilities`)
    const capabilities = model.capabilities
    strings(capabilities.input, ['text', 'image'], `${location}.input`)
    if (!capabilities.input.includes('text') || !Number.isSafeInteger(capabilities.contextWindow) || capabilities.contextWindow <= 0
      || !Number.isSafeInteger(capabilities.maxTokens) || capabilities.maxTokens <= 0 || capabilities.maxTokens > capabilities.contextWindow) defect(location, 'text input and positive token limits required')
    strings(capabilities.reasoning, undefined, `${location}.reasoning`)
    if (model.exclude !== undefined) strings(model.exclude, harnesses, `${location}.exclude`)
    if (model.native !== undefined) shape(model.native, harnesses, `${location}.native`)
    for (const harness of harnesses) {
      const mapping = model.native?.[harness] ?? {}
      shape(mapping, ['model', 'reasoning'], `${location}.native.${harness}`)
      // Native formats use their model ID on the wire; none supports a separate alias here.
      if (mapping.model !== undefined && mapping.model !== model.model) defect(`${location}.native.${harness}`, 'separate selector/wire model aliases are not representable; use a provider namespace mapping')
      const reasoning = mapping.reasoning ?? { [harness === 'hermes' ? 'none' : 'off']: null }
      const levels = harness === 'hermes' ? ['none', ...thinkingLevels.slice(1)] : thinkingLevels
      shape(reasoning, levels, `${location}.native.${harness}.reasoning`)
      if (Object.entries(reasoning).some(([level, value]) => value === null ? !['off', 'none'].includes(level) : !capabilities.reasoning.includes(value))) defect(location, 'reasoning mapping must name a declared provider value')
      if (harness === 'hermes' && Object.entries(reasoning).some(([level, value]) => level !== value && !(level === 'none' && value === null))) defect(location, 'Hermes session reasoning supports only exact native/wire spellings')
      if (provider.enabled === false || model.exclude?.includes(harness)) continue
      if (harness === 'pi' && !Object.keys(reasoning).length) defect(`${location}.native.pi.reasoning`, 'Pi requires at least one representable reasoning effort')
      const namespace = provider.native?.[harness] ?? model.provider
      const nativeProvider = harness === 'hermes' ? `custom:${namespace}` : namespace
      if (entries[harness].some(entry => entry.provider === nativeProvider && entry.model === model.model)) defect(`${location}.native.${harness}`, 'native model identity collision; configure a distinct provider namespace')
      const prior = entries[harness].find(entry => entry.provider === nativeProvider)
      if (prior && prior.providerId !== model.provider) defect(`${location}.native.${harness}`, 'distinct canonical providers cannot share a native provider namespace')
      entries[harness].push({ id, providerId: model.provider, provider: nativeProvider, model: model.model,
        name: model.name ?? model.model, capabilities, reasoning, definition: provider })
    }
  })
  shape(registry.defaults, harnesses, 'defaults')
  for (const harness of harnesses) if (!entries[harness].some(entry => entry.id === registry.defaults[harness])) defect(`defaults.${harness}`, 'default must reference an enabled eligible model')
  dictionary(registry.modelRoutes, 'modelRoutes')
  Object.entries(registry.modelRoutes).forEach(([model, routes], index) => {
    // One model may run on every harness that lists it, so a route entry is either the single
    // object form or a list of per-harness routes.
    const list = Array.isArray(routes) ? routes : [routes]
    if (!list.length) defect(`modelRoutes[${index}]`, 'at least one route required')
    const claimed = new Set()
    list.forEach((route, at) => {
      const location = Array.isArray(routes) ? `modelRoutes[${index}][${at}]` : `modelRoutes[${index}]`
      shape(route, ['harness', 'provider', 'reasoningEfforts'], location)
      if (claimed.has(route.harness)) defect(location, 'duplicate harness route')
      claimed.add(route.harness)
      const entry = entries[route.harness]?.find(entry => entry.model === model && entry.provider === route.provider)
      if (!entry) defect(location, 'route must identify an enabled eligible native provider/model')
      if (route.reasoningEfforts !== undefined) {
        const levels = Object.keys(entry.reasoning).filter(level => route.harness !== 'pi'
          || entry.reasoning[level] !== null || !Object.values(entry.reasoning).some(value => value !== null))
        strings(route.reasoningEfforts, levels, location)
        if (!route.reasoningEfforts.length) defect(location, 'reasoningEfforts must not be empty')
      }
      if (route.harness !== 'dsh' && !route.reasoningEfforts?.length) defect(location, 'external route requires explicit native reasoningEfforts (pi: off / hermes: none for non-reasoning models)')
      if (route.harness === 'dsh' && route.reasoningEfforts !== undefined) defect(location, 'dsh capabilities come from its native model configuration')
    })
  })
  for (const [index, [id, model]] of Object.entries(registry.models).entries()) {
    if (providers.get(model.provider).enabled === false) continue
    if (!Object.entries(registry.modelRoutes).some(([name, routes]) => name === model.model
      && (Array.isArray(routes) ? routes : [routes]).some(route => entries[route.harness]?.some(entry => entry.id === id && entry.provider === route.provider)))) defect(`models[${index}]`, 'enabled model requires an explicit eligible modelRoutes entry')
  }
  return entries
}
