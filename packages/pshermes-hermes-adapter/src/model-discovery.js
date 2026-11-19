/** Fixed refusal copies; the provider's own response text never leaves this module. */
export const discoveryCopies = {
  unreachable: '候補の取得に失敗しました。エンドポイントと資格を確認してください',
  unauthorized: '候補の取得に失敗しました。資格が拒否されました',
  invalidCatalog: '候補の取得に失敗しました。応答形式を確認してください',
}

const chatgptCatalog = 'https://api.openai.com/v1/models'
const refusal = reason => ({ ok: false, reason })
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const identifier = value => typeof value === 'string' && value.length > 0

/** Pure catalog read: the caller supplies the credential and the transport. */
export async function discoverProviderModels({ provider, apiKey, accessToken, fetch }) {
  const chatgpt = provider?.auth === 'chatgpt'
  let response
  try {
    // A base URL without the trailing slash would resolve 'models' against its last path segment.
    const url = chatgpt ? chatgptCatalog : new URL('models', provider.baseUrl.replace(/\/?$/, '/'))
    response = await fetch(url, {
      headers: { authorization: `Bearer ${chatgpt ? accessToken : apiKey}`, accept: 'application/json' },
    })
  } catch { return refusal('unreachable') }
  if (!response.ok) return refusal(response.status === 401 || response.status === 403 ? 'unauthorized' : 'unreachable')
  let body
  try { body = await response.json() } catch { return refusal('invalid-catalog') }
  if (chatgpt) {
    if (!record(body) || !Array.isArray(body.models)) return refusal('invalid-catalog')
    if (body.models.some(model => !record(model) || !identifier(model.slug))) return refusal('invalid-catalog')
    return { ok: true, candidates: body.models.filter(model => model.visibility === 'list')
      .map(model => ({ model: model.slug, name: identifier(model.display_name) ? model.display_name : model.slug })) }
  }
  if (!record(body) || !Array.isArray(body.data) || body.data.some(model => !record(model) || !identifier(model.id))) {
    return refusal('invalid-catalog')
  }
  return { ok: true, candidates: body.data.map(model => ({ model: model.id, name: model.id })) }
}
