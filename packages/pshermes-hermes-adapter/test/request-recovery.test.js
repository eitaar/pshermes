import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { openHostOwnership } from '../src/host-ownership.js'
import { createCentralAuth, inspectCentralAuthentication } from '../src/central-auth.js'
import { inspectSystemProcess } from '../src/process-identity.js'
import { runAccountCommand } from '../src/account-cli.js'
import { runRequestRecovery } from '../src/request-recovery.js'
import { runStartup } from '../src/startup.js'

async function fixture(t, realAuthentication = false, bootId = 'fixture-boot') {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-request-recovery-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const ids = new Map([1, 2, 3, 4, 5].map(pid => [pid, { pid,
    started: /^\d+$/.test(bootId) ? String(BigInt(bootId) + BigInt(pid)) : 'process-' + pid, bootId }]))
  let binding = { generation: 'fixture-generation', registrationId: 'fixture-registration' }
  let auth
  if (realAuthentication) {
    auth = await createCentralAuth({ directory: join(directory, '.pshermes-auth'),
      ...(/^\d+$/.test(bootId) ? { bootId: async () => bootId } : {}), provider: {
      login: async () => ({ clientId: 'fixture-client', issuer: 'https://auth.openai.com', subject: 'fixture-subject', email: '',
        tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', idToken: 'fixture-id',
          expiresAt: Date.now() + 10000, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }),
      refresh: async () => { throw new Error('synthetic lost renewal') },
    } })
    const status = await auth.login({ expectedGeneration: (await auth.status()).generation })
    binding = { generation: status.generation, registrationId: status.active }
  }
  let authentication = { state: 'stored', generation: binding.generation, active: binding.registrationId, bootId }
  let inspectionFailure
  const open = processId => openHostOwnership({ directory }, { processId,
    inspectProcess: async pid => { if (pid === inspectionFailure) throw new Error('private OS failure'); return ids.get(pid) ?? null },
    inspectDescendant: async pid => ids.get(pid),
    inspectAuthentication: realAuthentication ? undefined : async () => authentication })
  const launcher = await open(1)
  await launcher.commission(async () => true)
  const nonce = await launcher.reserve('startup')
  const host = await open(2)
  await host.claimHost(nonce)
  await host.bindAuthentication(nonce, binding)
  const ticket = await host.reserveConsumer(nonce)
  await host.adoptConsumer(nonce, ticket, 3)
  const consumer = await openHostOwnership({ directory }, { processId: 3, requestProcessId: 4,
    inspectProcess: async pid => ids.get(pid) ?? null, inspectDescendant: async pid => ids.get(pid) })
  const requestId = await consumer.beginRequest(nonce, ticket, binding)
  await consumer.markRequestDispatched(nonce, ticket, requestId)
  await consumer.markRequestUncertain(nonce, ticket, requestId)
  const file = join(directory, '.pshermes-ownership/state.json')
  const before = await fs.readFile(file, 'utf8')
  const recovery = await open(5)
  return { directory, ids, file, before, host, nonce, requestId, recovery, open, auth, binding,
    options: { requestIds: [requestId], acknowledgeUnknownOutcome: true },
    stop() { for (const pid of [1, 2, 3, 4]) ids.delete(pid) },
    failInspection(pid) { inspectionFailure = pid },
    setAuthentication(value) { authentication = value } }
}

test('Windows public idle-owner retirement preserves evidence and requires verified returning login', { skip: process.platform !== 'win32', timeout: 180000 }, async t => {
  const operator = await inspectSystemProcess(process.pid)
  const priorBoot = String(BigInt(operator.bootId) - 100000000n)
  const f = await fixture(t, true, priorBoot)
  const before = JSON.parse(f.before)
  before.abandonments = [{ id: 'retained-unknown', at: 1, bootId: priorBoot, operator: before.owner.launcher,
    outcome: 'unknown', acknowledgment: 'possible-remote-completion-and-billing', owner: structuredClone(before.owner) }]
  before.owner.requests = []
  before.owner.consumers.push({ ticket: 'unadopted-prior-boot', process: null })
  await fs.writeFile(f.file, JSON.stringify(before))
  const authFile = join(f.directory, '.pshermes-auth/state.json')
  const authBefore = await fs.readFile(authFile, 'utf8')
  const history = join(f.directory, 'native-history.jsonl')
  await fs.writeFile(history, 'retained dummy history\n')
  const args = ['retire-owner', '--config-dir', f.directory, '--previous-boot', priorBoot,
    '--registration', f.binding.registrationId, '--acknowledge-prior-boot-retirement']
  const result = await runRequestRecovery(args)
  assert.equal(result.outcome, 'no-pending-requests')
  assert.deepEqual(result.requestIds, [])
  assert.equal(result.reauthorizationRequired, true)
  assert.equal(result.registrationId, f.binding.registrationId)
  const after = JSON.parse(await fs.readFile(f.file, 'utf8'))
  assert.equal(after.owner, null)
  assert.equal(after.bootId, operator.bootId)
  assert.deepEqual(after.abandonments.slice(0, -1), before.abandonments)
  assert.deepEqual(after.abandonments.at(-1).owner, before.owner)
  assert.equal(after.abandonments.at(-1).id, result.auditId)
  assert.equal(after.abandonments.at(-1).outcome, 'no-pending-requests')
  assert.equal(after.abandonments.at(-1).acknowledgment, 'prior-boot-owner-retirement')
  assert.equal(await fs.readFile(authFile, 'utf8'), authBefore)
  assert.equal(await fs.readFile(history, 'utf8'), 'retained dummy history\n')
  await assert.rejects(runRequestRecovery(args), { code: 'auth/recovery-mismatch' })
  for (const corrupt of [
    record => { record.owner.requests = structuredClone(before.abandonments[0].owner.requests) },
    record => { record.operator.bootId = record.bootId },
    record => { record.outcome = 'unknown'; record.acknowledgment = 'possible-remote-completion-and-billing' },
  ]) {
    const invalid = structuredClone(after); corrupt(invalid.abandonments.at(-1))
    const bytes = JSON.stringify(invalid); await fs.writeFile(f.file, bytes)
    await assert.rejects(runRequestRecovery(args), { code: 'auth/store-invalid' })
    assert.equal(await fs.readFile(f.file, 'utf8'), bytes)
    assert.equal(await fs.readFile(authFile, 'utf8'), authBefore)
  }
  await fs.writeFile(f.file, JSON.stringify(after))
  const guard = await openHostOwnership({ directory: f.directory })
  await assert.rejects(guard.reserve('startup'), { code: 'auth/reauth-required' })
  await assert.rejects(runAccountCommand({ operation: 'login', directory: f.directory, registrationId: 'wrong', consent: true }, {
    createAuth: async () => assert.fail('Wrong account must refuse before creating auth'), write: () => {},
  }), { code: 'auth/reauth-required' })
  const connected = await runAccountCommand({ operation: 'login', directory: f.directory,
    registrationId: f.binding.registrationId, consent: true }, {
    createAuth: options => createCentralAuth({ ...options, provider: {
      refresh: async () => assert.fail('Old credentials must not be refreshed'),
      login: async ({ registration }) => { assert.equal(registration.id, f.binding.registrationId); return returningResult(registration) },
    } }), openBrowser: async () => assert.fail('Dummy login must not open a browser'), write: () => {},
  })
  assert.equal(connected.active, f.binding.registrationId)
  const nonce = await guard.reserve('startup')
  await guard.release(nonce)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), after)
  assert.equal(await fs.readFile(history, 'utf8'), 'retained dummy history\n')
})

test('idle-owner CLI rejects incomplete, mixed and force intents before opening storage', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-retirement-arguments-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const base = ['retire-owner', '--config-dir', directory, '--previous-boot', '638800000000000000',
    '--registration', '00000000-0000-4000-8000-000000000001', '--acknowledge-prior-boot-retirement']
  for (const args of [base.slice(0, -1), [...base, '--force'], [...base, '--previous-boot', '638800000000000000'],
    [...base, '--registration', '00000000-0000-4000-8000-000000000001'], [...base, '--acknowledge-prior-boot-retirement'],
    [...base, '--request', '00000000-0000-4000-8000-000000000001'], [...base, '--acknowledge-possible-remote-completion-and-billing'],
    base.filter((_, index) => index !== 3 && index !== 4), base.filter((_, index) => index !== 5 && index !== 6),
    base.map(value => value === '638800000000000000' ? 'opaque-boot' : value),
  ]) await assert.rejects(runRequestRecovery(args), { code: 'auth/arguments-invalid' })
  assert.deepEqual(await fs.readdir(directory), [])
})

test('Windows prior-boot retirement preserves unknowns and keeps auth barred until matching returning authorization', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const operator = await inspectSystemProcess(process.pid)
  const priorBoot = String(BigInt(operator.bootId) - 100000000n)
  const f = await fixture(t, true, priorBoot)
  const authDirectory = join(f.directory, '.pshermes-auth')
  const authFile = join(authDirectory, 'state.json')
  const beforeAuth = await fs.readFile(authFile, 'utf8')
  const originalOwner = JSON.parse(f.before).owner
  f.stop(); f.ids.set(5, { ...operator, pid: 5 })
  const recovery = await f.open(5)
  const result = await recovery.abandonRequests(f.options)
  assert.equal(result.reauthorizationRequired, true)
  assert.equal(result.registrationId, f.binding.registrationId)
  assert.equal(await fs.readFile(authFile, 'utf8'), beforeAuth, 'no old token is refreshed or modified by retirement')
  const state = JSON.parse(await fs.readFile(f.file, 'utf8'))
  assert.equal(state.bootId, operator.bootId)
  assert.equal(state.owner, null)
  assert.equal(state.abandonments[0].bootId, priorBoot)
  assert.deepEqual(state.abandonments[0].owner, originalOwner)
  await assert.rejects(recovery.abandonRequests(f.options), { code: 'auth/recovery-mismatch' })
  await assert.rejects(inspectCentralAuthentication(authDirectory), { code: 'auth/reauth-required' })
  const provider = { refresh: async () => assert.fail('old refresh must never be replayed'), login: async ({ registration, onAuthorization }) => {
    assert.equal(registration.id, f.binding.registrationId)
    const contender = await openHostOwnership({ directory: f.directory })
    await assert.rejects(contender.reserve('startup'), { code: 'auth/owner-busy' })
    await onAuthorization('https://auth.openai.com/api/accounts/authorize?state=synthetic-returning-flow')
    return { clientId: registration.clientId, issuer: registration.issuer, subject: registration.subject, email: '',
      tokens: { accessToken: 'new-fixture-access', refreshToken: 'new-fixture-refresh', idToken: 'new-fixture-id',
        expiresAt: Date.now() + 3600000, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }
  } }
  const login = () => runAccountCommand({ operation: 'login', directory: f.directory,
    registrationId: result.registrationId, consent: true }, { createAuth: options => createCentralAuth({ ...options, provider }),
    openBrowser: async () => {}, write: () => {} })
  const correct = provider.login
  provider.login = async options => ({ ...await correct(options), subject: 'foreign-subject' })
  await assert.rejects(login(), { code: 'auth/identity-mismatch' })
  assert.equal(await fs.readFile(authFile, 'utf8'), beforeAuth)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), state)
  provider.login = correct
  const connected = await login()
  assert.equal(connected.active, f.binding.registrationId)
  const fresh = await inspectCentralAuthentication(authDirectory)
  assert.notEqual(fresh.generation, f.binding.generation)
  assert.equal(fresh.state, 'stored')
  const current = await openHostOwnership({ directory: f.directory })
  const nonce = await current.reserve('startup')
  await current.release(nonce)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), state)
})

test('Windows public returning login repairs owner-null after a second reboot using fresh real OS identity', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const operator = await inspectSystemProcess(process.pid)
  const authBoot = String(BigInt(operator.bootId) - 200000000n)
  const retirementBoot = String(BigInt(operator.bootId) - 100000000n)
  const f = await fixture(t, true, authBoot)
  const original = JSON.parse(f.before)
  original.abandonments = [{ id: 'older-unknown-audit', at: 1, bootId: authBoot, operator: original.owner.launcher,
    owner: structuredClone(original.owner), outcome: 'unknown', acknowledgment: 'possible-remote-completion-and-billing' }]
  await fs.writeFile(f.file, JSON.stringify(original))
  f.stop(); f.ids.set(5, { pid: 5, bootId: retirementBoot, started: String(BigInt(retirementBoot) + 5n) })
  await (await f.open(5)).abandonRequests(f.options)
  const retired = JSON.parse(await fs.readFile(f.file, 'utf8'))
  const authFile = join(f.directory, '.pshermes-auth/state.json')
  const beforeAuth = await fs.readFile(authFile, 'utf8')
  let entered = false
  await runAccountCommand({ operation: 'login', directory: f.directory, registrationId: f.binding.registrationId, consent: true }, {
    createAuth: options => createCentralAuth({ ...options, provider: {
      refresh: async () => assert.fail('Old refresh must not run'),
      login: async ({ registration }) => {
        entered = true
        assert.equal(registration.id, f.binding.registrationId)
        assert.equal(await fs.readFile(authFile, 'utf8'), beforeAuth)
        const reserved = JSON.parse(await fs.readFile(f.file, 'utf8'))
        assert.equal(reserved.bootId, operator.bootId)
        assert.equal(reserved.owner.mode, 'repair')
        assert.deepEqual(reserved.owner.launcher, operator)
        assert.deepEqual({ ...reserved, bootId: retirementBoot, owner: null }, retired)
        assert.equal(reserved.abandonments.length, 2)
        return returningResult(registration)
      },
    } }), openBrowser: async () => assert.fail('Offline test must not open browser'), write: () => {},
  })
  assert.equal(entered, true)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), { ...retired, bootId: operator.bootId })
  assert.equal((await inspectCentralAuthentication(join(f.directory, '.pshermes-auth'))).state, 'stored')
})

test('Windows prior-boot abandonment refuses real persisted uncertain refresh without changing either store', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const operator = await inspectSystemProcess(process.pid)
  const f = await fixture(t, true, String(BigInt(operator.bootId) - 100000000n))
  await assert.rejects(f.auth.resolve({ expectedGeneration: f.binding.generation }), { code: 'auth/refresh-uncertain' })
  const authFile = join(f.directory, '.pshermes-auth/state.json')
  const beforeAuth = await fs.readFile(authFile, 'utf8')
  assert.equal(JSON.parse(beforeAuth).registrations[f.binding.registrationId].attempt.kind, 'refresh')
  f.stop(); f.ids.set(5, { ...operator, pid: 5 })
  await assert.rejects((await f.open(5)).abandonRequests(f.options), { code: 'auth/reauth-required' })
  assert.equal(await fs.readFile(authFile, 'utf8'), beforeAuth)
  assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
})

async function retiredPriorBootFixture(t) {
  const operator = await inspectSystemProcess(process.pid)
  const f = await fixture(t, true, String(BigInt(operator.bootId) - 100000000n))
  f.stop(); f.ids.set(5, { ...operator, pid: 5 })
  await (await f.open(5)).abandonRequests(f.options)
  return f
}

const returningResult = registration => ({ clientId: registration.clientId, issuer: registration.issuer,
  subject: registration.subject, email: '', tokens: { accessToken: 'new-fixture-access', refreshToken: 'new-fixture-refresh',
    idToken: 'new-fixture-id', expiresAt: Date.now() + 3600000, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } })
const unrelatedProvider = { login: async () => returningResult({ clientId: 'unrelated-client', issuer: 'https://auth.openai.com', subject: 'unrelated-subject' }) }

test('Windows recovery refuses omitted or different saved registration and logout before creating auth or opening OAuth', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const f = await retiredPriorBootFixture(t)
  const authFile = join(f.directory, '.pshermes-auth/state.json')
  const other = await createCentralAuth({ directory: join(f.directory, '.pshermes-auth'), provider: unrelatedProvider })
  const unrelated = await other.login({ expectedGeneration: (await other.status()).generation })
  const beforeAuth = await fs.readFile(authFile, 'utf8')
  const beforeOwner = await fs.readFile(f.file, 'utf8')
  let authCreated = 0, browserOpened = 0
  for (const selection of [{ operation: 'login' }, { operation: 'login', registrationId: unrelated.active },
    { operation: 'logout' }, { operation: 'logout', registrationId: f.binding.registrationId }]) {
    await assert.rejects(runAccountCommand({ directory: f.directory, consent: true, ...selection }, {
      createAuth: async () => { authCreated++; return other }, openBrowser: async () => { browserOpened++ }, write: () => {},
    }), { code: 'auth/reauth-required' })
    assert.equal(await fs.readFile(authFile, 'utf8'), beforeAuth)
    assert.equal(await fs.readFile(f.file, 'utf8'), beforeOwner)
  }
  assert.equal(authCreated, 0)
  assert.equal(browserOpened, 0)
})

test('Windows recovery startup requires durable matching returning authorization without a second clearing write', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const f = await retiredPriorBootFixture(t)
  const beforeOwner = await fs.readFile(f.file, 'utf8')
  const authDirectory = join(f.directory, '.pshermes-auth')
  const other = await createCentralAuth({ directory: authDirectory, provider: unrelatedProvider })
  const unrelated = await other.login({ expectedGeneration: (await other.status()).generation })
  const current = await openHostOwnership({ directory: f.directory })
  await assert.rejects(current.reserve('startup'), { code: 'auth/reauth-required' })
  await assert.rejects(runStartup({ directory: f.directory, guarded: true, stopped: true }, {
    prepare: async () => assert.fail('Recovery must refuse before configuration preparation or publication'),
  }), { code: 'auth/reauth-required' })
  assert.equal(await fs.readFile(f.file, 'utf8'), beforeOwner)
  const returning = await createCentralAuth({ directory: authDirectory, provider: {
    login: async ({ registration }) => returningResult(registration),
  } })
  await returning.login({ registrationId: f.binding.registrationId, expectedGeneration: unrelated.generation })
  // No ownership update follows the auth commit: a lost post-login continuation must be recoverable.
  assert.equal(await fs.readFile(f.file, 'utf8'), beforeOwner)
  const reopened = await openHostOwnership({ directory: f.directory })
  const nonce = await reopened.reserve('startup')
  await reopened.release(nonce)
  assert.equal(await fs.readFile(f.file, 'utf8'), beforeOwner)
  await runAccountCommand({ operation: 'login', directory: f.directory, registrationId: unrelated.active, consent: true }, {
    createAuth: options => createCentralAuth({ ...options, provider: unrelatedProvider }), write: () => {}, openBrowser: async () => {},
  })
  const later = await reopened.reserve('startup')
  await reopened.release(later)
  assert.equal(await fs.readFile(f.file, 'utf8'), beforeOwner, 'completed recovery must not reappear after a later account switch')
})

test('Windows prior-boot proof rejects inequality alone, future boots and invalid recorded start ticks', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const operator = await inspectSystemProcess(process.pid)
  const priorBoot = String(BigInt(operator.bootId) - 100000000n)
  const f = await fixture(t, false, priorBoot)
  f.stop(); f.ids.set(5, { ...operator, pid: 5 })
  f.setAuthentication({ state: 'reauth-required', bootId: priorBoot, generation: f.binding.generation, active: f.binding.registrationId })
  const rebase = (state, bootId) => {
    state.bootId = bootId
    const owner = state.owner
    for (const identity of [owner.launcher, owner.host, ...owner.consumers.map(consumer => consumer.process),
      ...owner.requests.flatMap(request => [request.process, request.executor])].filter(Boolean)) {
      identity.bootId = bootId
      identity.started = /^\d+$/.test(bootId) ? String(BigInt(bootId) + 10n) : 'opaque-start'
    }
  }
  for (const corrupt of [
    state => { state.owner.host.started = 'malformed' },
    state => { state.owner.host.started = operator.bootId },
    state => { state.owner.host.started = String(BigInt(priorBoot) - 1n) },
    state => { state.owner.consumers[0].process.bootId = operator.bootId },
    state => rebase(state, String(BigInt(operator.bootId) + 1n)),
    state => rebase(state, 'opaque-prior-boot'),
    state => rebase(state, operator.bootId),
  ]) {
    const bad = JSON.parse(f.before); corrupt(bad)
    await fs.writeFile(f.file, JSON.stringify(bad))
    const unchanged = await fs.readFile(f.file, 'utf8')
    await assert.rejects(async () => (await f.open(5)).abandonRequests(f.options),
      error => ['auth/boot-changed', 'auth/store-invalid', 'auth/reauth-required'].includes(error.code))
    assert.equal(await fs.readFile(f.file, 'utf8'), unchanged)
  }
  await fs.writeFile(f.file, f.before)
  f.ids.set(5, { pid: 5, bootId: 'opaque-new-boot', started: 'new-start' })
  await assert.rejects((await f.open(5)).abandonRequests(f.options), { code: 'auth/boot-changed' })
  f.ids.set(5, { ...operator, pid: 5 })
  f.setAuthentication({ state: 'stored', bootId: operator.bootId, generation: f.binding.generation, active: f.binding.registrationId })
  await assert.rejects((await f.open(5)).abandonRequests(f.options), { code: 'auth/reauth-required' })
  assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
})

test('public recovery retires only exited real owner identities and preserves authentication and histories', { timeout: 120000 }, async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-recovery-cli-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const entry = join(directory, 'fixture.mjs')
  await fs.writeFile(entry, `
    import fs from 'node:fs/promises';
    import {fork} from 'node:child_process';
    import {once} from 'node:events';
    import {openHostOwnership} from ${JSON.stringify(new URL('../src/host-ownership.js', import.meta.url).href)};
    import {createCentralAuth} from ${JSON.stringify(new URL('../src/central-auth.js', import.meta.url).href)};
    import {initializeHostAuthentication} from ${JSON.stringify(new URL('../src/native-auth.js', import.meta.url).href)};
    globalThis.fetch=()=>{throw new Error('External network forbidden')};
    const directory=${JSON.stringify(directory)};
    const guard=await openHostOwnership({directory});
    if(process.argv[2]==='host'){
      await guard.claimHost(process.argv[3]);
      const authority=await initializeHostAuthentication(directory);
      const receipt=await authority.begin();
      await authority.uncertain(receipt.requestId);
      await fs.writeFile(directory+'/request.json',JSON.stringify({id:receipt.requestId}));
      process.disconnect();
    }else{
      await guard.commission(async()=>true);
      const auth=await createCentralAuth({directory:directory+'/.pshermes-auth',provider:{login:async()=>({
        clientId:'fixture-client',issuer:'https://auth.openai.com',subject:'fixture-subject',email:'',
        tokens:{accessToken:'private-fixture-access',refreshToken:'private-fixture-refresh',idToken:'private-fixture-id',
          expiresAt:Date.now()+3600000,scopes:['chatgpt.tokens.use.direct'],earliestRefreshAt:null}})}});
      await auth.login({expectedGeneration:(await auth.status()).generation});
      const nonce=await guard.reserve('startup');
      const child=fork(${JSON.stringify(entry)},['host',nonce],{stdio:['ignore','ignore','inherit','ipc']});
      const [code]=await once(child,'exit');
      if(code!==0)throw new Error('Synthetic owner failed');
    }
  `)
  const run = promisify(execFile)
  await run(process.execPath, [entry], { timeout: 80000 })
  const id = JSON.parse(await fs.readFile(join(directory, 'request.json'), 'utf8')).id
  const authFile = join(directory, '.pshermes-auth/state.json')
  const before = await fs.readFile(authFile, 'utf8')
  await fs.writeFile(join(directory, 'native-history.jsonl'), 'retained fixture history\n')
  const { stdout, stderr } = await run(process.execPath, [fileURLToPath(new URL('../src/startup.js', import.meta.url)),
    'recover', 'abandon', '--config-dir', directory, '--request', id, '--acknowledge-possible-remote-completion-and-billing'], { timeout: 30000 })
  const result = JSON.parse(stdout)
  assert.deepEqual(result.requestIds, [id])
  assert.equal(result.outcome, 'unknown')
  assert.doesNotMatch(stdout + stderr, /private-|accessToken|refreshToken|nonce/)
  assert.equal(await fs.readFile(authFile, 'utf8'), before)
  assert.equal(await fs.readFile(join(directory, 'native-history.jsonl'), 'utf8'), 'retained fixture history\n')
  const state = JSON.parse(await fs.readFile(join(directory, '.pshermes-ownership/state.json'), 'utf8'))
  assert.equal(state.owner, null)
  assert.equal(state.abandonments[0].owner.requests[0].id, id)
  assert.equal(state.abandonments[0].owner.requests[0].phase, 'uncertain')
})

test('request abandonment checks real protected authentication and never changes its bytes', async t => {
  const f = await fixture(t, true)
  const file = join(f.directory, '.pshermes-auth/state.json')
  const before = await fs.readFile(file, 'utf8')
  f.stop()
  const lock = join(f.directory, '.pshermes-auth/login.lock')
  await fs.mkdir(lock)
  try {
    await assert.rejects(f.recovery.abandonRequests(f.options), { code: 'auth/owner-busy' })
    assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
  } finally { await fs.rmdir(lock) }
  await f.recovery.abandonRequests(f.options)
  assert.equal(await fs.readFile(file, 'utf8'), before)
})

test('uncertain real renewal cannot be bypassed by inference abandonment', async t => {
  const f = await fixture(t, true)
  await assert.rejects(f.auth.resolve({ expectedGeneration: f.binding.generation }), { code: 'auth/refresh-uncertain' })
  f.stop()
  await assert.rejects(f.recovery.abandonRequests(f.options), { code: 'auth/reauth-required' })
  assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
})

test('recovery CLI rejects missing acknowledgment, duplicate IDs and force options before opening storage', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  for (const args of [[], ['abandon'], ['abandon', '--config-dir', '/missing', '--request', id],
    ['abandon', '--config-dir', '/missing', '--request', id, '--request', id, '--acknowledge-possible-remote-completion-and-billing'],
    ['abandon', '--config-dir', '/missing', '--request', id, '--acknowledge-possible-remote-completion-and-billing', '--force']]) {
    await assert.rejects(runRequestRecovery(args), { code: 'auth/arguments-invalid' })
  }
})

test('recovery does not initialize an uncommissioned installation', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-recovery-absent-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  await assert.rejects(runRequestRecovery(['abandon', '--config-dir', directory, '--request',
    '00000000-0000-4000-8000-000000000001', '--acknowledge-possible-remote-completion-and-billing']), { code: 'auth/store-missing' })
  assert.deepEqual(await fs.readdir(directory), [])
})

test('explicit request abandonment preserves unknown evidence atomically and permits only later fresh ownership', async t => {
  const f = await fixture(t)
  f.stop()
  const result = await f.recovery.abandonRequests(f.options)
  assert.deepEqual(result.requestIds, [f.requestId])
  assert.equal(result.outcome, 'unknown')
  const after = JSON.parse(await fs.readFile(f.file, 'utf8'))
  const original = JSON.parse(f.before)
  assert.equal(after.owner, null)
  assert.deepEqual(after.abandonments[0].owner, original.owner)
  assert.equal(after.abandonments[0].outcome, 'unknown')
  assert.equal(after.abandonments[0].acknowledgment, 'possible-remote-completion-and-billing')
  assert.equal(after.abandonments[0].operator.pid, 5)
  assert.equal(after.abandonments[0].id, result.auditId)
  await assert.rejects(f.recovery.abandonRequests(f.options), { code: 'auth/recovery-mismatch' })
  const retained = JSON.stringify(after.abandonments)
  const next = await f.recovery.reserve('startup')
  await f.recovery.release(next)
  assert.equal(JSON.stringify(JSON.parse(await fs.readFile(f.file, 'utf8')).abandonments), retained)
  assert.equal(JSON.stringify(result).includes('nonce'), false)
})

test('competing recovery operators cannot duplicate abandonment or erase its audit', async t => {
  const f = await fixture(t)
  const peer = await f.open(5)
  f.stop()
  const outcomes = await Promise.allSettled([f.recovery.abandonRequests(f.options), peer.abandonRequests(f.options)])
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1)
  assert.equal(outcomes.find(outcome => outcome.status === 'rejected').reason.code, 'auth/recovery-mismatch')
  const state = JSON.parse(await fs.readFile(f.file, 'utf8'))
  assert.equal(state.owner, null)
  assert.equal(state.abandonments.length, 1)
  assert.equal(state.abandonments[0].owner.requests[0].id, f.requestId)
})

for (const pid of [1, 2, 3, 4]) test(`request abandonment refuses live recorded identity ${pid}`, async t => {
  const f = await fixture(t)
  const live = f.ids.get(pid)
  f.stop(); f.ids.set(pid, live)
  await assert.rejects(f.recovery.abandonRequests(f.options), { code: 'auth/owner-busy' })
  assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
})

test('request abandonment refuses unknown liveness and accepts only verified identity replacement, never kills it', async t => {
  const f = await fixture(t)
  f.stop(); f.failInspection(4)
  await assert.rejects(f.recovery.abandonRequests(f.options), { code: 'auth/owner-unknown' })
  assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
  f.failInspection(undefined)
  f.ids.set(4, { pid: 4, started: 'unrelated-new-process', bootId: 'fixture-boot' })
  await f.recovery.abandonRequests(f.options)
  assert.equal(f.ids.get(4).started, 'unrelated-new-process')
})

for (const status of ['reauth-required', 'signed-out', 'plan-disabled']) test(`request abandonment refuses ${status} authentication without retiring ownership`, async t => {
  const f = await fixture(t)
  f.stop(); f.setAuthentication({ state: status, generation: 'fixture-generation', active: 'fixture-registration' })
  await assert.rejects(f.recovery.abandonRequests(f.options), { code: 'auth/reauth-required' })
  assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
})

test('request abandonment requires acknowledgment, exact unique full request set and unchanged account binding', async t => {
  const f = await fixture(t)
  f.stop()
  for (const options of [{ requestIds: [f.requestId] }, { ...f.options, requestIds: [] },
    { ...f.options, requestIds: [f.requestId, f.requestId] }, { ...f.options, requestIds: ['foreign-request'] },
    { ...f.options, requestIds: [f.requestId], force: true }]) {
    await assert.rejects(f.recovery.abandonRequests(options), error => /^auth\/(arguments-invalid|recovery-mismatch)$/.test(error.code))
    assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
  }
  f.setAuthentication({ state: 'stored', generation: 'different', active: 'fixture-registration' })
  await assert.rejects(f.recovery.abandonRequests(f.options), { code: 'auth/adoption-required' })
  assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
})

test('an unadopted launch and changed boot are not recoverable by request abandonment', async t => {
  const f = await fixture(t)
  await f.host.reserveConsumer(f.nonce)
  f.stop()
  const before = await fs.readFile(f.file, 'utf8')
  await assert.rejects(f.recovery.abandonRequests(f.options), { code: 'auth/owner-unknown' })
  assert.equal(await fs.readFile(f.file, 'utf8'), before)
  // Missing enrollment identity must not mask the separate invalid-boot proof oracle.
  const g = await fixture(t)
  g.stop()
  g.ids.set(5, { pid: 5, started: 'process-5', bootId: 'different-boot' })
  const otherBoot = await g.open(5)
  await assert.rejects(otherBoot.abandonRequests(g.options), { code: 'auth/boot-changed' })
  assert.equal(await fs.readFile(g.file, 'utf8'), g.before)
  assert.equal(await fs.readFile(f.file, 'utf8'), before)
})
