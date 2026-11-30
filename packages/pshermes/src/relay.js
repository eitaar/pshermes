import { siwcBase } from './siwc-bridge.js'
import { verifySiwcStream } from './siwc-stream.js'

export const refusal = (reason, status) => Response.json({ error: { type: `pshermes/${reason}`, message: reason } }, { status })

export async function relay({ connection, model, registrationId }, route, input, signal, siwc, transport) {
  const plan = connection.auth === 'siwc'
  let key = connection.apiKey
  if (plan) {
    if (connection.baseUrl !== siwcBase || route !== 'responses' || input.stream !== true || input.store !== false) return refusal('invalid-siwc-request', 400)
    try { key = (await siwc.authorize({ registrationId, signal })).accessToken }
    catch (error) {
      if (['auth/account-changed', 'auth/adoption-required'].includes(error?.code)) return refusal('account-changed', 409)
      if (['auth/login-required', 'auth/reauth-required'].includes(error?.code)) return refusal('sign-in-required', 401)
      return refusal('credential-unavailable', 503)
    }
  }
  const url = plan ? `${siwcBase}/responses` : `${connection.baseUrl}/${route}`
  const body = { ...input, model }
  if (plan && Array.isArray(body.input) && Array.isArray(body.tools) && body.tools.length && body.tools.every(tool => tool?.type === 'function')) {
    body.input = [{ type: 'additional_tools', role: 'developer', tools: body.tools }, ...body.input]
    delete body.tools
  }
  let upstream
  try {
    upstream = await transport(url, { method: 'POST', signal, redirect: 'error',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  } catch { return refusal('upstream-unreachable', 502) }
  if (!upstream.ok) {
    await upstream.body?.cancel()
    return refusal('upstream-rejected', upstream.status >= 400 ? upstream.status : 502)
  }
  const type = upstream.headers.get('content-type') ?? (plan ? 'text/event-stream' : 'application/json')
  if (plan && (!upstream.body || type.split(';')[0].trim().toLowerCase() !== 'text/event-stream')) {
    await upstream.body?.cancel()
    return refusal('invalid-siwc-response', 502)
  }
  return new Response(plan ? verifySiwcStream(upstream.body) : upstream.body, { status: upstream.status, headers: { 'content-type': type } })
}
