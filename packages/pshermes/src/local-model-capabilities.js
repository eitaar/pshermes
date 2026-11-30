// SIWC offering IDs alone include a registration before the first slash.
export const siwcName = id => /^[^/@]+@[^/]+\//u.test(id) ? `openai/${id.slice(id.indexOf('/') + 1)}` : undefined
// One picker group per API-key connection, headed by the connection name. SIWC offerings stay
// together: their IDs already carry a registration and existing conversations select from it.
const group = 'pshermes-'
export const localProvider = id => {
  const slash = id.indexOf('/')
  return slash > 0 && !siwcName(id) ? group + id.slice(0, slash) : 'pshermes'
}
export const localProviderName = provider => provider.startsWith(group) ? provider.slice(group.length) : provider
// Owned Pi/Hermes catalogs: the heading is per connection, while the harness still receives its
// native provider. A SIWC offer stays in the single group its registration already scopes.
export const ownedGroup = (native, model) => {
  const slash = model.indexOf('/')
  return slash > 0 && !siwcName(model) ? `${native}-${model.slice(0, slash)}` : native
}
export const ownedGroupName = (native, provider) => provider === native ? 'openai' : provider.slice(native.length + 1)
// A group id is only a heading; a request that reaches the harness names the native provider.
export const ownedNative = (native, provider) => provider.startsWith(`${native}-`) ? native : provider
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
  const displayName = siwcName(model)
  const efforts = typeof row === 'object' && row.levels
    ? { reasoning: { efforts: row.levels.map(id => ({ id, name: id === 'none' ? 'Off' : id[0].toUpperCase()+id.slice(1) })) } }
    : {}
  if (!displayName) return { ...entry, ...efforts }
  return { ...entry, displayName, ...efforts }
}
