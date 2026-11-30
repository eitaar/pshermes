import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import * as oidc from 'openid-client'
import { authError } from './central-auth-store.js'

const issuer = 'https://auth.openai.com'
const authorize = issuer + '/api/accounts/authorize'
const tokenEndpoint = issuer + '/api/accounts/oauth/token'
const resource = 'https://api.openai.com/v1'
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
const nonempty = value => typeof value === 'string' && value.length > 0 && value.length <= 65536
const bound = (signal, ms) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)
function trusted(value) {
  try {
    const url = new URL(value)
    if (url.origin !== issuer || url.username || url.password || url.hash || url.search) throw authError('provider-invalid')
    return url.href
  } catch { throw authError('provider-invalid') }
}

/** OpenAI-specific public-client flow; no bearer export or automatic browser launch. */
export function createSiwcProvider({ fetch: transport = globalThis.fetch } = {}) {
  function transportFor(signal) {
    return async (input, options = {}) => {
      const url = trusted(String(input))
      const response = await transport(url, { ...options, redirect: 'error',
        signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal })
      if (response.status >= 300 && response.status < 400) throw authError('provider-invalid')
      const reader = response.body?.getReader()
      const chunks = []
      let length = 0
      try {
        if (reader) for (;;) {
          signal.throwIfAborted()
          const { done, value } = await reader.read()
          if (done) break
          length += value.byteLength
          if (length > 128 * 1024) throw authError('provider-invalid')
          chunks.push(value)
        }
      } finally { await reader?.cancel().catch(() => {}) }
      const headers = new Headers(response.headers)
      headers.delete('content-length'); headers.delete('content-encoding')
      return new Response(length ? Buffer.concat(chunks) : null, { status: response.status, headers })
    }
  }
  async function metadata(fetch) {
    const response = await fetch(issuer + '/.well-known/openid-configuration')
    if (!response.ok) throw authError('provider-invalid')
    const data = await response.json()
    if (data.issuer !== issuer || data.authorization_endpoint !== authorize || data.token_endpoint !== tokenEndpoint) throw authError('provider-invalid')
    return { issuer, authorization_endpoint: authorize, token_endpoint: tokenEndpoint,
      jwks_uri: trusted(data.jwks_uri), revocation_endpoint: trusted(data.revocation_endpoint),
      id_token_signing_alg_values_supported: ['RS256'] }
  }
  function configuration(server, clientId, fetch) {
    const config = new oidc.Configuration(server, clientId, { id_token_signed_response_alg: 'RS256' }, oidc.None())
    config[oidc.customFetch] = fetch
    config.timeout = 10
    oidc.enableNonRepudiationChecks(config)
    return config
  }
  function tokens(response, previous) {
    if (!nonempty(response.access_token) || response.token_type?.toLowerCase() !== 'bearer'
      || !Number.isSafeInteger(response.expires_in) || response.expires_in <= 0 || response.expires_in > 3600
      || !nonempty(response.scope) || !nonempty(response.id_token ?? previous?.idToken)) throw authError('provider-invalid')
    const scopes = response.scope.split(/\s+/).filter(Boolean)
    if (!nonempty(response.refresh_token) && (response.refresh_token !== undefined || scopes.includes('chatgpt.tokens.use.direct'))) throw authError('provider-invalid')
    let earliest = null
    if (response.earliest_refresh_at !== undefined) {
      // OpenAI's local DevKit converts numeric earliest_refresh_at from UNIX seconds.
      const value = response.earliest_refresh_at
      if (typeof value === 'number' && Number.isSafeInteger(value)) earliest = value * 1000
      else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) earliest = Date.parse(value)
      else throw authError('provider-invalid')
      if (!Number.isSafeInteger(earliest) || earliest < 0) throw authError('provider-invalid')
    }
    return { accessToken: response.access_token, refreshToken: response.refresh_token ?? null,
      idToken: response.id_token ?? previous.idToken, expiresAt: Date.now() + response.expires_in * 1000,
      scopes, earliestRefreshAt: earliest }
  }
  async function safe(fn) {
    try { return await fn() } catch (error) {
      // A verified-subject refusal is a deliberate post-verification decision, not a transport failure.
      if (error?.code === 'auth/identity-mismatch') throw error
      throw authError('provider-failed')
    }
  }
  return {
    login: ({ registration, hostId, onAuthorization, onRegistration, signal } = {}) => safe(async () => {
      signal = bound(signal, 600000)
      signal.throwIfAborted()
      if (!/^urn:uuid:[0-9a-f-]{36}$/.test(hostId) || typeof onAuthorization !== 'function') throw authError('arguments-invalid')
      const fetch = transportFor(signal)
      const serverMetadata = await metadata(fetch)
      const state = oidc.randomState()
      const nonce = oidc.randomNonce()
      const verifier = oidc.randomPKCECodeVerifier()
      let resolveCallback, rejectCallback
      const received = new Promise((resolve, reject) => { resolveCallback = resolve; rejectCallback = reject })
      // Attach before presenting the URL so a rejected callback cannot become unhandled.
      received.catch(() => {})
      let redirect
      const server = createServer({ maxHeaderSize: 16384, requestTimeout: 5000, headersTimeout: 5000 }, (request, response) => {
        try {
          if (request.method !== 'GET' || request.headers.host !== new URL(redirect).host || (request.url?.length ?? 0) > 8192) throw authError('callback-invalid')
          const url = new URL(request.url, redirect)
          if (url.origin !== new URL(redirect).origin || url.pathname !== '/auth/callback') { response.writeHead(404); response.end(); return }
          for (const key of new Set(url.searchParams.keys())) if (url.searchParams.getAll(key).length !== 1) throw authError('callback-invalid')
          if (url.searchParams.get('state') !== state || url.searchParams.has('error') || !nonempty(url.searchParams.get('code'))) throw authError('callback-invalid')
          const clientId = url.searchParams.get('client_id') ?? registration?.clientId
          if (!/^[a-zA-Z0-9_-]{1,200}$/.test(clientId ?? '') || clientId === 'dynamic_agent_client' || (registration && clientId !== registration.clientId)) throw authError('callback-invalid')
          response.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
          response.end('Authorization received. Return to pshermes for the result.')
          resolveCallback({ url, clientId })
        } catch {
          response.writeHead(400, { 'content-type': 'text/plain', 'cache-control': 'no-store' })
          response.end('Authorization callback rejected.')
          rejectCallback(authError('callback-invalid'))
        }
      })
      const aborted = () => rejectCallback(authError('cancelled'))
      signal.addEventListener('abort', aborted, { once: true })
      try {
        server.listen(0, '127.0.0.1')
        await once(server, 'listening', { signal })
        redirect = `http://127.0.0.1:${server.address().port}/auth/callback`
        const url = new URL(authorize)
        url.search = new URLSearchParams({ client_id: registration?.clientId ?? 'dynamic_agent_client', ext_agent_host_id: hostId,
          response_type: 'code', redirect_uri: redirect, scope, resource, state, nonce,
          code_challenge_method: 'S256', code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
          ...(registration ? {} : { agent_name_hint: 'pshermes' }),
          ...(registration?.tokens?.idToken ? { id_token_hint: registration.tokens.idToken } : {}) }).toString()
        const notified = Promise.resolve().then(() => onAuthorization(url.href))
        const result = await Promise.race([received, notified.then(() => received)])
        signal.throwIfAborted()
        await onRegistration?.(result.clientId)
        signal.throwIfAborted()
        const config = configuration(serverMetadata, result.clientId, fetch)
        const response = await oidc.authorizationCodeGrant(config, result.url,
          { expectedState: state, expectedNonce: nonce, pkceCodeVerifier: verifier }, { resource })
        const claims = response.claims()
        if (!claims || !nonempty(claims.sub) || (registration && ((registration.subject !== null && claims.sub !== registration.subject) || claims.iss !== registration.issuer))) throw authError('identity-mismatch')
        return { clientId: result.clientId, issuer: claims.iss, subject: claims.sub,
          email: typeof claims.email === 'string' ? claims.email : '', tokens: tokens(response) }
      } finally {
        signal.removeEventListener('abort', aborted)
        server.closeAllConnections()
        if (server.listening) await new Promise(resolve => server.close(resolve))
      }
    }),
    refresh: (record, signal) => safe(async () => {
      signal = bound(signal, 12000)
      const fetch = transportFor(signal)
      const config = configuration(await metadata(fetch), record.clientId, fetch)
      const response = await oidc.refreshTokenGrant(config, record.tokens.refreshToken, { resource })
      const claims = response.claims()
      if (claims && (claims.sub !== record.subject || claims.iss !== record.issuer)) throw authError('identity-mismatch')
      return tokens({ ...response, scope: response.scope ?? record.tokens.scopes.join(' ') }, record.tokens)
    }),
    revoke: (record, signal) => safe(async () => {
      signal = bound(signal, 4000)
      const fetch = transportFor(signal)
      const endpoint = (await metadata(fetch)).revocation_endpoint
      for (let attempt = 0; attempt < 2; attempt++) {
        let response
        try {
          response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: record.tokens.refreshToken, token_type_hint: 'refresh_token', client_id: record.clientId }) })
        } catch { if (attempt || signal.aborted) throw authError('revocation-unconfirmed') }
        if (response?.status === 200) return true
        if (response && response.status < 500) throw authError('revocation-unconfirmed')
        if (!attempt) await delay(100, undefined, { signal })
      }
      throw authError('revocation-unconfirmed')
    }),
  }
}
