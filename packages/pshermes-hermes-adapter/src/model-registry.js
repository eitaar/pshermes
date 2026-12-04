import { canonicalModelId } from '@pshermes/provider/model-id'
import { isPlanModel, localModelApi } from '@pshermes/provider/local-model-capabilities'

export const harnesses = ['pi', 'hermes', 'dsh']
// The one provider a harness may name without declaring any of its models: the local
// provider serves its catalog live, so its default resolves through the provider row alone.
export const LOOPBACK_PROVIDER = 'pshermes'
// The local provider serves both protocols on one endpoint; Hermes needs one row per protocol.
export const hermesRows = { responses: `custom:${LOOPBACK_PROVIDER}`, chat: `custom:${LOOPBACK_PROVIDER}-chat` }
export function nativeRowFor(harness, row, savedProvider) {
  if (harness !== 'hermes') return LOOPBACK_PROVIDER
  const { responses, chat } = hermesRows
  // Hermes resumes on a saved native row even if the live catalog has changed.
  if (savedProvider === responses || savedProvider === chat) return savedProvider
  if (row === undefined) return responses
  const useResponses = Array.isArray(row.endpoints)
    ? localModelApi(row.endpoints) === 'openai-responses' : isPlanModel(row)
  return useResponses ? responses : chat
}
export const LOCAL = /^http:\/\/127\.0\.0\.1:\d+\/v1\/?$/
export const thinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
export const protocols = {
  'openai-completions': 'chat_completions',
  'openai-responses': 'codex_responses',
  'anthropic-messages': 'anthropic_messages',
}
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const word = value => typeof value === 'string' && value.length > 0 && value.length <= 256
  && value.trim() === value && [...value].every(char => char >= ' ' && char !== '\x7f')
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
export function validateRegistry(registry, secrets, incomplete) {
  shape(registry, ['version', 'providers', 'models', 'defaults', 'runtimes'], 'registry')
  if (registry.version !== 1) defect('version', 'expected 1')
  dictionary(registry.providers, 'providers')
  // An install on the local provider declares connections, not models: an empty inventory is
  // ordinary there, and every harness default resolves through the loopback provider row.
  if (!record(registry.models) || Object.keys(registry.models).some(key => !safeKey(key))) defect('models', 'expected a keyed inventory')
  // A retired dsh location is tolerated and ignored: pshermes no longer projects the dsh profile,
  // so an existing models.yml must keep loading without the owner editing it.
  if (!record(registry.runtimes) || Object.keys(registry.runtimes).some(key => ![...harnesses, 'dsh'].includes(key))) {
    defect('runtimes', 'invalid object or unknown field')
  }
  if (registry.runtimes.dsh !== undefined && !record(registry.runtimes.dsh)) defect('runtimes.dsh', 'expected an object')
  for (const harness of harnesses.filter(name => name !== 'dsh')) {
    shape(registry.runtimes[harness], ['directory'], `runtimes.${harness}`)
    if (!word(registry.runtimes[harness].directory)) defect(`runtimes.${harness}`, 'native location required')
  }
  const providers = new Map()
  Object.entries(registry.providers).forEach(([id, provider], index) => {
    const location = `providers[${index}]`
    shape(provider, ['baseUrl', 'api', 'apiKeyEnv', 'auth', 'native'], location)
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
    if (provider.auth !== 'chatgpt' && (typeof secrets[provider.apiKeyEnv] !== 'string' || !secrets[provider.apiKeyEnv].trim())) {
      if (!incomplete) defect(`${location}.apiKeyEnv`, 'missing or empty required credential in adjacent .env')
      incomplete.push({ providerId: id, secretEnv: provider.apiKeyEnv })
    }
    providers.set(id, provider)
  })
  const entries = Object.fromEntries(harnesses.map(harness => [harness, []]))
  Object.entries(registry.models).forEach(([id, model], index) => {
    const location = `models[${index}]`
    shape(model, ['provider', 'model', 'name', 'capabilities', 'native'], location)
    if (!providers.has(model.provider) || !safeKey(model.model) || (model.name !== undefined && !word(model.name))) defect(location, 'known provider and exact API model identifier required')
    const provider = providers.get(model.provider)
    shape(model.capabilities, ['input', 'contextWindow', 'maxTokens', 'reasoning'], `${location}.capabilities`)
    const capabilities = model.capabilities
    strings(capabilities.input, ['text', 'image'], `${location}.input`)
    if (!capabilities.input.includes('text') || !Number.isSafeInteger(capabilities.contextWindow) || capabilities.contextWindow <= 0
      || !Number.isSafeInteger(capabilities.maxTokens) || capabilities.maxTokens <= 0 || capabilities.maxTokens > capabilities.contextWindow) defect(location, 'text input and positive token limits required')
    strings(capabilities.reasoning, undefined, `${location}.reasoning`)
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
  const localProvider = Object.hasOwn(registry.providers, LOOPBACK_PROVIDER)
  for (const harness of harnesses) {
    const declared = registry.defaults[harness]
    if (!word(declared)) defect(`defaults.${harness}`, 'model identifier required')
    if (entries[harness].some(entry => entry.id === declared)) continue
    // Once a harness declares models, its default is one of them: a name the registry does not
    // describe would otherwise silently outrank the declared set.
    if (entries[harness].length) defect(`defaults.${harness}`, 'default must reference a declared model')
    // No declared models at all: only the loopback catalog can serve this name.
    if (!localProvider) defect(`defaults.${harness}`, `no declared model and no ${LOOPBACK_PROVIDER} loopback provider`)
  }
  return entries
}

/**
 * The registry under stable model identity.
 *
 * A saved `models` key or `defaults` value may still carry the SIWC registration it was minted
 * under. Rewriting them is a pure read-time migration and therefore idempotent; two keys that differ
 * only by registration would collapse into one entry, so that case is refused instead of merged.
 */
export function canonicalRegistry(registry) {
  if (!record(registry)) return registry
  const models = {}
  for (const [key, model] of Object.entries(registry.models ?? {})) {
    const id = canonicalModelId(key)
    // A legacy key and its stable spelling are two declarations of one model; which one survives
    // must not depend on YAML order, so any repeat is refused instead of overwritten.
    if (Object.hasOwn(models, id)) defect('models', 'two declarations resolve to the same model id')
    models[id] = model
  }
  const defaults = Object.fromEntries(Object.entries(registry.defaults ?? {})
    .map(([harness, id]) => [harness, typeof id === 'string' ? canonicalModelId(id) : id]))
  return { ...registry, models, defaults }
}
