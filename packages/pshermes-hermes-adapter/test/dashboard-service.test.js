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
    '': ['error', 'ok', 'incomplete', 'committed', 'refused', 'perRuntime', 'registryValid', 'usesChatgpt', 'auth', 'pending', 'ready', 'hostRestartRequired'],
    ready: ['state', 'defect'],
    'incomplete[]': ['providerId', 'secretEnv'], perRuntime: ['hermes', 'pi', 'dsh'], pending: ['hermes', 'pi', 'dsh'],
    auth: ['generation', 'active', 'state', 'registrations'],
    'auth.registrations[]': ['id', 'label', 'pending', 'connected', 'remoteRevocation'],
  }
  const visit = (value, path) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, `${path}[]`)
      return
    }
    if (!value || typeof value !== 'object') return
    assert(schemas[path], `unexpected object at ${path}`)
    for (const key of Object.keys(value)) {
      assert(schemas[path].includes(key), `unexpected response field ${path}.${key}`)
      visit(value[key], path ? `${path}.${key}` : key)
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
  await fs.writeFile(join(f.directory, '.env'), `EXAMPLE_KEY='${plantedKey}'\n`, { mode: 0o600 })
  const applyEngine = { requestApply: async () => applied }
  const registered = new Map()
  installDashboardService({ effect: fn => fn(), connection: { fetch: { register(route) {
    assert.equal(route.requestBody, 'buffered')
    assert.deepEqual(route.methods, [routeMethods[route.path.slice(dashboard.length)]])
    registered.set(route.path, route)
  } } } }, { directory: f.directory, applyEngine }, { createAuth: f.createAuth, openBrowser: async () => {} })
  assert.deepEqual([...registered.keys()].sort(), Object.keys(routeMethods).map(path => dashboard + path).sort())
  const request = async (path, input = {}, status = 200, contentType = 'application/json', raw = false) => {
    const method = routeMethods[path]
    const response = await registered.get(`${dashboard}${path}`).fetch(new Request(`http://localhost${dashboard}${path}`, {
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
  providers: {
    pshermes: { baseUrl: 'http://127.0.0.1:43210/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
    example: { baseUrl: 'https://example.invalid/v1', api: 'openai-completions', apiKeyEnv: 'EXAMPLE_KEY' } },
  models: { 'example/basic': modelDefinition },
  defaults: { hermes: 'example/basic', pi: 'example/basic', dsh: 'example/basic' },
  runtimes: { pi: { directory: join(directory, 'pi') }, hermes: { directory: join(directory, 'hermes') },
    dsh: { configFile: join(directory, 'dsh.yml') } } })
const setupDsh = directory => ['- id: llm-pi-ai', '  config: { providers: {} }', '- id: pshermes-hermes-adapter', '  config:',
  `    localProviderDirectory: ${JSON.stringify(directory)}`, ''].join('\n')
// Only dsh routes to the chatgpt provider: pi/hermes would otherwise publish past the gate.
const chatgptSetupRegistry = directory => {
  const base = setupRegistry(directory)
  return { ...base,
    providers: { ...base.providers, openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' } },
    models: { ...base.models,
      'openai/sol': { provider: 'openai', model: 'sol', capabilities: modelDefinition.capabilities } },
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
  await fs.writeFile(join(f.directory, '.env'), `EXAMPLE_KEY='${plantedKey}'\nLOCAL_INFERENCE=local-inference-key\n`, { mode: 0o600 })
  await fs.writeFile(join(f.directory, 'dsh.yml'), setupDsh(f.directory))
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
    const route = registered.get(`${dashboard}${path}`)
    if (route === undefined) return { status: 404, body: undefined }
    const response = await route.fetch(new Request(`http://localhost${dashboard}${path}`, { method: 'POST',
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

const setupPerRuntime = { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' }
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
    const response = await registered.get(`${dashboard}overview`).fetch(new Request(`http://localhost${dashboard}overview`))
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
  assert.equal(first.usesChatgpt, false, 'an unreferenced ChatGPT provider needs no login')
  assert.equal(first.auth.state, 'stored')
  assert.deepEqual(first.pending, { hermes: 'none', pi: 'none', dsh: 'none' })
  const draft = dataRegistry()
  draft.providers.second = { ...draft.providers.example, apiKeyEnv: 'SECOND_KEY' }
  draft.models['openai/sol'] = { ...modelDefinition, provider: 'openai' }
  // A ChatGPT provider matters only once a default routes to it.
  draft.defaults.dsh = 'openai/sol'
  const file = join(f.directory, 'models.yml')
  await fs.writeFile(file, JSON.stringify(draft))
  for (const key of ["SECONDKEY='typo'", "SECOND_KEY='  '"]) {
    await fs.writeFile(join(f.directory, '.env'), `EXAMPLE_KEY='${plantedKey}'\n${key}\n`)
    const view = await f.request('overview')
    assert.equal(view.usesChatgpt, true)
    assert.deepEqual(view.incomplete, [{ providerId: 'second', secretEnv: 'SECOND_KEY' }])
  }
  delete draft.models['openai/sol']
  draft.defaults.dsh = 'example/basic'
  await fs.writeFile(file, JSON.stringify(draft))
  assert.equal((await f.request('overview')).usesChatgpt, false)
  await fs.rm(join(f.directory, '.env'))
  assert.equal((await f.request('overview')).incomplete.length, 2)
  for (const invalid of ['providers: [', JSON.stringify({ ...draft, secret: plantedKey }), null]) {
    if (invalid === null) await fs.rm(file)
    else await fs.writeFile(file, invalid)
    const view = await f.request('overview')
    assert.equal(view.registryValid, false)
    assert.equal(view.incomplete, undefined, 'invalid input cannot establish missing credentials')
  }
})

test('dashboard Apply preserves per-runtime outcomes and redacts internal errors', async t => {
  const f = await dataFixture(t)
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
  await f.request('auth/login', { consent: true })
  await f.request('auth/logout')
  await fs.writeFile(join(f.directory, '.pshermes-pending.json'), plantedKey)
  await f.request('overview', {}, 500)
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
  assert.deepEqual([...registered.keys()], [`${dashboard}overview`], 'only the overview is mounted')
  const overview = await registered.get(`${dashboard}overview`).fetch(new Request(`http://localhost${dashboard}overview`))
  assert.equal(overview.status, 200, 'the owner sees the defect instead of a 500')
  assert.equal(overview.headers.get('cache-control'), 'no-store')
  const body = await overview.json()
  assert.deepEqual(body.ready, ready, 'the exact defect text reaches the alert the client renders')
  assert.equal(body.registryValid, false)
  assert.deepEqual(body.auth, { state: 'signed-out', active: null, registrations: [] })
  assert.deepEqual(body.pending, {})
  assert.equal(body.incomplete, undefined, 'an unverifiable registry omits incomplete rather than inventing it')
  allowlistedData(body)
  assert.deepEqual(reached, [], 'no auth store is opened on an unclassifiable directory')
  assert.equal(await fs.readFile(registry, 'utf8'), 'version: 1\nproviders: {}\n', 'cwd registry is untouched')
})
