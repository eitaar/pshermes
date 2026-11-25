import { catalogLevels, siwcName } from './local-model-capabilities.js'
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
        verified = data.map(row => siwcName(row.id) && Array.isArray(row.supported_reasoning_levels)
          ? { id:row.id, levels:catalogLevels(row.supported_reasoning_levels) } : row.id)
      } catch (error) {
        log?.(`local provider listing failed: ${error?.message ?? error}`)
      }
      return verified
    })().finally(() => { reading = undefined })
    return reading
  }
  return { read }
}
