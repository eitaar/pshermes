import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { createCentralAuth } from '../src/central-auth.js'
import { openHostOwnership } from '../src/host-ownership.js'

async function fixture(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-account-cli-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const guard = await openHostOwnership({ directory })
  await guard.commission(async () => true)
  const calls = []
  const output = []
  const provider = {
    async login({ registration, onAuthorization, signal }) {
      signal.throwIfAborted()
      calls.push(registration?.id ?? 'new')
      await onAuthorization('https://auth.openai.com/api/accounts/authorize?id_token_hint=private-hint')
      return { clientId: registration?.clientId ?? 'fixture-issued-client', issuer: 'https://auth.openai.com', subject: 'fixture-subject', email: 'private@example.test',
        tokens: { accessToken: 'private-access', refreshToken: 'private-refresh', idToken: 'private-id',
          expiresAt: Date.now() + 3600000, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }
    },
    async revoke() { return false },
  }
  const deps = { createAuth: options => createCentralAuth({ ...options, provider, bootId: async () => 'fixture-boot' }),
    openBrowser: async () => {}, write: value => output.push(value) }
  const { runAccountCommand } = await import('../src/account-cli.js')
  return { directory, guard, calls, output, provider, deps, run: options => runAccountCommand({ directory, ...options }, deps) }
}

test('guarded account login and returning selection expose no tokens or authorization URL', async t => {
  const f = await fixture(t)
  await assert.rejects(f.run({ operation: 'login' }), /consent-required/)
  assert.deepEqual(f.calls, [])
  const first = await f.run({ operation: 'login', consent: true })
  assert.equal(first.registrations.length, 1)
  const id = first.registrations[0].id
  await f.run({ operation: 'login', consent: true, registrationId: id })
  assert.deepEqual(f.calls, ['new', id])
  const status = await f.run({ operation: 'status' })
  assert.equal(status.active, id)
  assert.doesNotMatch(JSON.stringify([first, status, f.output]), /private-|example\.test|id_token_hint|accessToken|refreshToken/)
  const logout = await f.run({ operation: 'logout' })
  assert.equal(logout.state, 'signed-out')
  assert.equal(logout.remoteRevocation, 'unconfirmed')
  assert.equal(logout.registrations[0].connected, false)
  assert.equal(logout.registrations[0].id, id)
})

test('account commands cannot race Host startup and cancellation never opens a browser', async t => {
  const f = await fixture(t)
  const nonce = await f.guard.reserve('startup')
  await assert.rejects(f.run({ operation: 'login', consent: true }), /owner-busy/)
  assert.deepEqual(f.calls, [])
  await f.guard.release(nonce)
  f.deps.signal = AbortSignal.abort(new Error('private-cancellation'))
  await assert.rejects(f.run({ operation: 'login', consent: true }), error => /cancelled/.test(error.message) && !/private/.test(error.message))
  assert.deepEqual(f.calls, [])
})

test('public pshermes auth status uses the guarded account command', async t => {
  const f = await fixture(t)
  const { stdout, stderr } = await promisify(execFile)(process.execPath,
    [fileURLToPath(new URL('../src/startup.js', import.meta.url)), 'auth', 'status', '--config-dir', f.directory], { timeout: 30000 })
  assert.equal(JSON.parse(stdout).state, 'signed-out')
  assert.equal(stderr, '')
})

test('account provider failure is redacted and releases stopped-operation exclusion', async t => {
  const f = await fixture(t)
  f.provider.login = async () => { throw new Error('private-refresh-secret') }
  await assert.rejects(f.run({ operation: 'login', consent: true }), error => !/private/.test(error.message))
  const nonce = await f.guard.reserve('startup')
  await f.guard.release(nonce)
  assert.doesNotMatch(JSON.stringify(f.output), /private/)
})
