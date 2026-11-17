import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { createCentralAuth } from '../src/central-auth.js'
import { authError } from '../src/central-auth-store.js'
import { installDashboardService } from '../src/dashboard-service.js'
import { openOsBrowser } from '../src/account-cli.js'
import { initializeHostAuthentication } from '../src/native-auth.js'

const base = '/api/pshermes/dashboard/auth/'
function routes(directory, deps) {
  const registered = new Map()
  const ctx = { effect: fn => fn(), connection: { fetch: { register(route) {
    assert.deepEqual(route.methods, ['POST'])
    assert.equal(route.requestBody, 'buffered')
    registered.set(route.path, route)
  } } } }
  installDashboardService(ctx, { directory }, deps)
  assert.deepEqual([...registered.keys()].sort(), [base + 'login', base + 'logout'])
  return async (operation, input, contentType = 'application/json', raw = false) => {
    const response = await registered.get(base + operation).fetch(new Request('http://localhost' + base + operation, {
      method: 'POST', headers: { 'content-type': contentType }, body: raw ? input : JSON.stringify(input),
    }))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return { status: response.status, body: await response.json() }
  }
}
function redacted(body, error = false) {
  assert.deepEqual(Object.keys(body).sort(), error ? ['error'] : ['active', 'generation', 'registrations', 'state'])
  if (!error) for (const registration of body.registrations) {
    assert.deepEqual(Object.keys(registration).sort(), ['connected', 'id', 'label', 'pending', 'remoteRevocation'])
  }
  assert.doesNotMatch(JSON.stringify(body), /https:\/\/|secret|token|code|verifier|owner@example|subject-/i)
}
async function fixture(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-dashboard-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  let now = Date.now()
  let sequence = 0
  const authorization = 'https://auth.openai.com/api/accounts/authorize?code_challenge=fixture-verifier'
  const provider = {
    async login({ onRegistration, onAuthorization }) {
      const clientId = 'oaiapp_fixture_' + ++sequence
      await onRegistration(clientId)
      await onAuthorization?.(authorization)
      return { clientId, issuer: 'https://auth.openai.com', subject: 'subject-1', email: 'owner@example.test',
        tokens: { accessToken: 'access-secret', refreshToken: 'refresh-secret', idToken: 'id-secret',
          expiresAt: now + 3600000, scopes: ['openid', 'chatgpt.tokens.use.direct'], earliestRefreshAt: null } }
    },
    refresh: async () => { throw new Error('refresh-secret') },
    revoke: async () => true,
  }
  const auth = await createCentralAuth({ directory: join(directory, '.pshermes-auth'), provider,
    now: () => now, bootId: async () => 'boot-fixture' })
  const createAuth = async options => {
    assert.equal(options.directory, join(directory, '.pshermes-auth'))
    return auth
  }
  const login = async () => auth.login({ expectedGeneration: (await auth.status()).generation })
  return { directory, auth, createAuth, login, provider, authorization, expire: () => { now += 3590000 } }
}

test('dashboard login requires exact consent before opening auth; JSON boundary rejects unsupported input', async () => {
  const request = routes('unused', { createAuth: () => assert.fail('auth must not be opened') })
  for (const input of [{}, { consent: false }, { consent: 'true' }, null, [], { consent: true, provider: 'other' }]) {
    const result = await request('login', input)
    assert.equal(result.status, 400)
    redacted(result.body, true)
  }
  for (const operation of ['login', 'logout']) {
    const malformed = await request(operation, '{', 'application/json', true)
    assert.equal(malformed.status, 400)
    redacted(malformed.body, true)
    const wrongType = await request(operation, {}, 'text/plain')
    assert.equal(wrongType.status, 415)
    redacted(wrongType.body, true)
  }
  const invalidLogout = await request('logout', { expectedGeneration: 'untrusted' })
  assert.equal(invalidLogout.status, 400)
  redacted(invalidLogout.body, true)
})

test('dashboard login uses extracted OS browser and returns only allowlisted status; logout clears local credentials', async t => {
  const f = await fixture(t)
  const before = await f.auth.status()
  assert.equal(typeof openOsBrowser, 'function')
  const opened = []
  const original = childProcess.execFile
  // A plain stub avoids inheriting execFile's custom promisifier (which spawns a real process).
  childProcess.execFile = (binary, args, options, callback) => {
    opened.push({ binary, args, options })
    callback(null, '', '')
  }
  syncBuiltinESMExports()
  t.after(() => { childProcess.execFile = original; syncBuiltinESMExports() })
  const request = routes(f.directory, { createAuth: f.createAuth })
  const signed = await request('login', { consent: true })
  assert.equal(signed.status, 200)
  redacted(signed.body)
  assert.equal(signed.body.state, 'stored')
  assert.notEqual(signed.body.generation, before.generation)
  assert.equal(opened.length, 1)
  assert.equal(opened[0].args.at(-1), f.authorization)
  assert.equal(new URL(opened[0].args.at(-1)).protocol, 'https:')
  const out = await request('logout', {})
  assert.equal(out.status, 200)
  redacted(out.body)
  assert.equal(out.body.state, 'signed-out')
  assert.notEqual(out.body.generation, signed.body.generation)
  assert.equal(out.body.active, null)
  assert.equal(out.body.registrations[0].connected, false)
  assert.equal(out.body.registrations[0].remoteRevocation, 'confirmed')
})

for (const operation of ['login', 'logout']) test(`dashboard ${operation} generation race returns sanitized 409 without retry`, async t => {
  const f = await fixture(t)
  await f.login()
  let calls = 0
  const request = routes(f.directory, { createAuth: async () => ({ status: f.auth.status,
    [operation]: async options => {
      calls++
      await f.login()
      return f.auth[operation](options)
    } }), openBrowser: () => assert.fail('stale login must not start') })
  const result = await request(operation, operation === 'login' ? { consent: true } : {})
  assert.equal(result.status, 409)
  redacted(result.body, true)
  assert.match(result.body.error, /reload/i)
  assert.equal(calls, 1)
  assert.equal((await f.auth.status()).state, 'stored')
})

test('dashboard errors never echo arbitrary provider diagnostics or auth-like error codes', async () => {
  for (const error of [new Error('https://private.invalid/?code=secret owner@example.test'),
    Object.assign(new Error('private'), { code: 'auth/https://private.invalid/secret' })]) {
    const request = routes('unused', { createAuth: async () => { throw error } })
    const result = await request('login', { consent: true })
    assert.equal(result.status, 500)
    redacted(result.body, true)
  }
})

test('dashboard rejects non-SIWC authorization URLs without opening a browser', async t => {
  const f = await fixture(t)
  f.provider.login = async ({ onAuthorization }) => onAuthorization('https://other.invalid/private')
  const request = routes(f.directory, { createAuth: f.createAuth, openBrowser: () => assert.fail('untrusted URL') })
  const result = await request('login', { consent: true })
  assert.equal(result.status, 500)
  redacted(result.body, true)
})

for (const method of ['admit', 'preflight']) test(`native ${method} rebinds generation A to fresh store generation B`, async t => {
  const f = await fixture(t)
  const first = await f.login()
  const authority = await initializeHostAuthentication(f.directory, { createAuth: f.createAuth })
  const second = await f.login()
  assert.notEqual(first.generation, second.generation)
  const result = await authority[method]()
  assert.equal(result.generation, second.generation)
  assert.equal(result.registrationId, second.active)
  assert.equal(await authority.isConfigured(), true)
  assert.equal((await authority.admit()).generation, second.generation)
})

test('native admission does not mutate previously issued credentials or cancel an in-flight turn', async t => {
  const f = await fixture(t)
  const first = await f.login()
  const authority = await initializeHostAuthentication(f.directory, { createAuth: f.createAuth })
  const inFlight = await authority.admit()
  const second = await f.login()
  assert.equal((await authority.admit()).generation, second.generation)
  assert.equal(inFlight.generation, first.generation)
})

test('native admission preserves actual refresh uncertainty and never repeats the refresh', async t => {
  const f = await fixture(t)
  await f.login()
  const authority = await initializeHostAuthentication(f.directory, { createAuth: f.createAuth })
  f.expire()
  await assert.rejects(authority.admit(), { code: 'auth/refresh-uncertain' })
  await assert.rejects(authority.admit(), { code: 'auth/reauth-required' })
})

for (const code of ['adoption-required', 'refresh-uncertain', 'login-required', 'plan-disabled', 'token-expired']) {
  test(`native admission retries only adoption-required once, preserving ${code} error identity`, async () => {
    let reads = 0, resolves = 0, opens = 0
    const error = authError(code)
    const authority = await initializeHostAuthentication('unused', { createAuth: async () => {
      opens++
      return {
        status: async () => ({ state: 'stored', generation: String(++reads), active: 'fixture' }),
        resolve: async ({ expectedGeneration }) => {
          resolves++
          assert.equal(expectedGeneration, String(reads))
          throw error
        },
      }
    } })
    await assert.rejects(authority.admit(), value => value === error)
    assert.equal(opens, 1)
    assert.equal(reads, code === 'adoption-required' ? 2 : 1)
    assert.equal(resolves, code === 'adoption-required' ? 2 : 1)
  })
}

test('native admission after logout fails login-required, not adoption-required', async t => {
  const f = await fixture(t)
  const signed = await f.login()
  const authority = await initializeHostAuthentication(f.directory, { createAuth: f.createAuth })
  await f.auth.logout({ expectedGeneration: signed.generation })
  await assert.rejects(authority.admit(), { code: 'auth/login-required' })
})
