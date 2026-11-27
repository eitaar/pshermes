import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { createSiwcProvider } from '@pshermes/provider/siwc-auth-provider'
import { createCentralAuth } from '@pshermes/provider/central-auth'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { routes } from '../fixtures/dashboard-auth.mjs'

const issuer = 'https://auth.openai.com'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256', use: 'sig' }
function jwt(claims) {
  const encoded = [ { alg: 'RS256', kid: 'fixture' }, claims ].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')
  return encoded + '.' + sign('RSA-SHA256', Buffer.from(encoded), privateKey).toString('base64url')
}
function fixture(options = {}) {
  let authorization
  const requests = []
  let revocations = 0
  const fetcher = async (input, init = {}) => {
    const url = String(input)
    requests.push({ url, body: init.body && new URLSearchParams(init.body) })
    if (url.endsWith('/.well-known/openid-configuration')) return Response.json({ issuer,
      authorization_endpoint: issuer + '/api/accounts/authorize', token_endpoint: issuer + '/api/accounts/oauth/token',
      jwks_uri: issuer + '/jwks', revocation_endpoint: issuer + '/revoke', id_token_signing_alg_values_supported: ['RS256'] })
    if (url.endsWith('/jwks')) return Response.json({ keys: [jwk] })
    if (url.endsWith('/oauth/token')) {
      if (options.responseBody !== undefined) return new Response(options.responseBody, { headers: { 'content-type': 'application/json' } })
      const body = new URLSearchParams(init.body)
      assert.equal(body.get('client_id'), 'oaiapp_fixture')
      assert.equal(body.get('resource'), 'https://api.openai.com/v1')
      assert.equal(body.has('client_secret'), false)
      if (body.get('grant_type') === 'authorization_code') {
        assert.equal(body.get('redirect_uri'), authorization.searchParams.get('redirect_uri'))
        assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), authorization.searchParams.get('code_challenge'))
      }
      const time = Math.floor(Date.now() / 1000)
      const id = jwt({ iss: issuer, sub: 'verified-user', aud: 'oaiapp_fixture', exp: time + 3600, iat: time,
        nonce: authorization?.searchParams.get('nonce'), email: 'owner@example.test', ...options.claims })
      return Response.json({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', id_token: id,
        token_type: 'Bearer', expires_in: 3600, scope: 'openid profile chatgpt.tokens.use.direct', ...options.token,
        ...(body.get('grant_type') === 'refresh_token' ? options.refreshToken : {}) })
    }
    if (url.endsWith('/revoke')) return new Response(null, { status: ++revocations <= (options.revokeFailures ?? 0) ? (options.revokeStatus ?? 503) : 200 })
    throw new Error('unexpected outbound target')
  }
  return { provider: createSiwcProvider({ fetch: fetcher }), requests,
    onAuthorization: async value => {
      authorization = new URL(value)
      assert.equal(authorization.origin, issuer)
      assert.equal(authorization.searchParams.get('agent_name_hint'), options.returning ? null : 'pshermes')
      const callback = new URL(authorization.searchParams.get('redirect_uri'))
      assert.equal(callback.hostname, '127.0.0.1')
      callback.search = new URLSearchParams({ code: 'synthetic-code', state: authorization.searchParams.get('state'),
        ...(options.returning ? {} : { client_id: 'oaiapp_fixture' }), ...options.callback }).toString()
      if (options.duplicateState) callback.searchParams.append('state', authorization.searchParams.get('state'))
      await fetch(callback)
    } }
}

test('new SIWC registration validates a real signed ID token through loopback and keeps issued identity', async () => {
  const f = fixture()
  let issued
  const result = await f.provider.login({ hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: f.onAuthorization,
    onRegistration: id => { issued = id; assert(!f.requests.some(request => request.url.endsWith('/oauth/token'))) } })
  assert.equal(issued, 'oaiapp_fixture')
  assert.equal(result.subject, 'verified-user')
  assert.equal(result.clientId, 'oaiapp_fixture')
  assert.equal(result.tokens.refreshToken, 'synthetic-refresh')
  assert(f.requests.some(request => request.url.endsWith('/jwks')))
})

for (const [name, options] of Object.entries({
  state: { callback: { state: 'wrong-secret-state' } },
  issuer: { claims: { iss: 'https://evil.example' } },
  audience: { claims: { aud: 'foreign-client' } },
  nonce: { claims: { nonce: 'wrong-nonce' } },
  expired: { claims: { exp: 1 } },
  signature: { token: { id_token: jwt({ sub: 'wrong' }).slice(0, -12) + 'abcdefghijkl' } },
  missingClient: { callback: { client_id: '' } },
  invalidEarlyRefresh: { token: { earliest_refresh_at: {} } },
  badExpiry: { token: { expires_in: -1 } },
})) {
  test(`SIWC rejects ${name} without leaking provider/callback details`, async () => {
    const f = fixture(options)
    await assert.rejects(f.provider.login({ hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: f.onAuthorization }),
      { message: 'auth/provider-failed' })
    if (['state', 'missingClient'].includes(name)) assert(!f.requests.some(request => request.url.endsWith('/oauth/token')))
  })
}

test('returning registration reuses client and rejects another verified subject or client', async () => {
  const registration = { clientId: 'oaiapp_fixture', subject: 'verified-user', issuer, tokens: { idToken: 'saved-id-hint' } }
  const good = fixture({ returning: true })
  assert.equal((await good.provider.login({ registration, hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: good.onAuthorization })).subject, 'verified-user')
  // A different verified subject is a deliberate post-verification refusal, so its own code reaches the caller.
  const other = fixture({ returning: true, claims: { sub: 'other-user' } })
  await assert.rejects(other.provider.login({ registration, hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: other.onAuthorization }), { code: 'auth/identity-mismatch' })
  // A foreign callback client id is rejected before the token exchange and stays a provider failure.
  const foreign = fixture({ returning: true, callback: { client_id: 'foreign' } })
  await assert.rejects(foreign.provider.login({ registration, hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: foreign.onAuthorization }), { code: 'auth/provider-failed' })
})

test('dashboard login reports a genuine provider identity mismatch as the registration conflict, not a provider failure', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-dashboard-identity-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  let current = fixture()
  const createAuth = async () => createCentralAuth({ directory: join(directory, '.pshermes-auth'),
    provider: current.provider, bootId: async () => 'boot-fixture' })
  const request = routes(directory, { createAuth, openBrowser: url => current.onAuthorization(url) })
  assert.equal((await request('login', { consent: true })).status, 200)
  const auth = await createAuth()
  const before = await auth.status()
  current = fixture({ returning: true, claims: { sub: 'other-user' } })
  const refused = await request('login', { consent: true })
  assert.equal(refused.status, 409)
  assert.deepEqual(refused.body, { error: 'Sign in with the same account as the selected registration.' })
  const after = await auth.status()
  assert.equal(after.generation, before.generation)
  assert.equal(after.registrations.length, before.registrations.length)
})

test('refresh and revocation use the issued public client and fixed resource without scope/client secret', async () => {
  const f = fixture()
  const record = await f.provider.login({ hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: f.onAuthorization })
  const renewed = await f.provider.refresh(record)
  assert.equal(renewed.refreshToken, 'synthetic-refresh')
  const request = f.requests.filter(request => request.url.endsWith('/oauth/token')).at(-1)
  assert.equal(request.body.get('grant_type'), 'refresh_token')
  assert.equal(request.body.get('refresh_token'), 'synthetic-refresh')
  assert.equal(request.body.has('scope'), false)
  assert.equal(await f.provider.revoke(record), true)
  const revoke = f.requests.at(-1)
  assert.equal(revoke.body.get('client_id'), 'oaiapp_fixture')
  assert.equal(revoke.body.get('token'), 'synthetic-refresh')
  assert.equal(revoke.body.get('token_type_hint'), 'refresh_token')
})

test('refresh can omit unchanged scope and ID token without losing the verified registration', async () => {
  const f = fixture({ refreshToken: { scope: undefined, id_token: undefined } })
  const record = await f.provider.login({ hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: f.onAuthorization })
  const refreshed = await f.provider.refresh(record)
  assert.deepEqual(refreshed.scopes, ['openid', 'profile', 'chatgpt.tokens.use.direct'])
  assert.equal(refreshed.idToken, record.tokens.idToken)
})

test('revocation retries a transient error once but never retries a permanent rejection', async () => {
  for (const revokeStatus of [503, 400]) {
    const f = fixture({ revokeFailures: 1, revokeStatus })
    const record = await f.provider.login({ hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: f.onAuthorization })
    if (revokeStatus === 503) assert.equal(await f.provider.revoke(record), true)
    else await assert.rejects(f.provider.revoke(record), { code: 'auth/provider-failed' })
    assert.equal(f.requests.filter(request => request.url.endsWith('/revoke')).length, revokeStatus === 503 ? 2 : 1)
  }
})

test('provider numeric earliest_refresh_at is UNIX seconds, not milliseconds', async () => {
  const f = fixture({ token: { earliest_refresh_at: 1790000000 } })
  const result = await f.provider.login({ hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: f.onAuthorization })
  assert.equal(result.tokens.earliestRefreshAt, 1790000000000)
})

test('identity-only response retains verified identity without manufacturing a renewable grant', async () => {
  const f = fixture({ token: { scope: 'openid profile', refresh_token: undefined } })
  const result = await f.provider.login({ hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: f.onAuthorization })
  assert.equal(result.tokens.refreshToken, null)
  assert.deepEqual(result.tokens.scopes, ['openid', 'profile'])
})

test('duplicate callbacks and oversized or malformed token responses leave central credentials byte-identical', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-provider-integration-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = join(root, 'auth')
  const good = fixture()
  const auth = await createCentralAuth({ directory, provider: good.provider, bootId: async () => 'boot-fixture' })
  const signed = await auth.login({ expectedGeneration: (await auth.status()).generation, onAuthorization: good.onAuthorization })
  const file = join(directory, 'state.json')
  const before = await fs.readFile(file, 'utf8')
  for (const options of [{ duplicateState: true }, { responseBody: 'private-token-not-json' }, { responseBody: 'x'.repeat(131073) }]) {
    const f = fixture({ ...options, returning: true })
    const attempt = await createCentralAuth({ directory, provider: f.provider, bootId: async () => 'boot-fixture' })
    await assert.rejects(attempt.login({ registrationId: signed.active, expectedGeneration: signed.generation, onAuthorization: f.onAuthorization }), { message: 'auth/provider-failed' })
    assert.equal(await fs.readFile(file, 'utf8'), before)
    if (options.duplicateState) assert(!f.requests.some(request => request.url.endsWith('/oauth/token')))
  }
})

test('login cancellation closes its listener; discovery cannot redirect credentials', async () => {
  const f = fixture()
  const controller = new AbortController()
  let callback
  await assert.rejects(f.provider.login({ hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', signal: controller.signal,
    onAuthorization: url => { callback = new URL(url).searchParams.get('redirect_uri'); controller.abort() } }), { code: 'auth/provider-failed' })
  await assert.rejects(fetch(callback))
  const foreign = createSiwcProvider({ fetch: async () => Response.json({ issuer, authorization_endpoint: issuer + '/api/accounts/authorize',
    token_endpoint: 'https://evil.example/token', jwks_uri: issuer + '/jwks', revocation_endpoint: issuer + '/revoke' }) })
  await assert.rejects(foreign.login({ hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', onAuthorization: () => assert.fail('foreign discovery accepted') }), { code: 'auth/provider-failed' })
})
