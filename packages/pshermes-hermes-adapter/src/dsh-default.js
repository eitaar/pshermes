import { canonicalModelId, modelIdParts } from '@pshermes/provider/model-id'
import { localProvider as catalogProvider } from '@pshermes/provider/local-model-capabilities'

/**
 * The dsh picker group that serves the registry's dsh default.
 *
 * dsh persists its default as one provider/model pair, so the pair must name the group the live
 * catalog publishes under: every managed ChatGPT offering stays in the one plan group its
 * registration scopes, while an API-key connection gets its own group named after the connection.
 *
 * @param registry - the Canonical Model Registry; its providers decide the API-key providers.
 * @param entries - the declared dsh entries, whose authentication is the most specific evidence.
 * @param defaultId - the registry default to resolve; the saved spelling when the registry was
 *   already canonicalized, because only a registration-qualified id still states its plan fact.
 * @returns the pair to select, or undefined when the registry names no default at all.
 */
export function dshDefaultRoute({ registry, entries = [], defaultId = registry?.defaults?.dsh }) {
  if (typeof defaultId !== 'string' || defaultId === '') return undefined
  const parts = modelIdParts(defaultId)
  const model = canonicalModelId(defaultId)
  const declared = entries.find(entry => entry.id === model)
  // The plan fact follows the connection's authentication, never the id's shape: a stable id cannot
  // state it. A registration-qualified id is the one remaining piece of evidence, because only a
  // SIWC connection ever minted one, and its connection may be configured on the provider instead.
  const plan = declared?.definition?.auth === 'chatgpt'
    || registry.providers?.[parts?.connection]?.auth === 'chatgpt'
    || (parts?.registration !== undefined && registry.providers?.[parts.connection] === undefined)
  return { provider: plan ? 'pshermes' : catalogProvider(model), model }
}

/**
 * Whether pshermes may set the dsh default.
 *
 * dsh owns its default once the owner has chosen a model, so an existing override is the signal
 * that this is no longer a first run. The seed never reads or compares model names.
 *
 * @param inherited - the composed value the profile would use without an override.
 * @param override - the row's own config, empty while the owner has never edited it.
 */
export const shouldSeed = ({ override } = {}) => Object.keys(override ?? {}).length === 0
