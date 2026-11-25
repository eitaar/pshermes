// SIWC offering IDs alone include a registration before the first slash.
export const siwcName = id => /^[^/@]+@[^/]+\//u.test(id) ? `openai/${id.slice(id.indexOf('/') + 1)}` : undefined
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
  if (!displayName) return entry
  return { ...entry, displayName, ...(row.levels ? { reasoning: { efforts: row.levels.map(id => ({ id, name:id[0].toUpperCase()+id.slice(1) })) } } : {}) }
}
