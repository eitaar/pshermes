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
    subject: 'subject-1',
    async login({ registration, onRegistration, onAuthorization }) {
      const clientId = registration?.clientId ?? 'oaiapp_fixture_' + ++sequence
      await onRegistration(clientId)
      await onAuthorization?.(authorization)
      return { clientId, issuer: 'https://auth.openai.com', subject: provider.subject, email: 'owner@example.test',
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
  const login = async registrationId => auth.login({ registrationId, expectedGeneration: (await auth.status()).generation })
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
  assert.deepEqual(result.body, { error: 'Authentication changed in another operation. Reload and try again.' })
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
  const second = await f.login(first.active)
  assert.equal(second.active, first.active)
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
  const second = await f.login(first.active)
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
        status: async () => ({ state: 'stored', generation: String(reads), active: 'fixture' }),
        binding: async () => ({ generation: String(++reads), registrationId: 'fixture', clientId: 'fixture-client', subject: 'fixture-subject' }),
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

for (const [operation, code, message] of [
  ['login', 'login-busy', 'A sign-in is already in progress. Try again after it finishes.'],
  ['logout', 'registration-missing', 'No active registration. Reload the authentication status.'],
]) test(`dashboard ${code} returns only the fixed allowlisted conflict body`, async () => {
  const request = routes('unused', { createAuth: async () => ({
    status: async () => ({ generation: 'private-generation' }),
    [operation]: async () => { throw Object.assign(authError(code), { message: 'private-account-diagnostic' }) },
  }) })
  const result = await request(operation, operation === 'login' ? { consent: true } : {})
  assert.equal(result.status, 409)
  redacted(result.body, true)
  assert.deepEqual(result.body, { error: message })
})

test('central binding is an exact private identity snapshot and performs no writes or lock acquisition', async t => {
  const f = await fixture(t)
  await assert.rejects(f.auth.binding(), { code: 'auth/login-required' })
  const signed = await f.login()
  const before = await fs.readFile(join(f.directory, '.pshermes-auth', 'state.json'), 'utf8')
  for (const method of ['mkdir', 'writeFile', 'rename', 'open']) {
    t.mock.method(fs, method, () => assert.fail(`binding must not call ${method}`))
  }
  const binding = await f.auth.binding()
  assert.deepEqual(Object.keys(binding).sort(), ['clientId', 'generation', 'registrationId', 'subject'])
  assert.deepEqual(binding, { generation: signed.generation, registrationId: signed.active,
    clientId: 'oaiapp_fixture_1', subject: 'subject-1' })
  assert.equal(await fs.readFile(join(f.directory, '.pshermes-auth', 'state.json'), 'utf8'), before)
  assert.deepEqual((await fs.readdir(join(f.directory, '.pshermes-auth'))).sort(), ['state.json'])
})

for (const subject of ['subject-1', 'subject-2']) test(`native refuses new client with ${subject === 'subject-1' ? 'same' : 'different'} provider subject without retry`, async t => {
  const f = await fixture(t)
  await f.login()
  const admitted = await f.auth.binding()
  const authority = await initializeHostAuthentication(f.directory, { createAuth: f.createAuth })
  await authority.admit()
  f.provider.subject = subject
  await f.login()
  const current = await f.auth.binding()
  assert.notEqual(current.clientId, admitted.clientId)
  assert.equal(current.subject === admitted.subject, subject === 'subject-1')
  const resolve = t.mock.method(f.auth, 'resolve')
  for (const method of ['admit', 'preflight']) {
    await assert.rejects(authority[method](), error => {
      assert.equal(error.code, 'auth/account-changed')
      assert.equal(error.message, 'The signed-in account changed. Start an explicit new session to continue.')
      for (const value of [admitted.subject, admitted.clientId, admitted.registrationId,
        current.subject, current.clientId, current.registrationId, f.directory]) assert(!error.message.includes(value))
      return true
    })
  }
  assert.equal(resolve.mock.callCount(), 2, 'one failed resolution per call, no replacement credential request')
})

test('native refuses a changed subject even when clientId is unchanged', async () => {
  const original = { generation: 'first', registrationId: 'registration-a', clientId: 'same-client', subject: 'subject-a' }
  let current = original
  let resolves = 0
  const authority = await initializeHostAuthentication('unused', { createAuth: async () => ({
    binding: async () => ({ ...current }),
    status: async () => ({ generation: current.generation, active: current.registrationId, state: 'stored' }),
    resolve: async () => { resolves++; throw authError('adoption-required') },
  }) })
  current = { ...original, generation: 'second', subject: 'subject-b' }
  await assert.rejects(authority.admit(), { code: 'auth/account-changed',
    message: 'The signed-in account changed. Start an explicit new session to continue.' })
  assert.equal(resolves, 1)
})
