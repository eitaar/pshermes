import { catalogLevels } from './local-model-capabilities.js'

const chatgptCatalog = 'https://api.openai.com/v1/models'
const refusal = reason => ({ ok: false, reason })
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const identifier = value => typeof value === 'string' && value.length > 0
// An empty identifier is a well-formed row the registry will reject per candidate, not a broken
// catalog: only a non-string makes the whole response unusable.
const present = value => typeof value === 'string'
// A provider that echoes the credential into an ID would publish it through the caller's response.
const echoes = (value, credential) => identifier(credential) && value.includes(credential)

/** Pure catalog read: the caller supplies the credential and the transport. */
export async function discoverProviderModels({ provider, apiKey, accessToken, fetch }) {
  const chatgpt = provider?.auth === 'chatgpt'
  const credential = chatgpt ? accessToken : apiKey
  let response
  try {
    // A base URL without the trailing slash would resolve 'models' against its last path segment.
    const url = chatgpt ? chatgptCatalog : new URL('models', provider.baseUrl.replace(/\/?$/, '/'))
    response = await fetch(url, {
      headers: { authorization: `Bearer ${credential}`, accept: 'application/json' },
    })
  } catch { return refusal('unreachable') }
  if (!response.ok) return refusal(response.status === 401 || response.status === 403 ? 'unauthorized' : 'unreachable')
  let body
  try { body = await response.json() } catch { return refusal('invalid-catalog') }
  let candidates
  if (chatgpt) {
    if (!record(body) || !Array.isArray(body.models)) return refusal('invalid-catalog')
    // A non-record entry is a broken catalog, not a hidden model. An empty string is a well-formed
    // row with an unusable slug: it travels on so the caller counts it as one skip, not a rejection.
    if (body.models.some(model => !record(model))) return refusal('invalid-catalog')
    const listed = body.models.filter(model => model.visibility === 'list')
    // A hidden model is never offered, so only a listed one needs a name worth displaying.
    if (listed.some(model => !present(model.slug) || !identifier(model.display_name))) return refusal('invalid-catalog')
    candidates = listed.map(model => ({ model: model.slug, name: model.display_name,
      ...(Array.isArray(model.supported_reasoning_levels) ? { levels: catalogLevels(model.supported_reasoning_levels) } : {}) }))
  } else {
    if (!record(body) || !Array.isArray(body.data) || body.data.some(model => !record(model) || !present(model.id))) {
      return refusal('invalid-catalog')
    }
    candidates = body.data.map(model => {
      // An absent list means "unspecified", which the caller defaults to chat; an explicit list that
      // names no chat protocol must survive as empty so the model is never advertised as speakable.
      const declared = Array.isArray(model.supported_endpoints)
      const endpoints = declared ? ['/v1/responses', '/v1/chat/completions'].filter(path => model.supported_endpoints.includes(path)) : undefined
      // The plan marker is the catalog's own claim about the route's authentication, never a
      // property of the model id, whose shape carries no credential information.
      return { model: model.id, name: model.id, ...(model.siwc === true ? { siwc: true } : {}), ...(Array.isArray(model.supported_reasoning_levels) ? { levels: catalogLevels(model.supported_reasoning_levels) } : {}), ...(declared ? { endpoints } : {}) }
    })
  }
  // Any supplied credential, not just the one this request used: a catalog field that echoes either escapes.
  if (candidates.some(({ model, name }) => [apiKey, accessToken].some(credential => echoes(model, credential) || echoes(name, credential)))) {
    return refusal('invalid-catalog')
  }
  return { ok: true, candidates }
}
