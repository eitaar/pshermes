import { catalogLevels } from '@pshermes/provider/local-model-capabilities'
import { readLocalModels } from './local-provider-host.js'

/**
 * Provider-scoped live catalog for Hermes-owned views. Hermes serves the whole profile from one
 * backend, so the verified listing is shared by every session; switch acceptance of unlisted ids
 * is a Hermes-native fact, so only the listing source changes. The last verified listing is kept
 * on a transient failure, per the adopter's decision that an existing conversation continues on it.
 */
export function createHermesLocalModels({ directory, inferenceKey, log }) {
  let verified
  let reading
  const read = async refresh => {
    if (directory === undefined || !inferenceKey) return verified
    if (!refresh) return verified
    reading ??= (async () => {
      try {
        const { data } = await readLocalModels(directory, inferenceKey, AbortSignal.timeout(13000))
        // The advertised endpoints travel with the row because the picker has to choose the
        // provider that speaks them; dropping them made every API-key model look like a
        // Chat Completions model.
        verified = data.map(row => {
          // The plan flag travels with the row: a catalog-only install has no declaration to state it.
          const entry = { id: row.id,
            ...(row.siwc === true ? { siwc: true } : {}),
            ...(Array.isArray(row.supported_endpoints) ? { endpoints: row.supported_endpoints } : {}) }
          return Array.isArray(row.supported_reasoning_levels)
            ? { ...entry, levels: catalogLevels(row.supported_reasoning_levels) } : entry
        })
      } catch (error) {
        log?.(`local provider listing failed: ${error?.message ?? error}`)
      }
      return verified
    })().finally(() => { reading = undefined })
    return reading
  }
  return { read }
}
