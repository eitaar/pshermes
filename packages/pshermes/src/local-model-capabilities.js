// Legacy SIWC ids carried the registration before the first slash; the stable identity does not.
export const siwcName = id => /^[^/@]+@[^/]+\//u.test(id) ? `openai/${id.slice(id.indexOf('/') + 1)}` : undefined
// The catalog row flags a plan offering; a legacy id still says it itself. Nothing about an id
// proves the registration is live, so this decides presentation only.
export const isPlanModel = row => row?.siwc === true || siwcName(typeof row === 'string' ? row : row?.id) !== undefined
// One picker group per API-key connection, headed by the connection name. Every plan offering stays
// in the one group its upstream identity names.
const group = 'pshermes-'
export const localProvider = (id, plan = isPlanModel(id)) => {
  const slash = id.indexOf('/')
  return slash > 0 && !plan ? group + id.slice(0, slash) : 'pshermes'
}
export const localProviderName = provider => provider.startsWith(group) ? provider.slice(group.length) : provider
// Owned Pi/Hermes catalogs: the heading is per connection, while the harness still receives its
// native provider. A SIWC offer stays in the single group its registration already scopes.
export const ownedGroup = (native, model, plan = isPlanModel(model)) => {
  const slash = model.indexOf('/')
  return slash > 0 && !plan ? `${native}-${model.slice(0, slash)}` : native
}
export const ownedGroupName = (native, provider) => provider === native ? 'openai' : provider.slice(native.length + 1)
// A group id is only a heading; a request that reaches the harness names the native provider.
export const ownedNative = (native, provider) => provider.startsWith(`${native}-`) ? native : provider
const endpointFor = { 'openai-responses': '/v1/responses', 'openai-completions': '/v1/chat/completions' }
export function localModelApi(endpoints, preferred) {
  const supports = api => Object.hasOwn(endpointFor, api) && endpoints?.includes(endpointFor[api])
  return supports(preferred) ? preferred : Object.keys(endpointFor).find(supports)
}

// A declaration can override modalities and limits, never the catalog's protocol or reasoning.
export function declaredCapabilities(capabilities) {
  const overrides = {}
  if (Array.isArray(capabilities?.input)) overrides.input = capabilities.input
  if (Number.isSafeInteger(capabilities?.contextWindow)) overrides.contextWindow = capabilities.contextWindow
  if (Number.isSafeInteger(capabilities?.maxTokens)) overrides.maxTokens = capabilities.maxTokens
  return overrides
}

export const planCompat = { supportsMaxOutputTokens: false, supportsLongCacheRetention: false,
  supportsMidConvoSystemMessages: true, supportsAdditionalTools: true }
const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
export const catalogLevels = rows => Array.isArray(rows)
  ? levels.filter(level => rows.some(row => (row?.effort ?? row) === level)) : undefined

export function nativeThinking(levels) {
  if (!levels) return {}
  const supported = levels.filter(level => level !== 'ultra')
  return { reasoning: supported.length > 0, thinkingLevelMap: Object.fromEntries(
    ['off','minimal','low','medium','high','xhigh','max'].map(level => [level, supported.includes(level) ? level : null])) }
}

export function localPickerEntry(row, entry) {
  const model = typeof row === 'string' ? row : row.id
  // A plan offering is labelled by its upstream name, which the row now flags directly.
  const displayName = row?.siwc === true ? `openai/${model.slice(model.indexOf('/') + 1)}` : siwcName(model)
  const efforts = typeof row === 'object' && row.levels
    ? { reasoning: { efforts: row.levels.map(id => ({ id, name: id === 'none' ? 'Off' : id[0].toUpperCase()+id.slice(1) })) } }
    : {}
  if (!displayName) return { ...entry, ...efforts }
  // A picker row carries the plan flag so a grouping built later from the entry keeps it.
  return { ...entry, displayName, ...(row?.siwc === true ? { siwc: true } : {}), ...efforts }
}
