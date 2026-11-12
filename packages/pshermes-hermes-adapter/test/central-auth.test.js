import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createCentralAuth } from '../src/central-auth.js'

const tokens = (now, suffix = '1') => ({ accessToken: 'access-secret-' + suffix, refreshToken: 'refresh-secret-' + suffix,
  idToken: 'id-secret', expiresAt: now + 3600000, scopes: ['openid', 'chatgpt.tokens.use.direct'], earliestRefreshAt: null })
async function setup(t, overrides = {}) {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-core-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  let now = 1000000
  let refreshes = 0
  const provider = { login: async () => ({ clientId: 'oaiapp_fixture', issuer: 'https://auth.openai.com', subject: 'subject-1', email: 'owner@example.test', tokens: tokens(now) }),
    refresh: async () => { refreshes++; return tokens(now, '2') }, revoke: async () => true, ...overrides }
  const options = { directory: join(root, 'auth'), provider, now: () => now, bootId: async () => 'boot-1' }
  const auth = await createCentralAuth(options)
  return { auth, options, provider, expire: () => { now += 3590000 }, refreshes: () => refreshes }
}

test('login persists a verified registration; status is redacted and resolve is access-only', async t => {
  const { auth, options } = await setup(t)
  const initial = await auth.status()
  assert.equal(initial.state, 'signed-out')
  const signed = await auth.login({ expectedGeneration: initial.generation, onAuthorization: () => {} })
  assert.equal(signed.state, 'stored')
  assert.equal(signed.registrations.length, 1)
  assert(!JSON.stringify(signed).includes('secret'))
  const access = await auth.resolve({ expectedGeneration: signed.generation })
  assert.deepEqual(Object.keys(access).sort(), ['accessToken', 'epoch', 'expiresAt', 'generation', 'registrationId'])
  assert.equal(access.accessToken, 'access-secret-1')
  const reopened = await createCentralAuth(options)
  assert.equal((await reopened.status()).active, signed.active)
  const backwards = await createCentralAuth({ ...options, now: () => 999999 })
  await assert.rejects(backwards.resolve({ expectedGeneration: signed.generation }), { code: 'auth/clock-invalid' })
})

test('two central instances share one refresh and persist the exact replacement tuple', async t => {
  const { auth, options, expire, refreshes } = await setup(t)
  const signed = await auth.login({ expectedGeneration: (await auth.status()).generation })
  const second = await createCentralAuth(options)
  expire()
  const results = await Promise.all([auth, second].map(instance => instance.resolve({ expectedGeneration: signed.generation })))
  assert.equal(refreshes(), 1)
  assert.deepEqual(results[0], results[1])
  assert.equal(results[0].accessToken, 'access-secret-2')
  const saved = JSON.parse(await fs.readFile(join(options.directory, 'state.json'), 'utf8'))
  assert.deepEqual(saved.registrations[signed.active].tokens, tokens(4590000, '2'))
  assert.equal(saved.registrations[signed.active].epoch, 1)
})

test('ambiguous refresh is durable and never replays after reopen', async t => {
  let calls = 0
  const { auth, options, expire } = await setup(t, { refresh: async () => { calls++; throw new Error('refresh-secret-sensitive') } })
  const signed = await auth.login({ expectedGeneration: (await auth.status()).generation })
  expire()
  await assert.rejects(auth.resolve({ expectedGeneration: signed.generation }), { code: 'auth/refresh-uncertain' })
  const reopened = await createCentralAuth(options)
  await assert.rejects(reopened.resolve({ expectedGeneration: signed.generation }), { code: 'auth/reauth-required' })
  assert.equal(calls, 1)
  assert.equal((await reopened.status()).state, 'reauth-required')
})

test('logout clears tokens but retains registration and reports unconfirmed remote revocation', async t => {
  const { auth, options } = await setup(t, { revoke: async () => { throw new Error('refresh-secret-sensitive') } })
  const signed = await auth.login({ expectedGeneration: (await auth.status()).generation })
  const out = await auth.logout({ expectedGeneration: signed.generation, registrationId: signed.active })
  assert.equal(out.remoteRevocation, 'unconfirmed')
  assert.equal(out.state, 'signed-out')
  assert.equal(out.registrations[0].id, signed.active)
  assert(!JSON.stringify(out).includes('secret'))
  assert.equal(JSON.parse(await fs.readFile(join(options.directory, 'state.json'), 'utf8')).registrations[signed.active].tokens, null)
  await assert.rejects(auth.resolve({ expectedGeneration: signed.generation }), { code: 'auth/adoption-required' })
  const repeated = await auth.logout({ expectedGeneration: out.generation, registrationId: signed.active })
  assert.equal(repeated.remoteRevocation, 'unconfirmed')
})

test('new account keeps inactive credentials; returning identity mismatch and cancellation preserve active state', async t => {
  const { auth, options, provider } = await setup(t)
  const first = await auth.login({ expectedGeneration: (await auth.status()).generation })
  provider.login = async () => ({ clientId: 'oaiapp_second', issuer: 'https://auth.openai.com', subject: 'subject-2', email: 'owner@example.test', tokens: tokens(1000000, 'other') })
  const second = await auth.login({ expectedGeneration: first.generation })
  assert.equal(second.registrations.length, 2)
  const saved = JSON.parse(await fs.readFile(join(options.directory, 'state.json'), 'utf8'))
  assert.equal(saved.registrations[first.active].tokens.refreshToken, 'refresh-secret-1')
  await assert.rejects(auth.login({ registrationId: first.active, expectedGeneration: second.generation }), { code: 'auth/identity-mismatch' })
  assert.equal((await auth.status()).generation, second.generation)
  await assert.rejects(auth.login({ expectedGeneration: second.generation, signal: AbortSignal.abort() }))
  assert.equal((await auth.status()).generation, second.generation)
  // A recorded boot id is diagnostic only: systemLastBootUpTime moves on some machines within one boot,
  // so gating a stored credential on it produced false re-authentications.
  const later = await createCentralAuth({ ...options, bootId: async () => 'boot-2' })
  assert.ok((await later.resolve({ expectedGeneration: second.generation })).accessToken)
})

test('logout durably removes local tokens before a stalled remote revocation can exhaust its deadline', async t => {
  const { auth, options, provider } = await setup(t)
  const signed = await auth.login({ expectedGeneration: (await auth.status()).generation })
  let tokensAtRemoteCall
  provider.revoke = async () => {
    tokensAtRemoteCall = JSON.parse(await fs.readFile(join(options.directory, 'state.json'), 'utf8')).registrations[signed.active].tokens
    throw new Error('synthetic remote timeout')
  }
  assert.equal((await auth.logout({ expectedGeneration: signed.generation })).state, 'signed-out')
  assert.equal(tokensAtRemoteCall, null)
})

test('late verified login cannot resurrect an account after logout', async t => {
  const { auth, provider } = await setup(t)
  const first = await auth.login({ expectedGeneration: (await auth.status()).generation })
  let started, finish
  const begun = new Promise(resolve => { started = resolve })
  provider.login = () => { started(); return new Promise(resolve => { finish = resolve }) }
  const pending = auth.login({ registrationId: first.active, expectedGeneration: first.generation })
  pending.catch(() => {})
  await begun
  const out = await auth.logout({ expectedGeneration: first.generation })
  finish({ clientId: 'oaiapp_fixture', issuer: 'https://auth.openai.com', subject: 'subject-1', tokens: tokens(1000000) })
  await assert.rejects(pending, { code: 'auth/adoption-required' })
  assert.equal((await auth.status()).generation, out.generation)
})

test('a rotation write failure preserves uncertainty and does not replay old refresh on retry', async t => {
  let calls = 0
  const rename = fs.rename
  const { auth, options, expire, provider } = await setup(t)
  const signed = await auth.login({ expectedGeneration: (await auth.status()).generation })
  provider.refresh = async () => {
    calls++
    t.mock.method(fs, 'rename', async (...args) => {
      if (args[1] === join(options.directory, 'state.json')) throw new Error('synthetic write failure')
      return rename(...args)
    })
    return tokens(4590000, '2')
  }
  expire()
  await assert.rejects(auth.resolve({ expectedGeneration: signed.generation }), { code: 'auth/refresh-uncertain' })
  t.mock.restoreAll()
  await assert.rejects(auth.resolve({ expectedGeneration: signed.generation }), { code: 'auth/reauth-required' })
  assert.equal(calls, 1)
})

test('identity-only sign-in is stored without enabling plan inference or attempting refresh', async t => {
  const { auth } = await setup(t, { login: async () => ({ clientId: 'oaiapp_identity', issuer: 'https://auth.openai.com', subject: 'subject-1',
    tokens: { ...tokens(1000000), refreshToken: null, scopes: ['openid'] } }), refresh: () => assert.fail('identity-only refresh') })
  const signed = await auth.login({ expectedGeneration: (await auth.status()).generation })
  assert.equal(signed.state, 'plan-disabled')
  await assert.rejects(auth.resolve({ expectedGeneration: signed.generation }), { code: 'auth/plan-disabled' })
  assert.equal((await auth.logout({ expectedGeneration: signed.generation })).remoteRevocation, 'not-applicable')
})

test('issued registration survives failed exchange and is reused without replacing the active account', async t => {
  const { auth, provider, options } = await setup(t)
  const signed = await auth.login({ expectedGeneration: (await auth.status()).generation })
  provider.login = async ({ onRegistration }) => { await onRegistration('oaiapp_pending'); throw new Error('synthetic exchange failure') }
  await assert.rejects(auth.login({ expectedGeneration: signed.generation }), { code: 'auth/operation-failed' })
  const saved = await auth.status()
  assert.equal(saved.active, signed.active)
  const pending = saved.registrations.find(record => record.pending)
  assert(pending)
  const before = JSON.parse(await fs.readFile(join(options.directory, 'state.json'), 'utf8')).registrations[signed.active]
  assert.equal(before.tokens.refreshToken, 'refresh-secret-1')
  provider.login = async ({ registration }) => {
    assert.equal(registration.clientId, 'oaiapp_pending')
    assert.equal(registration.subject, null)
    return { clientId: registration.clientId, issuer: 'https://auth.openai.com', subject: 'verified-new-user', tokens: tokens(1000000, 'pending') }
  }
  const connected = await auth.login({ registrationId: pending.id, expectedGeneration: saved.generation })
  assert.equal(connected.active, pending.id)
  assert.equal(connected.registrations.find(record => record.id === pending.id).pending, false)
})

test('two separate processes renew once through the actual central Module', async t => {
  const { auth, options } = await setup(t)
  const signed = await auth.login({ expectedGeneration: (await auth.status()).generation })
  const log = join(options.directory, 'synthetic-refresh-count')
  const program = `
    import fs from 'node:fs/promises';
    import assert from 'node:assert/strict';
    import { createCentralAuth } from ${JSON.stringify(new URL('../src/central-auth.js', import.meta.url).href)};
    const auth = await createCentralAuth({ directory: ${JSON.stringify(options.directory)}, now: () => 4590000, bootId: async () => 'boot-1', provider: {
      refresh: async () => { await fs.appendFile(${JSON.stringify(log)}, 'refresh\\n'); return ${JSON.stringify(tokens(4590000, '2'))}; }
    }});
    const access = await auth.resolve({ expectedGeneration: ${JSON.stringify(signed.generation)} });
    assert.equal(access.accessToken, 'access-secret-2'); assert.equal(access.epoch, 1);
    console.log('adopted');
  `
  const results = await Promise.all([1, 2].map(() => promisify(execFile)(process.execPath, ['--input-type=module', '-e', program], { timeout: 30000, windowsHide: true })))
  assert(results.every(result => result.stdout.trim() === 'adopted'))
  assert.equal(await fs.readFile(log, 'utf8'), 'refresh\n')
})
