import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { authError } from '../src/central-auth-store.js'
import { installDashboardService } from '../src/dashboard-service.js'
import { openOsBrowser } from '../src/account-cli.js'
import { initializeHostAuthentication, openHostAdmissions } from '../src/native-auth.js'

import { dashboard, routeMethods, routes, fixture } from '../fixtures/dashboard-auth.mjs'

function redacted(body, error = false) {
  assert.deepEqual(Object.keys(body).sort(), error ? ['error'] : ['active', 'generation', 'registrations', 'state'])
  if (!error) for (const registration of body.registrations) {
    assert.deepEqual(Object.keys(registration).sort(), ['connected', 'id', 'label', 'pending', 'remoteRevocation'])
  }
  assert.doesNotMatch(JSON.stringify(body), /https:\/\/|secret|token|code|verifier|owner@example|subject-/i)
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

// The dashboard-first mount: a Host that has no account yet still opens its admissions seam, but
// the object it gets back holds no credential, so nothing is admitted before a login stores one.
test('a dashboard-first host admissions object admits nothing until a login binds it', async t => {
  const f = await fixture(t)
  await assert.rejects(f.auth.binding(), { code: 'auth/login-required' })
  const host = await openHostAdmissions(f.directory, { createAuth: f.createAuth, required: false })
  assert.equal(host.bindingInitiallyMissing, true)
  assert.equal(await host.isConfigured(), false)
  // Only a binding a login stored can unlock admission; anything else is still signed out.
  for (const nonsense of [undefined, null, {}, { generation: 'fixture', registrationId: '' }, { subject: 'subject-1' }]) {
    await assert.rejects(host.forBinding(nonsense), { code: 'auth/login-required' }, JSON.stringify(nonsense))
  }
  // `binding` is the store's own read: it fails exactly as it did before, with no silent fallback.
  await assert.rejects(host.binding(), { code: 'auth/login-required' })
  await f.login()
  const current = await f.auth.binding()
  const authority = await host.forBinding(current)
  assert.equal(typeof authority.admit, 'function')
  assert.equal(await authority.isConfigured(), true)
  assert.equal((await authority.admit()).registrationId, current.registrationId)
  // A second login of the same registration rebinds; the identity stays the one first verified.
  const again = await f.login(current.registrationId)
  assert.notEqual(again.generation, current.generation)
  const rebound = await f.auth.binding()
  assert.equal((await host.forBinding(rebound)).accountIdentity.subject, current.subject)
  // A changed identity inside the generation already bound is still refused. Re-binding a new
  // generation is the login-then-refresh path, so that one is allowed to adopt.
  await assert.rejects(host.forBinding({ ...rebound, subject: 'subject-other' }), { code: 'auth/account-changed' })
})

// The right to mint the first authority is the store's, not the argument's: a binding captured at
// login time and re-supplied after that same store signed out is refused.
test('a dashboard-first host refuses a login-time binding after that store signed out', async t => {
  const f = await fixture(t)
  const signed = await f.login()
  const stale = await f.auth.binding()
  await f.auth.logout({ expectedGeneration: signed.generation })
  await assert.rejects(f.auth.binding(), { code: 'auth/login-required' })
  const host = await openHostAdmissions(f.directory, { createAuth: f.createAuth, required: false })
  await assert.rejects(async () => host.forBinding(stale), { code: 'auth/login-required' })
})

// Only a binding the live store currently holds is admitted; the store's own identity is the one
// the authority carries, so a forged clientId or subject in the argument is still account-changed.
test('a dashboard-first host checks a supplied binding against the live store', async t => {
  const f = await fixture(t)
  // Mounted before any account exists, so this is the unbound object under test.
  const host = await openHostAdmissions(f.directory, { createAuth: f.createAuth, required: false })
  await f.login()
  const current = await f.auth.binding()
  const authority = await host.forBinding(current)
  assert.deepEqual(authority.accountIdentity, { clientId: current.clientId, subject: current.subject })
  assert.equal((await authority.admit()).registrationId, current.registrationId)
  for (const forged of [{ ...current, clientId: 'oaiapp_forged' }, { ...current, subject: 'subject-forged' }]) {
    await assert.rejects(async () => host.forBinding(forged), { code: 'auth/account-changed' }, JSON.stringify(forged))
  }
  // A binding from another store generation is not this store's binding.
  await assert.rejects(async () => host.forBinding({ ...current, generation: 'generation-forged' }), { code: 'auth/login-required' })
})

// `required` defaults keep every existing call site fail-closed.
test('host admissions still refuses a signed-out store when the binding is required', async t => {
  const f = await fixture(t)
  await assert.rejects(openHostAdmissions(f.directory, { createAuth: f.createAuth }), { code: 'auth/login-required' })
  await assert.rejects(openHostAdmissions(f.directory, { createAuth: f.createAuth, required: true }), { code: 'auth/login-required' })
})

// Only login-required is a dashboard-first condition: other store states stay failures.
test('host admissions reports a non-signed-out store failure even when the binding is optional', async () => {
  for (const code of ['auth/store-invalid', 'auth/permissions', 'auth/boot-unavailable']) {
    await assert.rejects(openHostAdmissions('unused', { required: false,
      createAuth: async () => ({ binding: async () => { throw authError(code.slice(5)) } }) }), { code })
  }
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

const plantedKey = 'sk-proj-dashboard-real-looking-7834abcd'
const plantedToken = 'eyJhbGciOiJSUzI1NiJ9.dashboard-private-token.signature'
const modelDefinition = { provider: 'example', model: 'basic', capabilities: {
  input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } }
const providerDefinition = { id: 'second', baseUrl: 'https://second.invalid/v1', api: 'openai-completions', apiKeyEnv: 'SECOND_KEY' }
const dataRegistry = () => ({ version: 1,
  providers: { example: { baseUrl: 'https://example.invalid/v1', api: 'openai-completions', apiKeyEnv: 'EXAMPLE_KEY' },
    openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' } },
  models: { 'example/basic': modelDefinition },
  defaults: { hermes: 'example/basic', pi: 'example/basic', dsh: 'example/basic' },
  runtimes: { hermes: { directory: '/srv/hermes' }, pi: { directory: '/srv/pi' }, dsh: { configFile: '/srv/dsh/config.yml' } } })
const applied = { ok: true, perRuntime: { hermes: 'applied-hold-remains', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' } }

// Fixed per-position allowlists: new fields at any depth fail, even if not named like a credential.
function allowlistedData(body) {
  const schemas = {
    '': ['error', 'errors', 'ok', 'incomplete', 'committed', 'perRuntime', 'registryValid', 'registry', 'auth', 'pending', 'ready'],
    ready: ['state', 'defect'],
    registry: ['providers', 'models', 'defaults'],
    'registry.providers.*': ['baseUrl', 'api', 'apiKeyEnv', 'auth', 'enabled', 'native'],
    'registry.providers.*.native': ['hermes', 'pi', 'dsh'],
    'registry.models.*': ['provider', 'model', 'name', 'capabilities', 'exclude', 'native'],
    'registry.models.*.capabilities': ['input', 'contextWindow', 'maxTokens', 'reasoning'],
    'registry.models.*.native': ['hermes', 'pi', 'dsh'],
    'registry.models.*.native.*': ['model', 'reasoning'],
    'registry.models.*.native.*.reasoning': ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    'registry.defaults': ['hermes', 'pi', 'dsh'],
    incomplete: ['providerId', 'secretEnv'], 'incomplete[]': ['providerId', 'secretEnv'],
    committed: ['yaml', 'env'], perRuntime: ['hermes', 'pi', 'dsh'], pending: ['hermes', 'pi', 'dsh'],
    auth: ['generation', 'active', 'state', 'registrations'],
    'auth.registrations[]': ['id', 'label', 'pending', 'connected', 'remoteRevocation'],
  }
  const visit = (value, path) => {
    if (Array.isArray(value)) return value.forEach(item => visit(item, path + '[]'))
    if (!value || typeof value !== 'object') return
    if (path === 'registry.providers' || path === 'registry.models') {
      for (const item of Object.values(value)) visit(item, path + '.*')
      return
    }
    if (/^registry\.models\.\*\.native\.(hermes|pi|dsh)$/.test(path)) path = 'registry.models.*.native.*'
    assert(schemas[path], `unexpected object at ${path}`)
    for (const key of Object.keys(value)) {
      assert(schemas[path].includes(key), `unexpected response field ${path}.${key}`)
      visit(value[key], path ? path + '.' + key : key)
    }
  }
  visit(body, '')
  for (const secret of [plantedKey, plantedToken]) assert(!JSON.stringify(body).includes(secret))
}
async function dataFixture(t) {
  const f = await fixture(t)
  const login = f.provider.login
  f.provider.login = async options => {
    const result = await login(options)
    result.tokens.accessToken = plantedToken
    result.tokens.refreshToken = plantedToken
    return result
  }
  await f.login()
  await fs.writeFile(join(f.directory, 'models.yml'), JSON.stringify(dataRegistry()))
  await fs.writeFile(join(f.directory, '.env'), `EXAMPLE_KEY='${plantedKey}'\n`)
  const applyEngine = { requestApply: async () => applied }
  const registered = new Map()
  installDashboardService({ effect: fn => fn(), connection: { fetch: { register(route) {
    assert.equal(route.requestBody, 'buffered')
    assert.deepEqual(route.methods, route.path.endsWith('/registry') ? ['GET', 'POST'] : [routeMethods[route.path.slice(dashboard.length)]])
    registered.set(route.path, route)
  } } } }, { directory: f.directory, applyEngine }, { createAuth: f.createAuth, openBrowser: async () => {} })
  assert.deepEqual([...registered.keys()].sort(), Object.keys(routeMethods).map(path => dashboard + path).sort())
  const request = async (path, input = {}, status = 200, contentType = 'application/json', raw = false) => {
    const method = routeMethods[path]
    const response = await registered.get(dashboard + path).fetch(new Request('http://localhost' + dashboard + path, {
      method, headers: { 'content-type': contentType }, ...(method === 'GET' ? {} : { body: raw ? input : JSON.stringify(input) }),
    }))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.status, status, path)
    const body = await response.json()
    // Auth has the same projection as overview.auth, not a separate response schema.
    allowlistedData(path.startsWith('auth/') && !body.error ? { auth: body } : body)
    if (status !== 200) assert.equal(typeof body.error, 'string')
    return body
  }
  return { ...f, request, applyEngine, registered }
}

test('dashboard overview reports the readiness state and only a validation defect', async t => {
  const f = await dataFixture(t)
  // The fixture mounts with no explicit state, which is an applied configuration.
  assert.deepEqual((await f.request('overview')).ready, { state: 'active' })
  const states = [{ state: 'uninitialized' },
    { state: 'stale' },
    { state: 'validation', defect: 'Model configuration: providers: invalid object or unknown field' }]
  for (const ready of states) {
    const registered = new Map()
    installDashboardService({ effect: fn => fn(), connection: { fetch: { register(route) { registered.set(route.path, route) } } } },
      { directory: f.directory, applyEngine: f.applyEngine, ready }, { createAuth: f.createAuth, openBrowser: async () => {} })
    const response = await registered.get(dashboard + 'overview').fetch(new Request('http://localhost' + dashboard + 'overview'))
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.deepEqual(body.ready, ready)
    allowlistedData(body)
  }
})

test('dashboard overview reads current registry, incomplete credentials, holds and redacted auth', async t => {
  const f = await dataFixture(t)
  const first = await f.request('overview')
  assert.equal(first.registryValid, true)
  const { providers, models, defaults } = dataRegistry()
  assert.deepEqual(first.registry, { providers, models, defaults })
  assert.equal(first.auth.state, 'stored')
  assert.deepEqual(first.pending, { hermes: 'none', pi: 'none', dsh: 'none' })
  await f.request('providers', providerDefinition)
  assert.deepEqual((await f.request('overview')).incomplete, [{ providerId: 'second', secretEnv: 'SECOND_KEY' }])
  await fs.writeFile(join(f.directory, 'models.yml'), '{')
  const invalid = await f.request('overview')
  assert.equal(invalid.registryValid, false)
  assert.equal(invalid.registry, null)
})

test('dashboard provider and secret routes persist credentials without readback and resolve provider IDs', async t => {
  const f = await dataFixture(t)
  assert.deepEqual(await f.request('providers', { ...providerDefinition, secret: plantedKey }), { ok: true, incomplete: false })
  assert.deepEqual(await f.request('providers/secret', { providerId: 'second', value: plantedKey }), { ok: true })
  assert((await fs.readFile(join(f.directory, '.env'), 'utf8')).includes(`SECOND_KEY='${plantedKey}'`))
  await f.request('providers/secret', { providerId: 'absent', value: plantedKey }, 404)
  await f.request('providers/secret', { providerId: 'openai', value: plantedKey }, 400)
  await f.request('providers/secret', { providerId: 'constructor', value: plantedKey }, 404)
  await f.request('providers', providerDefinition, 400)
})

test('dashboard model add, update, defaults and remove routes change the canonical registry', async t => {
  const f = await dataFixture(t)
  const model = { id: 'example/second', ...modelDefinition, model: 'second' }
  assert.deepEqual(await f.request('models', model), { ok: true })
  assert.deepEqual(await f.request('models/update', { ...model, name: 'Updated' }), { ok: true })
  assert.deepEqual(await f.request('defaults', { harness: 'pi', id: model.id }), { ok: true })
  await f.request('models/remove', { id: model.id }, 400) // Still the Pi default.
  await f.request('defaults', { harness: 'pi', id: 'example/basic' })
  assert.deepEqual(await f.request('models/remove', { id: model.id }), { ok: true })
  await f.request('models/update', model, 404)
  await f.request('models/remove', { id: model.id }, 404)
  assert.deepEqual((await f.request('overview')).pending, { hermes: 'model', pi: 'model', dsh: 'model' })
})

test('dashboard registry repair accepts only source and apply preserves all runtime outcomes', async t => {
  const f = await dataFixture(t)
  await fs.writeFile(join(f.directory, 'models.yml'), '{')
  assert.deepEqual(await f.request('registry', { source: JSON.stringify(dataRegistry()) }), { ok: true })
  assert.equal((await f.request('overview')).registryValid, true)
  assert.deepEqual(await f.request('apply'), applied)
  for (const message of ['Configuration apply is already running', 'Managed runtimes must be idle before applying configuration']) {
    f.applyEngine.requestApply = async () => ({ ok: false, error: message })
    await f.request('apply', {}, 409)
  }
  f.applyEngine.requestApply = async () => ({ ok: false, error: plantedToken })
  await f.request('apply', {}, 400)
  f.applyEngine.requestApply = async () => ({ ok: false, error: plantedToken, committed: true })
  assert.equal((await f.request('apply', {}, 500)).committed, true)
  f.applyEngine.requestApply = async () => { throw new Error(plantedKey) }
  await f.request('apply', {}, 500)
})

test('dashboard every mutation rejects non-JSON, malformed JSON, non-objects and unknown fields', async t => {
  const f = await dataFixture(t)
  for (const path of Object.keys(routeMethods).filter(path => path !== 'overview')) {
    await f.request(path, {}, 415, 'text/plain')
    await f.request(path, '{', 400, 'application/json', true)
    for (const input of [null, [], { unexpected: plantedToken }]) await f.request(path, input, 400)
  }
  const invalid = {
    providers: [{ ...providerDefinition, enabled: 'yes' }, { ...providerDefinition, native: { unknown: plantedToken } }],
    'providers/secret': [{ providerId: 'example', value: 42 }, { providerId: 'example', value: '' }],
    models: [{ id: 1, ...modelDefinition }, { id: 'bad', ...modelDefinition, capabilities: { ...modelDefinition.capabilities, extra: plantedKey } }],
    'models/update': [{ id: 'example/basic' }], 'models/remove': [{ id: 1 }],
    defaults: [{ harness: 'other', id: 'example/basic' }, { harness: 'pi', id: 1 }],
    registry: [{ source: 42 }, { yaml: 'source' }, { source: plantedKey }], apply: [{ force: true }],
  }
  for (const [path, inputs] of Object.entries(invalid)) for (const input of inputs) await f.request(path, input, 400)
})

test('dashboard redaction allowlist covers every owned route and 400/404/409/415/500 with real stored secrets', async t => {
  const f = await dataFixture(t)
  assert((await fs.readFile(join(f.directory, '.pshermes-auth', 'state.json'), 'utf8')).includes(plantedToken))
  await f.request('overview')
  await f.request('providers', providerDefinition)
  await f.request('providers/secret', { providerId: 'second', value: plantedKey })
  const model = { id: 'example/second', ...modelDefinition, model: 'second' }
  await f.request('models', model)
  await f.request('models/update', model)
  await f.request('models/remove', { id: model.id })
  await f.request('defaults', { harness: 'pi', id: 'example/basic' })
  await f.request('registry', { source: JSON.stringify(dataRegistry()) })
  await f.request('apply')
  await f.request('auth/login', { consent: true })
  await f.request('auth/logout')
  await f.request('registry', { source: plantedKey }, 400)
  await f.request('providers/secret', { providerId: 'absent', value: plantedKey }, 404)
  await f.request('models', {}, 415, 'text/plain')
  f.applyEngine.requestApply = async () => ({ ok: false, error: 'Configuration apply is already running' })
  await f.request('apply', {}, 409)
  f.applyEngine.requestApply = async () => { throw new Error(plantedToken) }
  await f.request('apply', {}, 500)
  await fs.writeFile(join(f.directory, '.pshermes-pending.json'), plantedKey)
  await f.request('overview', {}, 500)
})

test('dashboard preserves YAML-first partial registration and committed mutation failures', async t => {
  const f = await dataFixture(t)
  const rename = fs.rename
  const mocked = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === join(f.directory, '.env')) throw new Error(plantedKey)
    return rename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports() })
  assert.deepEqual(await f.request('providers', { ...providerDefinition, secret: plantedKey }), {
    ok: true, incomplete: { providerId: 'second', secretEnv: 'SECOND_KEY' }, committed: { yaml: true, env: false },
  })
  const failedSecret = await f.request('providers/secret', { providerId: 'second', value: plantedKey }, 500)
  assert.deepEqual(failedSecret.committed, { yaml: false, env: false })
  await fs.writeFile(join(f.directory, '.pshermes-pending.json'), plantedToken)
  const failedModel = await f.request('models', { id: 'example/second', ...modelDefinition, model: 'second' }, 500)
  assert.deepEqual(failedModel.committed, { yaml: true, env: false })
})

test('dashboard response allowlist rejects future unnamed fields at every object position', () => {
  for (const body of [{ future: 'harmless' }, { incomplete: { future: 'harmless' } },
    { incomplete: [{ future: 'harmless' }] }, { committed: { future: 'harmless' } },
    { perRuntime: { future: 'harmless' } }, { pending: { future: 'harmless' } },
    { auth: { future: 'harmless' } }, { auth: { registrations: [{ future: 'harmless' }] } }]) {
    assert.throws(() => allowlistedData(body), /unexpected response field/)
  }
})

test('dashboard raw registry is an explicit owner repair exception, never leaked by other routes', async t => {
  const f = await dataFixture(t)
  const readSource = async (status = 200) => {
    const response = await f.registered.get(dashboard + 'registry').fetch(new Request('http://localhost' + dashboard + 'registry'))
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const body = await response.json()
    assert.deepEqual(Object.keys(body), status === 200 ? ['source'] : ['error'])
    return body
  }
  assert.deepEqual(await readSource(), { source: JSON.stringify(dataRegistry()) })
  const inline = 'inline-secret-owner-file-only'
  const source = JSON.stringify({ ...dataRegistry(), apiKey: inline })
  await fs.writeFile(join(f.directory, 'models.yml'), source)
  // Explicit exception: only this owner-only GET returns the raw invalid file verbatim.
  assert.deepEqual(await readSource(), { source })
  const responses = [await f.request('overview'), await f.request('providers', providerDefinition, 400),
    await f.request('providers/secret', { providerId: 'example', value: plantedKey }, 400),
    await f.request('models', { id: 'example/new', ...modelDefinition }, 400),
    await f.request('models/update', { id: 'example/basic', ...modelDefinition }, 400),
    await f.request('models/remove', { id: 'example/basic' }, 400),
    await f.request('defaults', { harness: 'pi', id: 'example/basic' }, 400),
    await f.request('registry', { source }, 400), await f.request('apply'),
    await f.request('auth/login', { consent: true }), await f.request('auth/logout')]
  for (const body of responses) for (const value of [inline, plantedKey, plantedToken]) assert(!JSON.stringify(body).includes(value))
  assert.ok(responses[7].errors.length)
  await fs.rm(join(f.directory, 'models.yml'))
  assert.deepEqual(await readSource(500), { error: 'Cannot read registry file. Please try again.' })
})

test('dashboard registry repair distinguishes rejected validation from committed hold failure', async t => {
  const f = await dataFixture(t)
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  const rejected = await f.request('registry', { source: 'providers: [' }, 400)
  assert.deepEqual(rejected, { error: 'Registry repair failed.', errors: ['Model configuration: registry: invalid YAML syntax, duplicate key or alias'] })
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
  const draft = dataRegistry()
  draft.models['example/basic'].name = 'Landed repair'
  const repaired = JSON.stringify(draft)
  await fs.writeFile(join(f.directory, '.pshermes-pending.json'), plantedToken)
  const failed = await f.request('registry', { source: repaired }, 500)
  assert.deepEqual(failed, { error: 'Configuration operation failed. Check the configuration and try again.', committed: { yaml: true } })
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), repaired)
})

test('dashboard re-admits the current registration on three sign-ins and refuses a changed identity', async t => {
  const f = await fixture(t)
  const request = routes(f.directory, { createAuth: f.createAuth, openBrowser() {} })
  const login = () => request('login', { consent: true })
  const signIns = []
  for (let index = 0; index < 3; index++) {
    const response = await login()
    assert.equal(response.status, 200)
    signIns.push(response.body)
    if (index) {
      assert.equal(response.body.active, signIns[0].active)
      assert.notEqual(response.body.generation, signIns[index - 1].generation)
      assert.ok(response.body.registrations.some(row => row.id === signIns[0].active))
    }
  }
  const authority = await initializeHostAuthentication(f.directory, { createAuth: f.createAuth })
  const first = await authority.admit()
  assert.equal(first.registrationId, signIns[0].active)
  assert.equal((await f.auth.status()).registrations.length, 1)
  await request('logout', {})
  assert.equal((await login()).body.registrations.length, 1)
  assert.ok((await authority.admit()).registrationId === first.registrationId)
  const before = await f.auth.status()
  f.provider.subject = 'other'
  assert.equal((await login()).status, 409)
  assert.ok((await f.auth.status()).generation === before.generation)
})

test('dashboard reuses a pending registration left by a failed concurrent sign-in instead of creating a duplicate', async t => {
  const f = await fixture(t)
  let reads = 0
  // A snapshot taken before the concurrent sign-in commits is what the handler would act on without a fresh read.
  const createAuth = async () => ({
    status: async () => {
      const snapshot = await f.auth.status()
      if (++reads === 1) {
        const login = f.provider.login
        f.provider.login = async ({ onRegistration }) => {
          await onRegistration('oaiapp_fixture_pending')
          throw new Error('simulated interrupted sign-in')
        }
        try { await f.auth.login({ expectedGeneration: (await f.auth.status()).generation }) } catch {}
        finally { f.provider.login = login }
      }
      return snapshot
    },
    login: options => f.auth.login(options), logout: options => f.auth.logout(options),
  })
  const request = routes(f.directory, { createAuth, openBrowser() {} })
  const before = await f.auth.status()
  assert.equal(before.registrations.length, 0)
  const result = await request('login', { consent: true })
  assert.equal(result.status, 200)
  assert.equal(result.body.registrations.length, 1, 'the pending row is reused, never duplicated')
  assert.deepEqual(result.body.registrations.map(row => row.pending), [false])
  assert.notEqual(result.body.generation, before.generation)
  assert.equal((await f.auth.status()).registrations.length, 1)
})

test('dashboard refuses an un-pinned login when a concurrent logout lands between the choice gate and the fresh read', async t => {
  const f = await fixture(t)
  const x = await f.login(); const y = await f.login()
  assert.deepEqual((await f.auth.status()).registrations.map(row => row.id), [x.active, y.active])
  let reads = 0
  let loggedOut
  const createAuth = async () => ({
    // The choice gate sees the pre-logout snapshot; the fresh read sees what the concurrent logout left.
    status: async () => {
      const snapshot = await f.auth.status()
      if (++reads === 1) loggedOut = await f.auth.logout({ registrationId: y.active, expectedGeneration: snapshot.generation })
      return snapshot
    },
    login: options => f.auth.login(options), logout: options => f.auth.logout(options),
  })
  const opened = []
  const request = routes(f.directory, { createAuth, openBrowser: url => opened.push(url) })
  const result = await request('login', { consent: true })
  assert.equal(result.status, 409)
  assert.deepEqual(result.body, { error: 'Authentication changed in another operation. Reload and try again.' })
  assert.deepEqual(opened, [], 'a stale auto-selection must not open the browser for an unchosen account')
  const after = await f.auth.status()
  assert.equal(after.active, null)
  assert.equal(after.registrations.length, 2)
  assert.equal(after.generation, loggedOut.generation, 'the refused login commits nothing')
})

test('dashboard refuses a login that reaches a multi-record state between the choice gate and the fresh read', async t => {
  const f = await fixture(t)
  const x = await f.login()
  await f.auth.logout({ registrationId: x.active, expectedGeneration: (await f.auth.status()).generation })
  const signedOut = await f.auth.status()
  assert.equal(signedOut.active, null)
  assert.equal(signedOut.registrations.length, 1)
  let reads = 0
  const createAuth = async () => ({
    // The choice gate sees one registration; the fresh read sees the pending row the concurrent sign-in left.
    status: async () => {
      const snapshot = await f.auth.status()
      if (++reads === 1) {
        const login = f.provider.login
        f.provider.login = async ({ onRegistration }) => {
          await onRegistration('oaiapp_fixture_pending')
          throw new Error('simulated interrupted sign-in')
        }
        try { await f.auth.login({ expectedGeneration: snapshot.generation }) } catch {}
        finally { f.provider.login = login }
      }
      return snapshot
    },
    login: options => f.auth.login(options), logout: options => f.auth.logout(options),
  })
  const opened = []
  const request = routes(f.directory, { createAuth, openBrowser: url => opened.push(url) })
  const result = await request('login', { consent: true })
  assert.equal(result.status, 409)
  assert.deepEqual(result.body, { error: 'Choose an account in the dashboard to sign in.' })
  assert.deepEqual(opened, [], 'an unchosen account must not start a browser sign-in')
  const after = await f.auth.status()
  assert.equal(after.active, null)
  assert.equal(after.registrations.length, 2)
  assert.equal(after.generation, signedOut.generation, 'the refused login commits nothing')
  assert.deepEqual(after.registrations.map(row => row.pending), [false, true])
})

test('dashboard requires an explicit listed choice when signed out with several accounts', async t => {
  const f = await fixture(t)
  const first = await f.login(); await f.login()
  const request = routes(f.directory, { createAuth: f.createAuth, openBrowser() {} })
  await request('logout', {})
  assert.equal((await request('login', { consent: true })).status, 409)
  for (const registrationId of ['unknown', 'constructor']) {
    assert.equal((await request('login', { consent: true, registrationId })).status, 409)
  }
  const choice = await request('login', { consent: true, registrationId: first.active })
  assert.equal(choice.status, 200)
  assert.ok(choice.body.active === first.active)
  assert.equal(choice.body.registrations.length, 2)
})

test('provider add reports sanitized credential-reference and auth-field diagnoses', async t => {
  const f = await dataFixture(t)
  const { apiKeyEnv: _apiKeyEnv, ...missingReference } = providerDefinition
  const missing = await f.request('providers', { ...missingReference, secret: plantedKey }, 400)
  assert.deepEqual(missing.errors, ['Model configuration: providers[2]: supported api and apiKeyEnv reference required'])
  const explicit = await f.request('providers', { ...missingReference, auth: 'api-key' }, 400)
  assert.deepEqual(explicit.errors, ['Model configuration: provider: omit auth for API-key providers and set apiKeyEnv'])
})

// fix-28 R3-1: a relative directory is a defect the owner must SEE, and it must own no write path.
// The transport 404s unregistered exact paths as plain text with no cache-control header
// (docs/verification/2026-11-17-dashboard-handoff.md: "returns a plain-text `not found` 404
// without a `no-store` header for an unmatched endpoint"), so absence is what the seam yields.
function installDiagnostic(directory, ready, deps) {
  const registered = new Map()
  installDashboardService({ effect: fn => fn(), connection: { fetch: { register(route) {
    registered.set(route.path, route) } } } }, { directory, ready }, deps)
  return registered
}

test('dashboard relative directory shows the defect and registers no writable route', async t => {
  const original = process.cwd()
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-relative-'))
  t.after(async () => { process.chdir(original); await fs.rm(root, { recursive: true, force: true }) })
  // The directory exists under cwd and already holds a registry: the write hole is reachable.
  await fs.mkdir(join(root, 'relative-config'))
  const registry = join(root, 'relative-config', 'models.yml')
  await fs.writeFile(registry, 'version: 1\nproviders: {}\n')
  process.chdir(root)
  const ready = { state: 'validation', defect: 'Model configuration: readiness: configuration directory must be absolute' }
  const reached = []
  const unwritable = () => assert.fail('a relative directory has no readable or editable registry')
  const registered = installDiagnostic('./relative-config', ready, {
    createAuth: () => { reached.push('auth'); return unwritable() },
    openBrowser: async () => {},
  })
  assert.deepEqual([...registered.keys()], [dashboard + 'overview'], 'only the overview is mounted')
  await fs.writeFile(registry, 'version: 1\nproviders: {}\n')
  const overview = await registered.get(dashboard + 'overview').fetch(new Request('http://localhost' + dashboard + 'overview'))
  assert.equal(overview.status, 200, 'the owner sees the defect instead of a 500')
  assert.equal(overview.headers.get('cache-control'), 'no-store')
  const body = await overview.json()
  assert.deepEqual(body.ready, ready, 'the exact defect text reaches the alert the client renders')
  assert.equal(body.registryValid, false)
  assert.equal(body.registry, null)
  assert.deepEqual(body.auth, { state: 'signed-out', active: null, registrations: [] })
  assert.deepEqual(body.pending, {})
  assert.equal(body.incomplete, undefined, 'an unverifiable registry omits incomplete rather than inventing it')
  allowlistedData(body)
  assert.deepEqual(reached, [], 'no auth store is opened on an unclassifiable directory')
  // The mutation route is absent, so the transport's exact-path lookup misses and answers its
  // plain-text 404 (no-store is the transport's, not ours): nothing can reach a write.
  const before = await fs.readFile(registry)
  const deliver = (path, method, body) => {
    const route = registered.get(path)
    if (!route) return new Response('not found', { status: 404 })
    return route.fetch(new Request('http://localhost' + path, { method, body }))
  }
  for (const path of ['registry', 'providers', 'models', 'defaults', 'apply']) {
    const response = deliver(dashboard + path, 'POST', JSON.stringify({ source: 'version: 2\nproviders: {}\n' }))
    assert.equal(response.status, 404, path + ' must not be mounted')
    assert.equal(await response.text(), 'not found')
  }
  const registryGet = deliver(dashboard + 'registry', 'GET')
  assert.equal(registryGet.status, 404, 'a relative registry is not readable either')
  assert.deepEqual(await fs.readFile(registry), before, 'the cwd models.yml is byte-identical')
})
