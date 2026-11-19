import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCentralAuth } from '../src/central-auth.js'
import { installDashboardService } from '../src/dashboard-service.js'
import { openHostAdmissions } from '../src/native-auth.js'

export const dashboard = '/api/pshermes/dashboard/'
export const routeMethods = { overview: 'GET', providers: 'POST', 'providers/secret': 'POST', models: 'POST',
  'models/update': 'POST', 'models/remove': 'POST', 'models/discover': 'POST', defaults: 'POST', registry: 'POST', apply: 'POST',
  'auth/login': 'POST', 'auth/logout': 'POST' }
const base = dashboard + 'auth/'
export function routes(directory, deps) {
  const registered = new Map()
  const ctx = { effect: fn => fn(), connection: { fetch: { register(route) {
    assert.deepEqual(route.methods, route.path.endsWith('/registry') ? ['GET', 'POST'] : [routeMethods[route.path.slice(dashboard.length)]])
    assert.equal(route.requestBody, 'buffered')
    registered.set(route.path, route)
  } } } }
  installDashboardService(ctx, { directory }, deps)
  assert.deepEqual([...registered.keys()].sort(), Object.keys(routeMethods).map(path => dashboard + path).sort())
  return async (operation, input, contentType = 'application/json', raw = false) => {
    const response = await registered.get(base + operation).fetch(new Request('http://localhost' + base + operation, {
      method: 'POST', headers: { 'content-type': contentType }, body: raw ? input : JSON.stringify(input),
    }))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return { status: response.status, body: await response.json() }
  }
}
export async function fixture(t) {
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

// Run the installed Host admission seams against the real store and dashboard login route.
export async function switchingHost(t) {
  const f = await fixture(t)
  await f.login()
  const host = await openHostAdmissions(f.directory, { createAuth: f.createAuth })
  const request = routes(f.directory, { createAuth: f.createAuth, openBrowser() {} })
  const preflights = []
  const select = host.forBinding
  host.forBinding = binding => {
    const authority = select(binding)
    return { ...authority, preflight(options) { preflights.push(binding.generation); return authority.preflight(options) } }
  }
  const resolve = f.auth.resolve
  const resolved = t.mock.method(f.auth, 'resolve')
  return { host, preflights, resolve, resolved, current: f.auth.binding, async login(account) {
    f.provider.subject = 'subject-' + account
    // Provision a distinct identity explicitly; dashboard login now re-admits it.
    await f.login()
    assert.equal((await request('login', { consent: true })).status, 200)
    return f.auth.binding()
  } }
}
export const identityOf = ({ clientId, subject }) => ({ clientId, subject })
export const changedAccount = { code: 'auth/account-changed', message: 'The signed-in account changed. Start an explicit new session to continue.' }
