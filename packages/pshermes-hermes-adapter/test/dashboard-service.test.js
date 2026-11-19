import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { authError } from '../src/central-auth-store.js'
import { installDashboardService } from '../src/dashboard-service.js'
import { publishedConfigurationIdentity, createApplyEngine, firstPublishError } from '../src/apply-engine.js'
import { prepareModelConfiguration, runtimeTargets } from '../src/model-configuration.js'
import { readPending } from '../src/pending-holds.js'
import { openOsBrowser } from '../src/open-browser.js'
import { initializeHostAuthentication, openHostAdmissions } from '../src/native-auth.js'
import { dashboard, routeMethods, routes, fixture } from '../fixtures/dashboard-auth.mjs'
import { parse } from 'yaml'

// The file system seam is stubbed per case; the named imports above stay the real functions.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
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
    '': ['error', 'errors', 'ok', 'incomplete', 'committed', 'refused', 'perRuntime', 'registryValid', 'registry', 'auth', 'pending', 'ready', 'hostRestartRequired', 'added', 'skipped'],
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

// A real registry on disk: the setup route prepares and publishes it, so the native targets must be
// writable and the dsh patch must carry the row the projection requires.
const setupRegistry = directory => ({ version: 1,
  providers: { example: { baseUrl: 'https://example.invalid/v1', api: 'openai-completions', apiKeyEnv: 'EXAMPLE_KEY' } },
  models: { 'example/basic': modelDefinition },
  defaults: { hermes: 'example/basic', pi: 'example/basic', dsh: 'example/basic' },
  runtimes: { pi: { directory: join(directory, 'pi') }, hermes: { directory: join(directory, 'hermes') },
    dsh: { configFile: join(directory, 'dsh.yml') } } })
const setupDsh = '- id: llm-pi-ai\n  config: { providers: {} }\n- id: pshermes-hermes-adapter\n  config: {}\n'
// Only dsh routes to the chatgpt provider: pi/hermes would otherwise publish past the gate.
const chatgptSetupRegistry = directory => {
  const base = setupRegistry(directory)
  return { ...base,
    providers: { ...base.providers, openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' } },
    models: { ...base.models,
      'openai/sol': { provider: 'openai', model: 'sol', exclude: ['pi', 'hermes'], capabilities: modelDefinition.capabilities } },
    defaults: { ...base.defaults, dsh: 'openai/sol' } }
}
async function setupFixture(t, { registry, ready = { state: 'uninitialized' }, deps = {}, applyEngine, liveLocations } = {}) {
  const f = await fixture(t)
  const source = (registry ?? setupRegistry)(f.directory)
  // Every declared native location, recursively: a valid registry may nest one inside another.
  await fs.mkdir(join(f.directory, 'pi'), { recursive: true })
  await fs.mkdir(join(f.directory, 'hermes'), { recursive: true })
  for (const location of [source.runtimes.pi.directory, source.runtimes.hermes.directory, dirname(source.runtimes.dsh.configFile)]) {
    await fs.mkdir(location, { recursive: true })
  }
  await fs.writeFile(join(f.directory, 'models.yml'), JSON.stringify(source))
  // mode 0600: the shared reader refuses a secret file another user can read, so a fixture written
  // with the ambient umask would never reach the stage these cases assert.
  await fs.writeFile(join(f.directory, '.env'), `EXAMPLE_KEY='${plantedKey}'\n`, { mode: 0o600 })
  await fs.writeFile(join(f.directory, 'dsh.yml'), setupDsh)
  await assert.rejects(fs.access(join(f.directory, '.pshermes-pending.json')), 'a fresh install has no pending state yet')
  const registered = new Map()
  installDashboardService({ effect: fn => fn(), connection: { fetch: { register(route) { registered.set(route.path, route) } } } },
    { directory: f.directory, ready, applyEngine,
      // The fixture's own locations stand in for the live profile and Hermes home it targets.
      liveLocations: typeof liveLocations === 'function' ? liveLocations(f.directory) : liveLocations
        ?? { profilePatch: join(f.directory, 'dsh.yml'), hermesHome: join(f.directory, 'hermes') } },
    { createAuth: f.createAuth, openBrowser: async () => {},
      discover: async () => undefined, validateNative: async () => {}, ...deps })
  const request = async (path, input = {}, status = 200) => {
    const route = registered.get(dashboard + path)
    if (route === undefined) return { status: 404, body: undefined }
    const response = await route.fetch(new Request('http://localhost' + dashboard + path, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.status, status, path)
    const body = await response.json()
    allowlistedData(body)
    if (status !== 200) assert.equal(typeof body.error, 'string')
    return { status: response.status, body }
  }
  return { ...f, registered, request, unprojected: await nativeBytes(f.directory) }
}
// Every projected byte, so a refused publish can be told apart from one that wrote anything.
async function nativeBytes(directory) {
  const files = [join(directory, 'pi', 'models.json'), join(directory, 'pi', 'settings.json'),
    join(directory, 'hermes', 'config.yaml'), join(directory, 'dsh.yml')]
  return Promise.all(files.map(file => fs.readFile(file, 'utf8').catch(() => null)))
}
// A refused publish leaves every native file exactly as the fixture laid it out.
async function assertUnwritten(f, label) {
  assert.equal(f.unprojected[0], null, 'the fixture starts with no pi projection')
  assert.equal(f.unprojected[2], null, 'the fixture starts with no hermes projection')
  assert.deepEqual(await nativeBytes(f.directory), f.unprojected, label)
}

// A first publication whose non-volatile dsh rows are already exact: the profile carries this
// directory's own projection (what `dsh plugin add` plus one publication leaves behind), and the
// registry edit that follows moves only the two volatile namespaces a live seam can carry.
async function liveSetupFixture(t, { registry, change = volatileChange, deps = {} } = {}) {
  const f = await setupFixture(t, { registry, deps })
  const projected = await prepareModelConfiguration(f.directory)
  const dshProjected = projected.writes.find(write => write.file === projected.targets.dsh).content
  await fs.writeFile(projected.targets.dsh, dshProjected)
  await fs.writeFile(join(f.directory, 'models.yml'), JSON.stringify(change((registry ?? setupRegistry)(f.directory))))
  // The fixture's own bytes move with the profile it just laid down, so a refusal is still visible.
  return { ...f, dshProjected, unprojected: await nativeBytes(f.directory) }
}
// Another model on the same provider: the dsh difference is the providers namespace and the default.
const volatileChange = source => ({ ...source,
  models: { ...source.models, 'example/other': { ...modelDefinition, model: 'other' } },
  defaults: { ...source.defaults, dsh: 'example/other' } })
// The same volatile difference, but the dsh default stays on the ChatGPT route.
const chatgptVolatileChange = source => ({ ...source,
  models: { ...source.models, 'example/other': { ...modelDefinition, model: 'other' } } })

const setupPerRuntime = { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' }
// The seam path keeps every runtime it published; only dsh's own adoption waits on nothing.
const liveSetupPerRuntime = { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'applied' }
const setupSignIn = 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。'
const setupBusy = 'Managed runtimes must be idle before applying configuration'
const setupRunning = 'Configuration apply is already running'
const setupPublication = 'Configuration publication did not complete; inspect the native files and pending state before retrying.'
const setupForeignProfile = 'The dsh configuration file does not belong to this running profile; publish from the profile that serves this dashboard.'
const setupForeignHermesHome = 'The Hermes directory is not this machine\'s Hermes home; no second installation may be configured.'

test('dashboard setup publish writes the first configuration inside one serialized writer', async t => {
  const f = await setupFixture(t)
  // The expected bytes are this directory's own projection, taken before the route runs.
  const plan = await prepareModelConfiguration(f.directory)
  await assertUnwritten(f, 'nothing is projected before the route runs')
  const first = await f.request('setup/publish')
  assert.deepEqual(first.body, { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true })
  for (const { file, content } of plan.writes) assert.equal(await fs.readFile(file, 'utf8'), content, file)
  const pending = await readPending(f.directory)
  assert.deepEqual(pending.holds, { pi: 'model', hermes: 'model', dsh: 'none' },
    'only the runtimes whose own files changed are held; dsh adopts through its marker')
  assert.deepEqual(pending.dshActivation, { generation: 0, fingerprint: publishedConfigurationIdentity(plan.writes) },
    'the marker names the generation captured before the publish')
  // An unchanged republish prepares identical writes, so it raises no hold and stages the same evidence.
  const published = await nativeBytes(f.directory)
  const second = await f.request('setup/publish')
  assert.deepEqual(second.body, first.body)
  assert.deepEqual(await readPending(f.directory), pending, 'a no-op republish changes no generation')
  assert.deepEqual(await nativeBytes(f.directory), published, 'the published bytes are stable')
})

test('dashboard setup publish refuses a chatgpt-referencing install until its account is stored', async t => {
  // Only dsh routes to the chatgpt provider: pi/hermes would otherwise publish past the gate.
  const f = await setupFixture(t, { registry: chatgptSetupRegistry })
  const refused = await f.request('setup/publish', {}, 409)
  assert.deepEqual(refused.body, { error: setupSignIn })
  await assertUnwritten(f, 'a refused publish writes nothing')
  await f.login()
  assert.deepEqual((await f.request('setup/publish')).body, { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true })
})

// Issue #95: a first publication whose non-volatile dsh rows already match the projection needs no
// restart, because the whole difference is what the live settings seam carries.
test('dashboard setup publish applies a non-drifted first publication through the live dsh seam', async t => {
  const seams = []
  const f = await liveSetupFixture(t, { deps: {
    firstPublishLiveApply: async (sections, plan) => { seams.push({ sections, plan }); return 'applied' },
  } })
  // Record the bytes the raw publication actually carries, not the plan the seam received.
  const plan = await prepareModelConfiguration(f.directory)
  assert.notEqual(plan.writes.find(write => write.file === plan.targets.dsh).before,
    plan.writes.find(write => write.file === plan.targets.dsh).content, 'the fixture does have a volatile-only difference')
  const response = await f.request('setup/publish')
  assert.deepEqual(response.body, { ok: true, perRuntime: liveSetupPerRuntime },
    'a live-applied dsh promises no restart')
  assert.equal(seams.length, 1, 'the seam is the one dsh path')
  assert.deepEqual(Object.keys(seams[0].sections.providers), ['example'], 'the seam carries the managed providers')
  assert.deepEqual(seams[0].sections.default, { provider: 'example', model: 'other' })
  assert.equal(seams[0].plan.targets.dsh, plan.targets.dsh, 'the seam judges the same plan the route published')
  // Every remaining write published raw; the dsh file is the seam's, so no raw writer touched it.
  const pending = await readPending(f.directory)
  assert.equal(pending.dshActivation, undefined, 'no restart marker for a configuration dsh already serves')
  assert.deepEqual(pending.holds, { pi: 'model', hermes: 'model', dsh: 'none' })
  for (const { file, content } of plan.writes.filter(write => write.file !== plan.targets.dsh)) {
    assert.equal(await fs.readFile(file, 'utf8'), content, file)
  }
  assert.equal(await fs.readFile(plan.targets.dsh, 'utf8'), f.dshProjected,
    'the raw publication excluded the dsh write the seam owns')
})

test('dashboard setup publish keeps the raw path when a non-volatile dsh row drifted', async t => {
  const seams = []
  const f = await liveSetupFixture(t, { deps: {
    firstPublishLiveApply: async () => { seams.push('seam'); return 'applied' },
  } })
  // The owner (or an older projection) left a non-volatile row behind: no live path can express it.
  await fs.writeFile(join(f.directory, 'dsh.yml'), f.dshProjected.replace(/modelRegistryDir: .*/, 'modelRegistryDir: /elsewhere/central'))
  const response = await f.request('setup/publish')
  assert.deepEqual(response.body, { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true })
  assert.deepEqual(seams, [], 'a row-level difference never reaches the seam')
  const pending = await readPending(f.directory)
  assert.notEqual(pending.dshActivation, undefined, 'the raw publication stages its restart evidence')
})

// A route lives for the whole mount, so a later Setup request can see the rows an earlier raw
// publication wrote. That earlier publication was never adopted by this Host: its marker is the
// evidence, and a live seam write now would clear it while the owner still waits on the restart.
test('dashboard setup publish keeps the restart pending a raw publication already staged', async t => {
  const seams = []
  const f = await liveSetupFixture(t, { deps: {
    firstPublishLiveApply: async () => { seams.push('seam'); return 'applied' },
  } })
  const drifted = f.dshProjected.replace(/modelRegistryDir: .*/, 'modelRegistryDir: /elsewhere/central')
  await fs.writeFile(join(f.directory, 'dsh.yml'), drifted)
  assert.deepEqual((await f.request('setup/publish')).body,
    { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true }, 'the drifted first request publishes raw')
  const staged = await readPending(f.directory)
  assert.notEqual(staged.dshActivation, undefined)
  // No restart happened, and the raw publication just wrote the projection: the second request now
  // sees exact on-disk rows, which is exactly what the drift guard alone would admit.
  const second = await f.request('setup/publish')
  assert.deepEqual(seams, [], 'an unadopted raw publication owns the restart: the seam never runs')
  assert.deepEqual(second.body, { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true },
    'the second request cannot promise what the standing marker still waits on')
  assert.deepEqual(await readPending(f.directory), staged, 'the marker the owner is waiting on survives')
})

test('dashboard setup publish keeps the raw path for a chatgpt-referencing first publication', async t => {
  const seams = []
  // The dsh default stays on the ChatGPT route: admission hooks only install at boot, so a live
  // write could not admit the model it just published.
  const f = await liveSetupFixture(t, { registry: chatgptSetupRegistry, change: chatgptVolatileChange, deps: {
    firstPublishLiveApply: async () => { seams.push('seam'); return 'applied' },
  } })
  await f.login()
  const response = await f.request('setup/publish')
  assert.deepEqual(response.body, { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true })
  assert.deepEqual(seams, [], 'a ChatGPT plan waits for the boot-time admission hooks')
  assert.notEqual((await readPending(f.directory)).dshActivation, undefined)
})

test('dashboard setup publish reports a failed live seam without a rawer publication behind it', async t => {
  // `landed` means the seam serialized dsh's own bytes before it failed (index.js:58-66), so the
  // seam-owned profile is not asserted here: only that nothing else published and no hold was staged.
  const f = await liveSetupFixture(t, { deps: {
    firstPublishLiveApply: async () => { throw Object.assign(new Error('boom'), { landed: true }) },
  } })
  const failed = await f.request('setup/publish', {}, 500)
  assert.deepEqual(failed.body, { error: setupPublication }, 'a non-refusal seam error keeps the publication copy')
  assert.equal('refused' in failed.body, false, 'a seam failure is not the owner refusing')
  // Indoor state: the manifest, the pi and hermes projections were never published.
  assert.equal(await fs.readFile(join(f.directory, 'hermes', 'config.yaml'), 'utf8').catch(() => null), null)
  assert.equal(await fs.readFile(join(f.directory, 'pi', 'models.json'), 'utf8').catch(() => null), null)
  assert.equal(await fs.readFile(join(f.directory, '.pshermes-model-ownership.json'), 'utf8').catch(() => null), null,
    'no ownership manifest: the remaining raw publication never ran')
  assert.equal(await fs.readFile(join(f.directory, 'generated', 'dsh.env'), 'utf8').catch(() => null), null,
    'and the dsh environment file the plan also writes stayed unwritten')
  // Nothing staged: the seam never let this request reach the staging step.
  assert.deepEqual(await readPending(f.directory), { version: 1, holds: { hermes: 'none', pi: 'none', dsh: 'none' },
    generations: { hermes: 0, pi: 0, dsh: 0 } }, 'no hold stands for a publication that never completed')
})

test('dashboard setup publish answers a refused live seam without publishing anything', async t => {
  const conflict = 'settings namespace "llm-pi-ai" changed since it was read'
  const f = await liveSetupFixture(t, { deps: {
    firstPublishLiveApply: async () => { throw Object.assign(new Error(conflict), { code: 'SETTINGS_CONFLICT' }) },
  } })
  const refused = await f.request('setup/publish', {}, 409)
  assert.deepEqual(refused.body, { error: conflict, refused: true }, 'the seam refusal reaches the owner in its own words')
  await assertUnwritten(f, 'a refused seam publishes nothing')
  assert.deepEqual(await readPending(f.directory), { version: 1, holds: { hermes: 'none', pi: 'none', dsh: 'none' },
    generations: { hermes: 0, pi: 0, dsh: 0 } }, 'and stages no hold for a change that never landed')
})

test('dashboard setup publish falls back to the raw path when the seam cannot carry the change', async t => {
  const f = await liveSetupFixture(t, { deps: { firstPublishLiveApply: async () => 'fallback' } })
  const plan = await prepareModelConfiguration(f.directory)
  const response = await f.request('setup/publish')
  assert.deepEqual(response.body, { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true })
  // The fallback is today's publication, dsh bytes included.
  for (const { file, content } of plan.writes) assert.equal(await fs.readFile(file, 'utf8'), content, file)
  assert.notEqual((await readPending(f.directory)).dshActivation, undefined)
})

test('dashboard setup publish refuses while an external Hermes owns the runtime', async t => {
  const f = await setupFixture(t, { deps: { discover: async () => ({ pid: 1, port: 1, host: '127.0.0.1' }) } })
  const refused = await f.request('setup/publish', {}, 409)
  assert.deepEqual(refused.body, { error: 'Hermes is already running; stop it explicitly before generating configuration.' })
  await assertUnwritten(f, 'nothing is projected while Hermes runs')
})

test('dashboard setup publish reports a preparable defect without writing anything', async t => {
  const f = await setupFixture(t)
  await fs.writeFile(join(f.directory, 'models.yml'), '{')
  const refused = await f.request('setup/publish', {}, 409)
  assert.match(refused.body.error, /^Model configuration: /, 'only the defect channel text is rendered')
  assert.doesNotMatch(refused.body.error, /\{\}|\.\.\.|at |Error/, 'no raw parser payload reaches the owner')
  await assertUnwritten(f, 'a preparable defect writes nothing')
})

test('dashboard setup publish refuses when the native schema check fails', async t => {
  const f = await setupFixture(t, { deps: { validateNative: async () => {
    throw new Error('Model configuration: native.pi: generated models fail native schema validation') } } })
  const refused = await f.request('setup/publish', {}, 409)
  assert.deepEqual(refused.body, { error: 'Model configuration: native.pi: generated models fail native schema validation' })
  await assertUnwritten(f, 'the fail-fast check precedes publication')
})

// Fail closed: a Host with no reachable entry cannot resolve the installed dsh/Pi schemas.
test('dashboard setup publish refuses when the native check has no Host entry to resolve from', async t => {
  const f = await setupFixture(t, { deps: { validateNative: undefined } })
  const refused = await f.request('setup/publish', {}, 409)
  assert.deepEqual(refused.body, { error: 'Model configuration: native schemas: generated configuration or installed '
    + 'Pi/dsh schema unavailable/invalid; check supported native installations (details redacted)' })
  await assertUnwritten(f, 'an unverifiable publication writes nothing')
})

// The stale mount offers the same route: it is the state a drifted projection waits in.
test('dashboard setup publish is reachable from the stale mount too', async t => {
  const f = await setupFixture(t, { ready: { state: 'stale' } })
  assert.deepEqual([...f.registered.keys()].sort(), [...Object.keys(routeMethods), 'setup/publish'].map(path => dashboard + path).sort())
  assert.deepEqual((await f.request('setup/publish')).body, { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true })
})

// F1: a stale mount also carries the engine, and the engine is the authority over publication while
// runtimes serve. The setup route must refuse exactly where /apply refuses — time-based, not content.
test('dashboard setup publish honours the engine exclusivity while runtimes are live', async t => {
  const cases = [
    // An admitted agent holds work in flight; the engine would refuse /apply.
    { engine: { busy: true, applying: false, isIdle: async () => true }, error: setupBusy },
    // A running (non-idle) runtime; nothing is in flight but the engine still refuses.
    { engine: { busy: false, applying: false, isIdle: async () => false }, error: setupBusy },
    // An apply already running.
    { engine: { busy: true, applying: true, isIdle: async () => true }, error: setupRunning },
  ]
  for (const { engine, error } of cases) {
    const f = await setupFixture(t, { ready: { state: 'stale' }, applyEngine: engine })
    // A busy republish is refused even though republishing identical bytes would change nothing:
    // the exclusivity is over the publication window, not over the content.
    const first = await f.request('setup/publish', {}, 409)
    assert.deepEqual(first.body, { error })
    await assertUnwritten(f, 'a refused publish writes nothing even from the stale mount')
  }
})

// R2-1: passing the entry gate only proves nothing was running a moment earlier. A `/apply` that
// arrives while setup is mid-publication must still refuse, or both write the same native files.
test('dashboard setup publish claims the engine lease before its first await', async t => {
  const engine = createApplyEngine({ directory: '/registry',
    snapshot: { current: {}, swap() {}, activate() {} },
    deps: { isIdle: async () => true, prepare: async () => ({ writes: [] }), publish: async () => {},
      restartHermesBackend: async () => ({ ok: true }) } })
  let midflight
  const f = await setupFixture(t, { ready: { state: 'stale' }, applyEngine: engine,
    deps: { validateNative: async () => {
      // The gate has passed and the publication is in flight: exactly the window an entry-only
      // check leaves open.
      midflight = { busy: engine.busy, apply: await engine.requestApply() }
    } } })
  const published = await f.request('setup/publish')
  assert.deepEqual(published.body, { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true })
  assert.deepEqual(midflight.apply, { ok: false, error: setupBusy }, 'the apply refuses mid-publication')
  assert.equal(engine.busy, false, 'the publication released the lease it took')
  // The same lease, held by a verification, refuses setup at the gate without disturbing the holder.
  const gate = Promise.withResolvers()
  const work = engine.withWork(() => gate.promise)
  assert.deepEqual((await f.request('setup/publish', {}, 409)).body, { error: setupBusy })
  gate.resolve()
  await work
  assert.equal(engine.busy, false)
})

// F2: publication succeeds but the final pending write fails. The intent must already be durable, or
// the retry's identical-bytes no-op would leave an unverified publication with no hold at all.
test('dashboard setup publish keeps its holds when the final pending write fails', async t => {
  const f = await setupFixture(t)
  const pendingFile = join(f.directory, '.pshermes-pending.json')
  let renames = 0
  // The publication renames native files; the pending store renames its temp file. Fail only the
  // second pending rename, which is the final write, and let the intent write through.
  // `syncBuiltinESMExports` pushes the stub onto the live bindings the source modules imported.
  const fsModule = require('node:fs/promises')
  const rename = fsModule.rename
  fsModule.rename = async (...args) => {
    if (args[1] === pendingFile) {
      renames++
      if (renames === 2) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
    return rename(...args)
  }
  syncBuiltinESMExports()
  let failed
  try { failed = await f.request('setup/publish', {}, 500) } finally { fsModule.rename = rename; syncBuiltinESMExports() }
  assert.deepEqual(failed.body, { error: setupPublication })
  // The intent is durable: holds for every runtime whose own files were about to change.
  assert.deepEqual((await readPending(f.directory)).holds, { pi: 'model', hermes: 'model', dsh: 'none' },
    'the intent holds survive the failed final write')
  assert.equal((await readPending(f.directory)).dshActivation, undefined, 'no marker without the final write')
  // The retry now prepares identical bytes, so it raises nothing new — but the holds already stand.
  const retry = await f.request('setup/publish')
  assert.deepEqual(retry.body, { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true })
  const after = await readPending(f.directory)
  assert.deepEqual(after.holds, { pi: 'model', hermes: 'model', dsh: 'none' }, 'the retry neither drops nor duplicates the evidence')
  assert.equal(after.generations.pi, 1, 'one publication raises one generation, not two')
  assert.equal(after.generations.hermes, 1)
  assert.deepEqual(after.dshActivation, { generation: 0, fingerprint: publishedConfigurationIdentity(
    (await prepareModelConfiguration(f.directory)).writes) }, 'the retry stages the marker it can now write')
})

// F3: ownership is the projected target set. A valid registry may nest Pi inside the Hermes home, and
// a directory-prefix match would then hold Hermes for a Pi-only change.
for (const [label, changed] of [
  ['pi-only change', 'pi'],
  ['hermes-only change', 'hermes'],
]) test(`dashboard setup publish holds only the runtime that owns the changed files: ${label}`, async t => {
  // Pi projects into <dir>/hermes/nested and Hermes into <dir>/hermes, which is exactly the
  // containment a directory prefix cannot tell apart.
  const f = await setupFixture(t, { registry: base => {
    const value = setupRegistry(base)
    return { ...value, runtimes: { ...value.runtimes, pi: { directory: join(base, 'hermes', 'nested') } } }
  } })
  // Pre-project every runtime EXCEPT the one under test, so only its own files drift.
  const plan = await prepareModelConfiguration(f.directory)
  const owned = runtimeTargets(plan.targets)
  const settled = new Set(Object.entries(owned).filter(([harness]) => harness !== changed)
    .flatMap(([, files]) => files.map(file => resolve(file).toLowerCase())))
  for (const { file, content } of plan.writes) {
    if (settled.has(resolve(file).toLowerCase())) {
      await fs.mkdir(dirname(file), { recursive: true })
      // mode 0600 uniformly, which is what publication writes: prepare mode-checks the `.env`
      // targets, so the ambient umask would break these cases on POSIX before the holds are read.
      await fs.writeFile(file, content, { mode: 0o600 })
    }
  }
  const published = await f.request('setup/publish')
  assert.deepEqual(published.body, { ok: true, perRuntime: setupPerRuntime, hostRestartRequired: true })
  const holds = (await readPending(f.directory)).holds
  const other = changed === 'pi' ? 'hermes' : 'pi'
  assert.equal(holds[changed], 'model', `${changed} holds because its own projected files changed`)
  assert.equal(holds[other], 'none', `${other} does not hold for a change it does not serve`)
})

// F4: the CLI startup refused a projection aimed at another profile or another Hermes home. The route
// is where the first publication now happens, so it must refuse the same two mistakes.
test('dashboard setup publish refuses a target that is not this running profile or Hermes home', async t => {
  const elsewhere = await setupFixture(t, { liveLocations: { profilePatch: '/elsewhere/profiles/web/cordis.patch.yml',
    hermesHome: '/elsewhere/hermes' } })
  const refused = await elsewhere.request('setup/publish', {}, 409)
  assert.deepEqual(refused.body, { error: setupForeignProfile })
  await assertUnwritten(elsewhere, 'a foreign profile target writes nothing')
  // The profile matches but the Hermes home does not: a second installation is not configurable.
  const foreignHome = await setupFixture(t, { registry: base => {
    const value = setupRegistry(base)
    return { ...value, runtimes: { ...value.runtimes, hermes: { directory: join(base, 'second-hermes') } } }
  }, liveLocations: base => ({ profilePatch: join(base, 'dsh.yml'), hermesHome: join(base, 'hermes') }) })
  const homeRefused = await foreignHome.request('setup/publish', {}, 409)
  assert.deepEqual(homeRefused.body, { error: setupForeignHermesHome })
  await assertUnwritten(foreignHome, 'a second Hermes home writes nothing')
})

// Final review P0: both entry points on one unpublished, stale, foreign-profile fixture. Setup knows
// the live profile to check and refuses as foreign; apply cannot check and must refuse the first
// publication itself. Neither entry may write the target file.
test('dashboard setup and apply both refuse a first publication that targets a foreign profile', async t => {
  const f = await setupFixture(t, { ready: { state: 'stale' },
    liveLocations: { profilePatch: '/elsewhere/profiles/web/cordis.patch.yml', hermesHome: join('/elsewhere', 'hermes') } })
  // The real engine on the same directory, so the refusal is the one apply actually produces.
  const engine = createApplyEngine({ directory: f.directory,
    snapshot: { current: {}, swap() {}, activate() {} },
    deps: { isIdle: async () => true, restartHermesBackend: async () => ({ ok: true }) } })
  const applied = await engine.requestApply()
  assert.deepEqual(applied, { ok: false, error: firstPublishError })
  const setup = await f.request('setup/publish', {}, 409)
  assert.deepEqual(setup.body, { error: setupForeignProfile })
  await assertUnwritten(f, 'neither entry publishes a first configuration to a foreign profile')
})

// One route per state: an active or unclassified mount has no first publication to offer.
for (const state of ['active', 'validation']) test(`dashboard setup publish is absent from the ${state} mount`, async t => {
  const f = await setupFixture(t, { ready: state === 'validation'
    ? { state, defect: 'Model configuration: providers: invalid object or unknown field' } : { state } })
  assert.deepEqual([...f.registered.keys()].sort(), Object.keys(routeMethods).map(path => dashboard + path).sort())
  assert.deepEqual(await f.request('setup/publish'), { status: 404, body: undefined })
})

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

async function discoverFixture(t, { signedIn = true, deps = {}, registry = dataRegistry(), env = `EXAMPLE_KEY='${plantedKey}'\n` } = {}) {
  const f = await fixture(t)
  if (signedIn) {
    const login = f.provider.login
    f.provider.login = async options => {
      const result = await login(options)
      result.tokens.accessToken = plantedToken
      result.tokens.refreshToken = plantedToken
      return result
    }
    await f.login()
  }
  await fs.writeFile(join(f.directory, 'models.yml'), JSON.stringify(registry))
  await fs.writeFile(join(f.directory, '.env'), env)
  const registered = new Map()
  installDashboardService({ effect: fn => fn(), connection: { fetch: { register(route) {
    assert.equal(route.requestBody, 'buffered')
    assert.deepEqual(route.methods, route.path.endsWith('/registry') ? ['GET', 'POST'] : [routeMethods[route.path.slice(dashboard.length)]])
    registered.set(route.path, route)
  } } } }, { directory: f.directory, applyEngine: { requestApply: async () => applied } },
  { createAuth: f.createAuth, openBrowser: async () => {},
  // A case that forgets its own transport fails here rather than reaching the network.
  catalogFetch: async () => assert.fail('discovery must not use a real transport'), ...deps })
  const request = async (path, input = {}, status = 200) => {
    const response = await registered.get(dashboard + path).fetch(new Request('http://localhost' + dashboard + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.status, status, path)
    const body = await response.json()
    allowlistedData(body)
    assert(!JSON.stringify(body).includes(plantedKey) && !JSON.stringify(body).includes(plantedToken))
    return body
  }
  return { ...f, request }
}

const discoverSignIn = 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。'

test('discover registers all valid candidates and reports duplicates as skipped', async t => {
  const seen = []
  const f = await discoverFixture(t, { deps: { catalogFetch: async (url, init) => {
    seen.push({ url: String(url), init })
    return { ok: true, status: 200, json: async () => ({ data: [{ id: 'basic' }, { id: 'fresh' }] }) }
  } } })
  assert.deepEqual(await f.request('models/discover', { providerId: 'example' }),
    { ok: true, added: ['example/fresh'], skipped: ['example/basic'] })
  assert.equal(seen[0].url, 'https://example.invalid/v1/models')
  assert.equal(seen[0].init.headers.authorization, `Bearer ${plantedKey}`)
  const registry = parse(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'))
  assert.deepEqual(registry.models['example/fresh'], { provider: 'example', model: 'fresh', name: 'fresh',
    capabilities: { input: ['text'], contextWindow: 128000, maxTokens: 16384, reasoning: [] } })
  // addModel's own semantics: the arriving model raises a hold on every runtime that can take it.
  assert.deepEqual((await readPending(f.directory)).holds, { hermes: 'model', pi: 'model', dsh: 'model' })
})

test('discover refuses a chatgpt provider while signed out', async t => {
  let fetched = false
  const f = await discoverFixture(t, { signedIn: false, deps: { catalogFetch: async () => { fetched = true } } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  assert.deepEqual(await f.request('models/discover', { providerId: 'openai' }, 400), { error: discoverSignIn })
  assert.equal(fetched, false, 'a signed-out store never reaches the provider')
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover lists chatgpt candidates with the central access token', async t => {
  const seen = []
  const f = await discoverFixture(t, { deps: { catalogFetch: async (url, init) => {
    seen.push({ url: String(url), init })
    return { ok: true, status: 200, json: async () => ({ models: [
      { slug: 'sol', display_name: 'Sol', visibility: 'list' },
      { slug: 'hidden-model', display_name: 'Hidden', visibility: 'hidden' }] }) }
  } } })
  assert.deepEqual(await f.request('models/discover', { providerId: 'openai' }),
    { ok: true, added: ['openai/sol'], skipped: [] })
  assert.equal(seen[0].url, 'https://api.openai.com/v1/models')
  assert.equal(seen[0].init.headers.authorization, `Bearer ${plantedToken}`)
  assert.ok(seen[0].init.signal instanceof AbortSignal, 'the route bounds the catalog request')
  const registry = parse(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'))
  assert.equal(registry.models['openai/sol'].name, 'Sol')
  assert.equal(registry.models['openai/sol'].model, 'sol')
})

test('discover maps a missing api key to a fixed refusal', async t => {
  let fetched = false
  const f = await discoverFixture(t, { env: 'UNRELATED=fixture\n', deps: { catalogFetch: async () => { fetched = true } } })
  assert.deepEqual(await f.request('models/discover', { providerId: 'example' }, 400),
    { error: 'Provider API key is missing' })
  assert.equal(fetched, false)
})

test('discover refuses a composed model ID that reconstructs the provider credential', async t => {
  const credential = 'river/secret-suffix'
  const registry = dataRegistry()
  registry.providers.river = { baseUrl: 'https://river.invalid/v1', api: 'openai-completions', apiKeyEnv: 'RIVER_KEY' }
  const f = await discoverFixture(t, { registry, env: `EXAMPLE_KEY='${plantedKey}'\nRIVER_KEY='${credential}'\n`,
    deps: { catalogFetch: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: 'secret-suffix' }] }) }) } })
  // No candidate field holds the credential; only the `${providerId}/${model}` ID the route composes does.
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  const body = await f.request('models/discover', { providerId: 'river' }, 400)
  assert.deepEqual(body, { error: '候補の取得に失敗しました。応答形式を確認してください' })
  assert(!JSON.stringify(body).includes(credential))
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover maps an upstream auth rejection to the fixed refusal copy', async t => {
  const f = await discoverFixture(t, { deps: { catalogFetch: async () => ({ ok: false, status: 401,
    json: async () => ({ error: `rejected ${plantedKey}` }) }) } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  assert.deepEqual(await f.request('models/discover', { providerId: 'example' }, 400),
    { error: '候補の取得に失敗しました。資格が拒否されました' })
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover refuses an api key with surrounding whitespace before dispatch', async t => {
  let fetched = false
  // Fetch strips the trailing space from the header, so the value a provider echoes back is not the
  // one this route would compare. The key is refused instead of dispatched under a different value.
  const f = await discoverFixture(t, { env: `EXAMPLE_KEY='${plantedKey} '\n`,
    deps: { catalogFetch: async () => { fetched = true } } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  const body = await f.request('models/discover', { providerId: 'example' }, 400)
  assert.deepEqual(body, { error: 'Provider API key has surrounding whitespace' })
  assert.equal(fetched, false)
  assert(!JSON.stringify(body).includes(plantedKey))
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover surfaces sign-in guidance when the store needs re-authentication', async t => {
  let fetched = false
  // OpenHostAdmissions throws this before the credential block would catch it: a generic 500 here
  // would tell the owner nothing they can act on.
  const f = await discoverFixture(t, { deps: {
    catalogFetch: async () => { fetched = true },
    createAuth: async () => ({ binding: async () => { throw authError('reauth-required') },
      status: async () => ({ state: 'reauth-required', registrations: [] }) }) } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  assert.deepEqual(await f.request('models/discover', { providerId: 'openai' }, 400), { error: discoverSignIn })
  assert.equal(fetched, false)
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover surfaces sign-in guidance when a logout lands after the configured gate', async t => {
  let bindings = 0, fetched = false
  const f = await discoverFixture(t, { deps: {
    catalogFetch: async () => { fetched = true },
    // The mount binds once to open; the route's own re-read is the one that finds the store emptied.
    createAuth: async () => ({
      binding: async () => ++bindings === 1
        ? { generation: 1, registrationId: 'registration', clientId: 'client', subject: 'subject' }
        : (() => { throw authError('login-required') })(),
      status: async () => ({ state: 'stored', registrations: [] }) }) } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  assert.deepEqual(await f.request('models/discover', { providerId: 'openai' }, 400), { error: discoverSignIn })
  assert.equal(fetched, false)
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover reports a committed model that never raised its hold instead of success', async t => {
  const f = await discoverFixture(t, { deps: { catalogFetch: async () => ({ ok: true, status: 200,
    json: async () => ({ data: [{ id: 'one' }, { id: 'two' }] }) }) } })
  // addModel lands its YAML and only then fails the hold, which is the state a retry can no longer
  // repair: by then every candidate is a duplicate, so a reported success hides a missing hold.
  const rename = fs.rename
  const mocked = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === join(f.directory, '.pshermes-pending.json')) throw new Error(plantedKey)
    return rename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports() })
  const body = await f.request('models/discover', { providerId: 'example' }, 500)
  assert.deepEqual(body, { error: 'Configuration operation failed. Check the configuration and try again.',
    committed: { yaml: true, env: false } })
  assert(!('ok' in body) && !('added' in body), 'a partial save is never reported as discovery success')
  assert(!JSON.stringify(body).includes(plantedKey))
  // The batch still finished: both models are on disk, so the failure names the real state.
  const registry = parse(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'))
  assert.deepEqual(Object.keys(registry.models).sort(), ['example/basic', 'example/one', 'example/two'])
})

test('discover refuses an ID that rebuilds another configured provider key', async t => {
  // Provider A needs no echo: the route composes `river/x` itself, and that string is provider B's
  // stored key. Comparing only the presented credential would publish B's key as A's model ID.
  const registry = dataRegistry()
  registry.providers.river = { baseUrl: 'https://river.invalid/v1', api: 'openai-completions', apiKeyEnv: 'RIVER_KEY' }
  registry.providers.ghost = { baseUrl: 'https://ghost.invalid/v1', api: 'openai-completions', apiKeyEnv: 'GHOST_KEY' }
  const f = await discoverFixture(t, { registry,
    env: `EXAMPLE_KEY='${plantedKey}'\nRIVER_KEY='river-presented-key'\nGHOST_KEY='river/x'\n`,
    deps: { catalogFetch: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: 'x' }] }) }) } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  const body = await f.request('models/discover', { providerId: 'river' }, 400)
  assert.deepEqual(body, { error: '候補の取得に失敗しました。応答形式を確認してください' })
  assert(!JSON.stringify(body).includes('river/x'))
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover refuses a candidate that embeds another provider key', async t => {
  // The other direction of the same leak: the composed ID is not B's key, but it contains it, so
  // the catalog would publish that key inside a model name.
  const registry = dataRegistry()
  registry.providers.river = { baseUrl: 'https://river.invalid/v1', api: 'openai-completions', apiKeyEnv: 'RIVER_KEY' }
  registry.providers.ghost = { baseUrl: 'https://ghost.invalid/v1', api: 'openai-completions', apiKeyEnv: 'GHOST_KEY' }
  const f = await discoverFixture(t, { registry,
    env: `EXAMPLE_KEY='${plantedKey}'\nRIVER_KEY='river-presented-key'\nGHOST_KEY='ghost-key'\n`,
    deps: { catalogFetch: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: 'ghost-key' }] }) }) } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  const body = await f.request('models/discover', { providerId: 'river' }, 400)
  assert.deepEqual(body, { error: '候補の取得に失敗しました。応答形式を確認してください' })
  assert(!JSON.stringify(body).includes('ghost-key'))
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover leaves an unrelated .env setting alone when checking composed IDs', async t => {
  // The same shape as above, but the colliding value belongs to no provider's apiKeyEnv, so it is
  // not a credential and must not refuse an otherwise valid catalog. A chatgpt provider declares
  // no apiKeyEnv at all — indexing secrets by 'undefined' would read an unrelated dotenv setting.
  const registry = dataRegistry()
  registry.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' }
  const f = await discoverFixture(t, { registry,
    env: `EXAMPLE_KEY='${plantedKey}'\nUNRELATED='example/fresh'\nundefined='example/fresh'\n`,
    deps: { catalogFetch: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: 'fresh' }] }) }) } })
  assert.deepEqual(await f.request('models/discover', { providerId: 'example' }),
    { ok: true, added: ['example/fresh'], skipped: [] })
})

test('discover refuses a composed ID that another provider key merely contains', async t => {
  // The strict containment direction: the credential is LONGER than the composed ID, so only
  // secret.includes(id) catches it — the equality and id.includes(secret) branches would not.
  const registry = dataRegistry()
  registry.providers.river = { baseUrl: 'https://river.invalid/v1', api: 'openai-completions', apiKeyEnv: 'RIVER_KEY' }
  registry.providers.ghost = { baseUrl: 'https://ghost.invalid/v1', api: 'openai-completions', apiKeyEnv: 'GHOST_KEY' }
  const f = await discoverFixture(t, { registry,
    env: `EXAMPLE_KEY='${plantedKey}'\nRIVER_KEY='river-presented-key'\nGHOST_KEY='prefix-river/x-suffix'\n`,
    deps: { catalogFetch: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: 'x' }] }) }) } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  const body = await f.request('models/discover', { providerId: 'river' }, 400)
  assert.equal(body.error, '候補の取得に失敗しました。応答形式を確認してください')
  assert(!JSON.stringify(body).includes('river/x'))
  assert(!JSON.stringify(body).includes('prefix-river'))
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover maps a non-string error code to the fixed refusal instead of a 500', async t => {
  let fetched = false
  // A timeout DOMException carries a numeric code, so grounding the sign-in test on the string form
  // makes the catch itself throw and the owner sees a generic 500 instead of the fixed refusal.
  const f = await discoverFixture(t, { deps: {
    catalogFetch: async () => { fetched = true },
    createAuth: async () => ({ binding: async () => { throw new DOMException('timed out', 'TimeoutError') },
      status: async () => ({ state: 'stored', registrations: [] }) }) } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  assert.deepEqual(await f.request('models/discover', { providerId: 'openai' }, 400),
    { error: '候補の取得に失敗しました。資格が拒否されました' })
  assert.equal(fetched, false)
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover answers an unknown provider with 404', async t => {
  const f = await discoverFixture(t)
  for (const providerId of ['absent', 'constructor']) {
    assert.deepEqual(await f.request('models/discover', { providerId }, 404), { error: 'Unknown provider ID' })
  }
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

test('discover refuses a display name that carries another provider key', async t => {
  // P0: the composed ID is innocent (`openai/sol`), and the chatgpt row's slug is ordinary. Only
  // display_name carries the other provider's whole key. Checking the ID alone lets addModel write
  // that key into models.yml, where the ordinary overview returns it.
  const f = await discoverFixture(t, { deps: { catalogFetch: async () => ({ ok: true, status: 200, json: async () => ({ models: [
    { slug: 'sol', display_name: 'Sol', visibility: 'list' },
    { slug: 'luna', display_name: `${plantedKey}`, visibility: 'list' }] }) }) } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  const body = await f.request('models/discover', { providerId: 'openai' }, 400)
  assert.deepEqual(body, { error: '候補の取得に失敗しました。応答形式を確認してください' })
  assert(!JSON.stringify(body).includes(plantedKey))
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before,
    'the safe first row is not written either: the refusal precedes the first write')
})

test('discover refuses a model identifier that carries another provider key', async t => {
  // Same leak through `model` rather than `name`, on a later row again.
  const f = await discoverFixture(t, { deps: { catalogFetch: async () => ({ ok: true, status: 200, json: async () => ({ models: [
    { slug: 'sol', display_name: 'Sol', visibility: 'list' },
    { slug: plantedKey, display_name: 'Luna', visibility: 'list' }] }) }) } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  const body = await f.request('models/discover', { providerId: 'openai' }, 400)
  assert.deepEqual(body, { error: '候補の取得に失敗しました。応答形式を確認してください' })
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover registers a valid row beside an empty-slug row instead of rejecting the batch', async t => {
  // P1: an empty slug is a per-candidate skip (plan Review Focus 4), not a malformed catalog.
  const f = await discoverFixture(t, { deps: { catalogFetch: async () => ({ ok: true, status: 200, json: async () => ({ models: [
    { slug: 'sol', display_name: 'Sol', visibility: 'list' },
    { slug: '', display_name: 'Blank', visibility: 'list' }] }) }) } })
  assert.deepEqual(await f.request('models/discover', { providerId: 'openai' }),
    { ok: true, added: ['openai/sol'], skipped: ['openai/'] })
  const registry = parse(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'))
  assert.equal(registry.models['openai/sol'].name, 'Sol')
  assert.equal(Object.hasOwn(registry.models, 'openai/'), false)
})

test('discover names a plan-disabled binding as a credential refusal, not a sign-in', async t => {
  // P2: isConfigured() collapses every non-stored state to false, so a plan-disabled store reads
  // as 'needs sign-in' even though the account is signed in and the credential is what is refused.
  // The fresh binding's own typed error is the answer, so the copy must be the credential refusal.
  let fetched = false, bindings = 0
  const f = await discoverFixture(t, { deps: {
    catalogFetch: async () => { fetched = true },
    createAuth: async () => ({
      // The mount binds once to open; by the route's own re-read the plan has been disabled.
      binding: async () => {
        if (++bindings === 1) return { generation: 1, registrationId: 'registration', clientId: 'client', subject: 'subject' }
        throw authError('plan-disabled')
      },
      status: async () => ({ state: 'plan-disabled', registrations: [] }) }) } })
  const before = await fs.readFile(join(f.directory, 'models.yml'), 'utf8')
  assert.deepEqual(await f.request('models/discover', { providerId: 'openai' }, 400),
    { error: '候補の取得に失敗しました。資格が拒否されました' })
  assert.equal(fetched, false, 'no catalog request is made without an admitted credential')
  assert.equal(await fs.readFile(join(f.directory, 'models.yml'), 'utf8'), before)
})

test('discover admits a login that lands after an initially signed-out open', async t => {
  // The unbound admission wrapper answers isConfigured() from state frozen at open; a login that
  // lands after would be misdiagnosed as still signed out. The route has no boolean gate: the fresh
  // binding decides, so the catalog must be reached, not refused.
  let opened = false
  const f = await discoverFixture(t, { signedIn: false, deps: {
    catalogFetch: async () => ({ ok: true, status: 200,
      json: async () => ({ models: [{ slug: 'sol', display_name: 'Sol', visibility: 'list' }] }) }),
    createAuth: async () => ({
      // binding(): throw exactly once — the open that initializes the wrapper. The route's own
      // fresh bind succeeds because the login landed in between.
      binding: async () => {
        if (!opened) { opened = true; throw authError('login-required') }
        return { generation: 2, registrationId: 'registration', clientId: 'client', subject: 'subject' }
      },
      status: async () => ({ state: 'stored', registrations: [] }),
      // admit grounds a credential through auth.resolve; the store has no tokens, so the stub
      // answers with exactly the five fields central-request accepts (accessToken, epoch,
      // expiresAt, generation, registrationId) — the same record central-auth's resolve returns.
      resolve: async () => ({ accessToken: 'fixture-access', epoch: 0,
        expiresAt: Date.now() + 3600000, generation: 2, registrationId: 'registration' })
    })
  } })
  const body = await f.request('models/discover', { providerId: 'openai' })
  assert.deepEqual(body, { ok: true, added: ['openai/sol'], skipped: [] })
  assert.ok(opened, 'the wrapper opened through a thrown bind before the login landed')
})
