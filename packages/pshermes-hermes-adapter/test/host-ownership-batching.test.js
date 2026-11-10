import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerHooks } from 'node:module'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createRequestAuthority } from '../src/central-request.js'
import { createCentralAuth, inspectAbandonmentAuthentication } from '../src/central-auth.js'

// Module mocking preserves the native-default identity comparison that enables Windows batching.
const key = Symbol.for('pshermes.test.ownership-batching')
const identityModule = new URL('../src/process-identity.js', import.meta.url).href
const hook = registerHooks({ load(url, context, nextLoad) {
  if (url !== identityModule) return nextLoad(url, context)
  return { format: 'module', shortCircuit: true, source: `
    const fixture = () => globalThis[Symbol.for('pshermes.test.ownership-batching')];
    export const inspectSystemProcess = async pid => structuredClone(fixture().identities.get(pid) ?? null);
    export const inspectSystemDescendant = async pid => fixture().descendant ? fixture().descendant(pid) : inspectSystemProcess(pid);
    export const inspectSystemProcesses = async pids => fixture().batch(pids);
  ` }
} })
after(() => { hook.deregister(); delete globalThis[key] })
const { openHostOwnership } = await import('../src/host-ownership.js')
const { runAccountCommand } = await import('../src/account-cli.js')
const windows = { skip: process.platform !== 'win32', timeout: 120000 }
const currentBoot = '638900000000000000', oldBoot = '638800000000000000'
const identity = (pid, bootId) => ({ pid, bootId, started: String(BigInt(bootId) + BigInt(pid)) })

async function fixture(t, { sameBoot = false, operatorStarted } = {}) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-ownership-batching-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const operator = { ...identity(5, currentBoot), ...(operatorStarted ? { started: operatorStarted } : {}) }
  const executor = identity(6, currentBoot)
  const boot = sameBoot ? currentBoot : oldBoot
  const control = { identities: new Map([[5, operator], [6, executor]]), batches: [], denyRetained: true }
  control.batch = async pids => {
    control.batches.push([...pids])
    if (control.batchOverride) return control.batchOverride(pids)
    if (control.denyRetained && pids.some(pid => !control.identities.has(pid))) throw Object.assign(new Error('synthetic denied PID inspection'), { code: 'EACCES' })
    return new Map(pids.map(pid => [pid, structuredClone(control.identities.get(pid) ?? null)]))
  }
  globalThis[key] = control
  const guard = await openHostOwnership({ directory }, { processId: 5, requestProcessId: 6,
    inspectAuthentication: async path => { await control.beforeAuthentication?.(); return inspectAbandonmentAuthentication(path) } })
  const authDirectory = join(directory, '.pshermes-auth')
  const auth = await createCentralAuth({ directory: authDirectory, bootId: async () => boot, provider: {
    login: async () => ({ clientId: 'fixture-client', issuer: 'https://auth.openai.com', subject: 'fixture-subject', email: '',
      tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', idToken: 'fixture-id', expiresAt: Date.now() + 3600000,
        scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }),
  } })
  const status = await auth.login({ expectedGeneration: (await auth.status()).generation })
  const consumer = identity(5, boot) // Retained/current PID overlap must still inspect PID5 in its current role.
  const owner = { nonce: 'fixture-owner', mode: 'startup', launcher: identity(1, boot), host: identity(2, boot),
    consumers: [{ ticket: 'fixture-consumer', process: consumer }], closing: false, drained: false,
    authentication: { generation: status.generation, registrationId: status.active },
    requests: [{ id: 'fixture-request', ticket: 'fixture-consumer', process: consumer, executor: identity(4, boot), phase: 'uncertain' }] }
  const file = join(directory, '.pshermes-ownership/state.json')
  const state = JSON.parse(await fs.readFile(file, 'utf8'))
  await fs.writeFile(file, JSON.stringify({ ...state, bootId: boot, commissioned: true, owner }))
  const authFile = join(authDirectory, 'state.json')
  return { directory, file, authFile, before: await fs.readFile(file, 'utf8'), authBefore: await fs.readFile(authFile, 'utf8'),
    guard, owner, operator, executor, control, options: { requestIds: ['fixture-request'], acknowledgeUnknownOutcome: true } }
}
const laterBoot = '639000000000000000'
async function ownerNullSecondBootFixture(t) {
  const f = await fixture(t)
  const original = JSON.parse(f.before)
  original.abandonments = [{ id: 'earlier-unknown', at: 1, bootId: oldBoot, operator: identity(7, oldBoot),
    outcome: 'unknown', acknowledgment: 'possible-remote-completion-and-billing', owner: structuredClone(f.owner) }]
  await fs.writeFile(f.file, JSON.stringify(original))
  await f.guard.abandonRequests(f.options)
  f.before = await fs.readFile(f.file, 'utf8')
  f.state = JSON.parse(f.before)
  f.registrationId = f.owner.authentication.registrationId
  f.intent = { operation: 'login', registrationId: f.registrationId, consent: true }
  for (const pid of [5, 6, process.pid]) f.control.identities.set(pid, identity(pid, laterBoot))
  f.guard = await openHostOwnership({ directory: f.directory }, { processId: 5, requestProcessId: 6 })
  f.login = (provider, extra = {}) => runAccountCommand({ directory: f.directory, ...f.intent }, {
    createAuth: options => createCentralAuth({ ...options, bootId: async () => laterBoot, provider }),
    openBrowser: async () => assert.fail('No browser is needed for the offline provider'), write: () => {}, ...extra,
  })
  return f
}
async function unchanged(f) {
  assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
  assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
}

test('owner-null second reboot reserves atomically before ordinary returning OAuth without changing auth, audits or histories', windows, async t => {
  const f = await ownerNullSecondBootFixture(t)
  const history = join(f.directory, 'native-history.jsonl')
  await fs.writeFile(history, 'unchanged dummy history\n')
  let calls = 0
  const result = await f.login({
    refresh: async () => assert.fail('Old refresh must not run'),
    login: async ({ registration }) => {
      calls++
      assert.equal(registration.id, f.registrationId)
      assert.equal(registration.bootId, oldBoot, 'auth boot can predate retirement boot')
      assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
      assert.equal(await fs.readFile(history, 'utf8'), 'unchanged dummy history\n')
      const reserved = JSON.parse(await fs.readFile(f.file, 'utf8'))
      assert.equal(reserved.bootId, laterBoot)
      assert.equal(reserved.owner.mode, 'repair')
      assert.equal(reserved.owner.launcher.pid, process.pid)
      assert.deepEqual(reserved.owner.requests, [])
      assert.deepEqual({ ...reserved, bootId: currentBoot, owner: null }, f.state)
      assert.equal(reserved.abandonments.length, 2)
      return { clientId: registration.clientId, issuer: registration.issuer, subject: registration.subject, email: '',
        tokens: { ...registration.tokens, accessToken: 'fresh-dummy-access' } }
    },
  })
  assert.equal(calls, 1)
  assert.equal(result.active, f.registrationId)
  const saved = JSON.parse(await fs.readFile(f.authFile, 'utf8'))
  assert.equal(saved.registrations[f.registrationId].bootId, laterBoot)
  assert.notEqual(saved.generation, f.owner.authentication.generation)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), { ...f.state, bootId: laterBoot })
})

test('owner-null second reboot refuses ineligible account intent and protected evidence before auth creation', windows, async t => {
  const f = await ownerNullSecondBootFixture(t)
  const rejected = async (intent, code) => {
    const ownership = await fs.readFile(f.file, 'utf8')
    const auth = await fs.readFile(f.authFile, 'utf8').catch(() => null)
    await assert.rejects(runAccountCommand({ directory: f.directory, ...intent }, {
      createAuth: async () => assert.fail('Refusal must precede auth/provider creation'),
      openBrowser: async () => assert.fail('Refusal must precede browser'), write: () => {},
    }), { code })
    assert.equal(await fs.readFile(f.file, 'utf8'), ownership)
    assert.equal(await fs.readFile(f.authFile, 'utf8').catch(() => null), auth)
  }
  for (const [intent, code] of [
    [{ ...f.intent, consent: false }, 'auth/consent-required'],
    [{ operation: 'login', consent: true }, 'auth/boot-changed'],
    [{ ...f.intent, registrationId: 'wrong-registration' }, 'auth/reauth-required'],
    [{ operation: 'status' }, 'auth/boot-changed'], [{ operation: 'logout' }, 'auth/boot-changed'],
  ]) await rejected(intent, code)
  for (const [change, code] of [
    [state => { delete state.abandonments }, 'auth/reauth-required'],
    [state => { state.abandonments = [state.abandonments[0]] }, 'auth/reauth-required'],
    [state => { state.commissioned = false; delete state.abandonments }, 'auth/cutover-required'],
    [state => { state.owner = { ...f.owner, mode: 'repair', launcher: identity(99, currentBoot), host: null,
      consumers: [], authentication: null, requests: [] } }, 'auth/owner-busy'],
  ]) {
    const state = JSON.parse(f.before); change(state)
    await fs.writeFile(f.file, JSON.stringify(state))
    await rejected(f.intent, code)
  }
  await fs.writeFile(f.file, f.before)
  for (const [change, code] of [
    [state => { state.generation = 'foreign-generation' }, 'auth/adoption-required'],
    [state => { state.active = null }, 'auth/adoption-required'],
    [state => { state.registrations[state.active].bootId = currentBoot }, 'auth/reauth-required'],
    [state => { state.registrations[state.active].bootId = 'opaque' }, 'auth/reauth-required'],
    [state => { state.registrations[state.active].tokens = null }, 'auth/reauth-required'],
    [state => { state.registrations[state.active].attempt = { kind: 'refresh', id: 'unresolved' } }, 'auth/reauth-required'],
    [state => { state.registrations[state.active].attempt = { kind: 'logout', id: 'unresolved' } }, 'auth/reauth-required'],
    [state => { const id = '00000000-0000-4000-8000-000000000001'; state.registrations[id] = {
      ...state.registrations[state.active], id, clientId: 'other-client', pending: true, subject: null, tokens: null } }, 'auth/reauth-required'],
    [state => { const id = '00000000-0000-4000-8000-000000000001'; state.registrations[id] = {
      ...state.registrations[state.active], id, clientId: 'other-client', attempt: { kind: 'logout', id: 'inactive-unresolved' } } }, 'auth/reauth-required'],
    [state => { state.registrations[state.active].clientId = 'dynamic_agent_client' }, 'auth/store-invalid'],
  ]) {
    const state = JSON.parse(f.authBefore); change(state)
    await fs.writeFile(f.authFile, JSON.stringify(state))
    await rejected(f.intent, code)
  }
  await fs.rename(f.authFile, f.authFile + '.saved')
  await rejected(f.intent, 'auth/store-invalid')
  await fs.rename(f.authFile + '.saved', f.authFile)
  await fs.rename(f.file, f.file + '.saved')
  await assert.rejects(f.login({ login: async () => assert.fail('Missing ownership cannot reach OAuth') }), { code: 'auth/store-invalid' })
  await assert.rejects(fs.stat(f.file), { code: 'ENOENT' })
  await fs.rename(f.file + '.saved', f.file)
  const unsafe = join(f.directory, 'unsafe-auth.json')
  await fs.writeFile(unsafe, f.authBefore)
  await fs.rename(f.authFile, f.authFile + '.saved')
  await fs.symlink(unsafe, f.authFile)
  await rejected(f.intent, 'auth/unsafe-path')
})

test('owner-null second reboot strictly fences Windows ordering and both fresh identities without inspecting audit PIDs', windows, async t => {
  const f = await ownerNullSecondBootFixture(t)
  for (const boot of ['opaque', '123', String(BigInt(laterBoot) + 1n)]) {
    await fs.writeFile(f.file, JSON.stringify({ ...f.state, bootId: boot }))
    const before = await fs.readFile(f.file, 'utf8')
    await assert.rejects(f.guard.reserve('repair', f.intent), { code: 'auth/boot-changed' })
    assert.equal(await fs.readFile(f.file, 'utf8'), before)
  }
  await fs.writeFile(f.file, f.before)
  for (const pid of [5, 6]) for (const failure of ['throw', 'absent', 'malformed', 'replaced']) {
    f.control.batchOverride = pids => {
      assert.deepEqual(pids, [5, 6])
      if (failure === 'throw') throw new Error('Inspection unavailable')
      const values = new Map(pids.map(id => [id, structuredClone(f.control.identities.get(id))]))
      values.set(pid, failure === 'absent' ? null : failure === 'malformed' ? { pid } : { ...values.get(pid), started: '639000000000000099' })
      return values
    }
    const code = failure === 'throw' ? 'auth/store-invalid' : failure === 'malformed' ? 'auth/owner-unknown' : 'auth/owner-lost'
    await assert.rejects(f.guard.reserve('repair', f.intent), { code })
    await unchanged(f)
  }
  f.control.batchOverride = undefined
  for (const pid of [5, 6]) for (const started of ['invalid', '123', String(BigInt(laterBoot) - 1n)]) {
    f.control.identities.set(pid, { ...identity(pid, laterBoot), started })
    const guard = await openHostOwnership({ directory: f.directory }, { processId: 5, requestProcessId: 6 })
    await assert.rejects(guard.reserve('repair', f.intent), { code: 'auth/boot-changed' })
    await unchanged(f)
    f.control.identities.set(pid, identity(pid, laterBoot))
  }
  for (const bootId of ['opaque-current', '123']) {
    for (const pid of [5, 6]) f.control.identities.set(pid, { pid, bootId, started: laterBoot })
    const guard = await openHostOwnership({ directory: f.directory }, { processId: 5, requestProcessId: 6 })
    await assert.rejects(guard.reserve('repair', f.intent), { code: 'auth/boot-changed' })
    await unchanged(f)
  }
  for (const pid of [5, 6]) f.control.identities.set(pid, identity(pid, laterBoot))
  f.control.descendant = async () => null
  await assert.rejects(f.guard.reserve('repair', f.intent), { code: 'auth/owner-lost' })
  await unchanged(f)
  f.control.descendant = undefined
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  f.control.batchOverride = pids => {
    const values = new Map(pids.map(pid => [pid, structuredClone(f.control.identities.get(pid))]))
    // Change platform only after Windows storage validation, to exercise the admission gate itself.
    Object.defineProperty(process, 'platform', { value: 'unsupported' })
    return values
  }
  try { await assert.rejects(f.guard.reserve('repair', f.intent), { code: 'auth/boot-changed' }) }
  finally { Object.defineProperty(process, 'platform', platform); f.control.batchOverride = undefined }
  await unchanged(f)
  assert(f.control.batches.slice(1).every(pids => JSON.stringify(pids) === '[5,6]'))
})

test('owner-null second reboot excludes simultaneous public logins, startup and stale native request authority', windows, async t => {
  const f = await ownerNullSecondBootFixture(t)
  let entered, release
  const ready = new Promise(resolve => { entered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const login = f.login({ login: async () => { entered(); await gate; throw new Error('Dummy OAuth failed') } })
  await ready
  try {
    await assert.rejects(f.login({ login: async () => assert.fail('Second OAuth must not enter') }), { code: 'auth/owner-busy' })
    for (const operation of ['status', 'logout']) await assert.rejects(runAccountCommand({ operation, directory: f.directory }, {
      createAuth: async () => assert.fail('Competing auth must not open'), write: () => {},
    }), { code: 'auth/owner-busy' })
    await assert.rejects(f.guard.reserve('startup'), { code: 'auth/owner-busy' })
    const stale = createRequestAuthority({ guard: f.guard, nonce: f.owner.nonce, ticket: 'fixture-consumer',
      binding: f.owner.authentication, auth: { resolve: async () => assert.fail('Stale native authority cannot refresh') } })
    await assert.rejects(stale.begin(), { code: 'auth/owner-lost' })
  } finally { release() }
  await assert.rejects(login, { code: 'auth/operation-failed' })
  assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), { ...f.state, bootId: laterBoot })
})

test('owner-null second reboot failed, cancelled and mismatched OAuth cleanly release but retain the same-registration hold across another reboot', windows, async t => {
  const f = await ownerNullSecondBootFixture(t)
  for (const failure of ['provider', 'cancelled', 'client', 'issuer', 'subject']) {
    const controller = new AbortController()
    await assert.rejects(f.login({
      refresh: async () => assert.fail('Old refresh must not run'),
      login: async ({ registration }) => {
        if (failure === 'provider') throw new Error('Dummy failure')
        if (failure === 'cancelled') controller.abort()
        return { clientId: failure === 'client' ? 'foreign-client' : registration.clientId,
          issuer: failure === 'issuer' ? 'https://foreign.test' : registration.issuer,
          subject: failure === 'subject' ? 'foreign-subject' : registration.subject, tokens: registration.tokens }
      },
    }, { signal: controller.signal }), { code: failure === 'provider' ? 'auth/operation-failed' : failure === 'cancelled' ? 'auth/cancelled' : 'auth/identity-mismatch' })
    assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), { ...f.state, bootId: laterBoot })
  }
  const status = await runAccountCommand({ operation: 'status', directory: f.directory }, {
    createAuth: options => createCentralAuth({ ...options, bootId: async () => laterBoot, provider: {} }), write: () => {},
  })
  assert.equal(status.state, 'reauth-required', 'clean failure preserves ordinary same-boot status')
  for (const selection of [{ operation: 'login', consent: true }, { ...f.intent, registrationId: 'wrong' }, { operation: 'logout' }]) {
    await assert.rejects(runAccountCommand({ directory: f.directory, ...selection }, {
      createAuth: async () => assert.fail('Hold must precede auth'), write: () => {},
    }), { code: 'auth/reauth-required' })
  }
  const nextBoot = '639100000000000000'
  for (const pid of [5, 6]) f.control.identities.set(pid, identity(pid, nextBoot))
  const next = await openHostOwnership({ directory: f.directory }, { processId: 5, requestProcessId: 6 })
  const nonce = await next.reserve('repair', f.intent)
  await next.release(nonce)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), { ...f.state, bootId: nextBoot })
  assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
})

test('owner-null second reboot auth locks and ownership commit failures never overwrite or remove foreign state', windows, async t => {
  const f = await ownerNullSecondBootFixture(t)
  for (const name of ['state.lock', 'login.lock']) {
    const lock = join(f.directory, '.pshermes-auth', name)
    await fs.mkdir(lock)
    await fs.writeFile(join(lock, 'foreign'), 'retained')
    try {
      await assert.rejects(f.guard.reserve('repair', f.intent), { code: 'auth/owner-busy' })
      await unchanged(f)
      assert.equal(await fs.readFile(join(lock, 'foreign'), 'utf8'), 'retained')
    } finally { await fs.rm(lock, { recursive: true }) }
  }
  const originalOpen = fs.open, originalRename = fs.rename
  const marker = join(f.directory, '.pshermes-ownership/state.lock/owner')
  for (const failure of ['foreign-state', 'lost-lock', 'write']) {
    let triggered = false
    fs.open = async (...args) => {
      const handle = await originalOpen(...args)
      if (String(args[0]).includes('.pshermes-ownership') && String(args[0]).endsWith('.tmp')) {
        triggered = true
        if (failure === 'foreign-state') await fs.writeFile(f.file, f.before + '\n')
        if (failure === 'lost-lock') await fs.writeFile(marker, 'foreign-lock')
      }
      return handle
    }
    fs.rename = async (...args) => {
      if (args[1] === f.file && failure === 'write') throw Object.assign(new Error('Dummy precommit write failure'), { code: 'EIO' })
      return originalRename(...args)
    }
    try {
      await assert.rejects(f.guard.reserve('repair', f.intent), { code: failure === 'foreign-state' ? 'auth/store-changed'
        : failure === 'lost-lock' ? 'auth/lock-lost' : 'auth/store-invalid' })
      assert.equal(triggered, true)
      assert.equal(await fs.readFile(f.file, 'utf8'), f.before + (failure === 'foreign-state' ? '\n' : ''))
      assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
      if (failure === 'lost-lock') assert.equal(await fs.readFile(marker, 'utf8'), 'foreign-lock')
    } finally {
      fs.open = originalOpen; fs.rename = originalRename
      // Test teardown only: these locks and foreign writes belong to this dummy fixture.
      await fs.rm(join(f.directory, '.pshermes-ownership/state.lock'), { recursive: true, force: true })
      await fs.writeFile(f.file, f.before)
    }
  }
})

test('owner-null second reboot lost reservation response or failed release strands repair ownership rather than readmitting', windows, async t => {
  for (const failure of ['lost-response', 'cleanup']) {
    const f = await ownerNullSecondBootFixture(t)
    const originalRename = fs.rename
    let entered = false
    fs.rename = async (...args) => {
      const result = await originalRename(...args)
      if (args[1] === f.file && failure === 'lost-response') throw new Error('Dummy lost reservation response after rename')
      return result
    }
    try {
      await assert.rejects(f.login({ login: async () => {
        entered = true
        f.control.identities.delete(process.pid)
        throw new Error('Dummy failed OAuth and lost cleanup identity')
      } }), { code: failure === 'lost-response' ? 'auth/store-invalid' : 'auth/operation-failed' })
    } finally { fs.rename = originalRename }
    assert.equal(entered, failure === 'cleanup')
    const state = JSON.parse(await fs.readFile(f.file, 'utf8'))
    assert.equal(state.owner.mode, 'repair')
    assert.equal(state.bootId, laterBoot)
    assert.deepEqual(state.abandonments, f.state.abandonments)
    assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
    // Missing retained-launcher inspection still refuses before the existing-owner check.
    await assert.rejects(f.guard.reserve('repair', f.intent), { code: failure === 'cleanup' ? 'auth/store-invalid' : 'auth/owner-busy' })
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), state)
  }
})

test('owner-null second reboot separate offline processes exclude a competing public login, account and startup', windows, async t => {
  const f = await ownerNullSecondBootFixture(t)
  const entry = join(f.directory, 'offline-account-child.mjs')
  await fs.writeFile(entry, `
    import { registerHooks } from 'node:module';
    import net from 'node:net';
    import tls from 'node:tls';
    const forbidden = () => { throw new Error('Dummy fixture forbids network sockets'); };
    net.Socket.prototype.connect = forbidden; tls.connect = forbidden; globalThis.fetch = forbidden;
    registerHooks({load(url,context,nextLoad){
      if(url!==${JSON.stringify(identityModule)})return nextLoad(url,context);
      return {format:'module',shortCircuit:true,source:\`
        const identity=pid=>({pid,bootId:'${laterBoot}',started:String(BigInt('${laterBoot}')+BigInt(pid))});
        export const inspectSystemProcess=async pid=>identity(pid);
        export const inspectSystemDescendant=async pid=>identity(pid);
        export const inspectSystemProcesses=async pids=>new Map(pids.map(pid=>[pid,identity(pid)]));
      \`};
    }});
    const {runAccountCommand}=await import(${JSON.stringify(new URL('../src/account-cli.js', import.meta.url).href)});
    const {createCentralAuth}=await import(${JSON.stringify(new URL('../src/central-auth.js', import.meta.url).href)});
    const {openHostOwnership}=await import(${JSON.stringify(new URL('../src/host-ownership.js', import.meta.url).href)});
    let release;
    const gate=new Promise(resolve=>{release=resolve});
    process.on('message',async ({id,operation})=>{
      if(operation==='release'){release();return;}
      try{
        if(operation==='startup'){
          const guard=await openHostOwnership({directory:process.argv[2]});
          await guard.reserve('startup');
          throw new Error('Unexpected startup admission');
        }
        await runAccountCommand({directory:process.argv[2],operation,
          ...(operation==='login'?{registrationId:process.argv[3],consent:true}:{})},{
          createAuth:options=>createCentralAuth({...options,bootId:async()=>'${laterBoot}',provider:{
            refresh:async()=>{throw new Error('Old dummy refresh forbidden')},
            login:async()=>{process.send({id,entered:true});await gate;throw new Error('Dummy OAuth failure')}
          }}),openBrowser:forbidden,write:()=>{}
        });
        process.send({id,unexpected:true});
      }catch(error){process.send({id,error:error.code??'fixture/failed'});}
    });
    process.send({ready:true});
  `)
  const actor = async () => {
    const child = fork(entry, [f.directory, f.registrationId], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
    const exit = once(child, 'exit')
    t.after(async () => { if (child.exitCode === null) child.kill(); await exit })
    const [ready] = await once(child, 'message', { signal: AbortSignal.timeout(30000) })
    assert.equal(ready.ready, true)
    return { child, call: async (id, operation) => {
      const response = once(child, 'message', { signal: AbortSignal.timeout(30000) })
      child.send({ id, operation })
      const [message] = await response
      assert.equal(message.id, id)
      return message
    } }
  }
  const first = await actor(), second = await actor()
  assert.equal((await first.call(1, 'login')).entered, true)
  for (const [id, operation] of [[2, 'login'], [3, 'status'], [4, 'logout'], [5, 'startup']]) {
    assert.deepEqual(await second.call(id, operation), { id, error: 'auth/owner-busy' })
  }
  const finished = once(first.child, 'message', { signal: AbortSignal.timeout(30000) })
  first.child.send({ id: 6, operation: 'release' })
  assert.deepEqual((await finished)[0], { id: 1, error: 'auth/operation-failed' })
  assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), { ...f.state, bootId: laterBoot })
})

test('idle-owner retirement refuses pending requests, account mismatches and invalid boot evidence without writes', windows, async t => {
  const f = await fixture(t)
  f.control.denyRetained = false
  const base = JSON.parse(f.before)
  base.owner.requests = []
  base.owner.consumers.push({ ticket: 'pending-launch', process: null })
  const options = { previousBootId: oldBoot, registrationId: f.owner.authentication.registrationId, acknowledgePriorBootRetirement: true }
  const refused = async (state, input, code) => {
    f.before = JSON.stringify(state)
    await fs.writeFile(f.file, f.before)
    await assert.rejects(f.guard.retireIdleOwner(input), { code })
    await unchanged(f)
  }
  for (const [input, code] of [
    [{ ...options, acknowledgePriorBootRetirement: false }, 'auth/arguments-invalid'],
    [{ ...options, force: true }, 'auth/arguments-invalid'],
    [{ ...options, previousBootId: currentBoot }, 'auth/boot-changed'],
    [{ ...options, registrationId: 'different-registration' }, 'auth/adoption-required'],
  ]) await refused(base, input, code)
  for (const phase of ['reserved', 'dispatched', 'uncertain']) {
    const state = structuredClone(base)
    state.owner.requests = [{ ...f.owner.requests[0], phase }]
    await refused(state, options, 'auth/recovery-mismatch')
  }
  for (const [change, code] of [
    [state => { state.owner.authentication = null }, 'auth/recovery-mismatch'],
    [state => { state.owner.authentication.generation = 'different-generation' }, 'auth/adoption-required'],
    [state => { state.owner.host.started = String(BigInt(currentBoot) + 1n) }, 'auth/boot-changed'],
    [state => { state.owner.host.started = 'invalid' }, 'auth/boot-changed'],
    [state => { state.owner.consumers[0].process.bootId = currentBoot }, 'auth/store-invalid'],
  ]) {
    const state = structuredClone(base); change(state)
    await refused(state, options, code)
  }
  const same = await fixture(t, { sameBoot: true })
  same.control.denyRetained = false
  const state = JSON.parse(same.before); state.owner.requests = []
  same.before = JSON.stringify(state); await fs.writeFile(same.file, same.before)
  await assert.rejects(same.guard.retireIdleOwner({ ...options, previousBootId: currentBoot,
    registrationId: same.owner.authentication.registrationId }), { code: 'auth/boot-changed' })
  await unchanged(same)
})

test('idle-owner retirement refuses unresolved or mismatched protected authentication', windows, async t => {
  const f = await fixture(t)
  const owner = JSON.parse(f.before); owner.owner.requests = []
  f.before = JSON.stringify(owner); await fs.writeFile(f.file, f.before)
  const originalAuth = JSON.parse(f.authBefore)
  const options = { previousBootId: oldBoot, registrationId: f.owner.authentication.registrationId, acknowledgePriorBootRetirement: true }
  for (const [change, code] of [
    [state => { state.generation = 'replacement' }, 'auth/adoption-required'],
    [state => { state.registrations[state.active].bootId = currentBoot }, 'auth/reauth-required'],
    [state => { state.registrations[state.active].attempt = { kind: 'refresh', id: 'unresolved' } }, 'auth/reauth-required'],
    [state => { state.registrations[state.active].attempt = { kind: 'logout', id: 'unresolved' } }, 'auth/reauth-required'],
    [state => { const id = '00000000-0000-4000-8000-000000000001'; state.registrations[id] = {
      ...state.registrations[state.active], id, clientId: 'pending-client', pending: true, subject: null, tokens: null } }, 'auth/reauth-required'],
    [state => { const id = '00000000-0000-4000-8000-000000000001'; state.registrations[id] = {
      ...state.registrations[state.active], id, clientId: 'inactive-client', attempt: { kind: 'logout', id: 'inactive-unresolved' } } }, 'auth/reauth-required'],
  ]) {
    const state = structuredClone(originalAuth); change(state)
    f.authBefore = JSON.stringify(state); await fs.writeFile(f.authFile, f.authBefore)
    await assert.rejects(f.guard.retireIdleOwner(options), { code })
    await unchanged(f)
  }
})

test('idle-owner retirement preserves its same-registration hold across another reboot', windows, async t => {
  const f = await fixture(t)
  const state = JSON.parse(f.before); state.owner.requests = []
  await fs.writeFile(f.file, JSON.stringify(state))
  const registrationId = f.owner.authentication.registrationId
  await f.guard.retireIdleOwner({ previousBootId: oldBoot, registrationId, acknowledgePriorBootRetirement: true })
  const retired = JSON.parse(await fs.readFile(f.file, 'utf8'))
  for (const pid of [5, 6, process.pid]) f.control.identities.set(pid, identity(pid, laterBoot))
  const result = await runAccountCommand({ operation: 'login', directory: f.directory, registrationId, consent: true }, {
    createAuth: options => createCentralAuth({ ...options, bootId: async () => laterBoot, provider: {
      refresh: async () => assert.fail('No old token refresh'),
      login: async ({ registration }) => {
        assert.equal(registration.id, registrationId)
        assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
        const reserved = JSON.parse(await fs.readFile(f.file, 'utf8'))
        assert.deepEqual(reserved.abandonments, retired.abandonments)
        assert.equal(reserved.bootId, laterBoot)
        return { clientId: registration.clientId, issuer: registration.issuer, subject: registration.subject, email: '',
          tokens: { ...registration.tokens, accessToken: 'new-dummy-access' } }
      },
    } }), openBrowser: async () => assert.fail('No browser for offline login'), write: () => {},
  })
  assert.equal(result.active, registrationId)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), { ...retired, bootId: laterBoot })
})

test('proven prior-boot retirement preserves unadopted reservations in the unknown audit without refreshing authentication', windows, async t => {
  const f = await fixture(t)
  const before = JSON.parse(f.before)
  before.owner.consumers.push({ ticket: 'unadopted-before-reboot', process: null })
  await fs.writeFile(f.file, JSON.stringify(before))
  const result = await f.guard.abandonRequests(f.options)
  const after = JSON.parse(await fs.readFile(f.file, 'utf8'))
  assert.equal(result.reauthorizationRequired, true)
  assert.equal(after.owner, null)
  assert.equal(after.bootId, currentBoot)
  assert.equal(after.abandonments.length, 1)
  assert.equal(after.abandonments[0].outcome, 'unknown')
  assert.deepEqual(after.abandonments[0].owner, before.owner)
  assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
  assert(f.control.batches.every(pids => pids.every(pid => pid === 5 || pid === 6)))
  await assert.rejects(f.guard.reserve('startup'), { code: 'auth/reauth-required' })
  await assert.rejects(f.guard.abandonRequests(f.options), { code: 'auth/recovery-mismatch' })
})

test('unadopted reservations still refuse same-boot retirement and cannot bypass invalid prior-boot evidence', windows, async t => {
  for (const sameBoot of [true, false]) {
    const f = await fixture(t, { sameBoot })
    f.control.denyRetained = false
    const state = JSON.parse(f.before)
    state.owner.consumers.push({ ticket: 'unadopted', process: null })
    if (!sameBoot) state.owner.requests[0].executor.started = String(BigInt(currentBoot) + 1n)
    f.before = JSON.stringify(state)
    await fs.writeFile(f.file, f.before)
    await assert.rejects(f.guard.abandonRequests(f.options), { code: sameBoot ? 'auth/owner-unknown' : 'auth/boot-changed' })
    await unchanged(f)
  }
})

test('native Windows prior-boot batching inspects only current identities and audits once despite denied retained PIDs', windows, async t => {
  const f = await fixture(t)
  const outcomes = await Promise.allSettled([f.guard.abandonRequests(f.options), f.guard.abandonRequests(f.options)])
  assert.deepEqual(f.control.batches, [[5, 6], [5, 6]])
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'auth/recovery-mismatch')
  const state = JSON.parse(await fs.readFile(f.file, 'utf8'))
  assert.equal(state.owner, null)
  assert.equal(state.bootId, currentBoot)
  assert.equal(state.abandonments.length, 1)
  assert.deepEqual(state.abandonments[0].owner, f.owner)
  assert.equal(state.abandonments[0].outcome, 'unknown')
  assert.equal(await fs.readFile(f.authFile, 'utf8'), f.authBefore)
  await assert.rejects(f.guard.reserve('startup'), { code: 'auth/reauth-required' })
  await assert.rejects(f.guard.abandonRequests(f.options), { code: 'auth/recovery-mismatch' })
  assert.equal(await fs.readFile(f.file, 'utf8'), JSON.stringify(state))
})

test('native Windows same-boot batching still refuses denied or live retained identities', windows, async t => {
  const f = await fixture(t, { sameBoot: true })
  await assert.rejects(f.guard.abandonRequests(f.options), { code: 'auth/store-invalid' })
  assert.deepEqual(f.control.batches, [[5, 6, 2, 1, 4]])
  await unchanged(f)
  f.control.denyRetained = false
  for (const process of [f.owner.launcher, f.owner.host]) f.control.identities.set(process.pid, process)
  await assert.rejects(f.guard.abandonRequests(f.options), { code: 'auth/owner-busy' })
  await unchanged(f)
})

test('native Windows batching never reduces inspection for invalid executor or operator ticks', windows, async t => {
  for (const badOperator of [false, true]) {
    const f = await fixture(t, badOperator ? { operatorStarted: 'invalid-ticks' } : {})
    if (!badOperator) {
      const state = JSON.parse(f.before)
      state.owner.requests[0].executor.started = currentBoot
      await fs.writeFile(f.file, JSON.stringify(state))
      f.before = await fs.readFile(f.file, 'utf8')
    }
    await assert.rejects(f.guard.abandonRequests(f.options), { code: 'auth/store-invalid' })
    assert.deepEqual(f.control.batches, [[5, 6, 2, 1, 4]])
    await unchanged(f)
  }
})

test('native Windows reduced batches still freshly fence operator and executor; ordinary operations reject old boots', windows, async t => {
  const f = await fixture(t)
  for (const pid of [5, 6]) for (const failure of ['throw', 'absent', 'malformed', 'replaced']) {
    f.control.batchOverride = pids => {
      if (failure === 'throw') throw Object.assign(new Error('synthetic current inspection failure'), { code: 'EACCES' })
      const values = new Map(pids.map(id => [id, structuredClone(f.control.identities.get(id))]))
      values.set(pid, failure === 'absent' ? null : failure === 'malformed' ? { pid } : { ...values.get(pid), started: String(BigInt(values.get(pid).started) + 1n) })
      return values
    }
    const code = failure === 'throw' ? 'auth/store-invalid' : failure === 'malformed' ? 'auth/owner-unknown' : 'auth/owner-lost'
    await assert.rejects(f.guard.abandonRequests(f.options), { code })
    assert.deepEqual(f.control.batches.at(-1), [5, 6])
    await unchanged(f)
  }
  f.control.batchOverride = undefined
  f.control.batches.length = 0
  for (const operation of [() => f.guard.reserve('startup'), () => f.guard.sealHost(f.owner.nonce),
    () => f.guard.release(f.owner.nonce), () => f.guard.assertAccountOperation(f.owner.nonce, { operation: 'status' })]) {
    await assert.rejects(operation(), { code: 'auth/boot-changed' })
    await unchanged(f)
  }
  assert.deepEqual(f.control.batches, [])
})

test('native Windows prior-boot reduction preserves acknowledgment, auth and lock-nonce refusals', windows, async t => {
  const f = await fixture(t)
  for (const options of [{ requestIds: ['fixture-request'] }, { ...f.options, requestIds: ['different'] },
    { ...f.options, requestIds: ['fixture-request', 'fixture-request'] }]) {
    await assert.rejects(f.guard.abandonRequests(options), error => /^auth\/(arguments-invalid|recovery-mismatch)$/.test(error.code))
    await unchanged(f)
  }
  for (const name of ['state.lock', 'login.lock']) {
    const lock = join(f.directory, '.pshermes-auth', name)
    await fs.mkdir(lock)
    try { await assert.rejects(f.guard.abandonRequests(f.options), { code: 'auth/owner-busy' }); await unchanged(f) }
    finally { await fs.rmdir(lock) }
  }
  for (const change of ['refresh', 'logout', 'generation', 'registration', 'boot']) {
    const auth = JSON.parse(f.authBefore)
    const record = auth.registrations[auth.active]
    if (change === 'refresh' || change === 'logout') record.attempt = { kind: change, id: 'fixture-attempt' }
    if (change === 'generation') auth.generation = 'different-generation'
    if (change === 'registration') {
      record.id = '00000000-0000-4000-8000-000000000001'
      delete auth.registrations[auth.active]
      auth.active = record.id; auth.registrations[record.id] = record
    }
    if (change === 'boot') record.bootId = currentBoot
    await fs.writeFile(f.authFile, JSON.stringify(auth))
    const before = await fs.readFile(f.authFile, 'utf8')
    const code = change === 'generation' || change === 'registration' ? 'auth/adoption-required' : 'auth/reauth-required'
    try {
      await assert.rejects(f.guard.abandonRequests(f.options), { code })
      assert.equal(await fs.readFile(f.file, 'utf8'), f.before)
      assert.equal(await fs.readFile(f.authFile, 'utf8'), before)
    } finally { await fs.writeFile(f.authFile, f.authBefore) }
  }
  const marker = join(f.directory, '.pshermes-ownership/state.lock/owner')
  f.control.beforeAuthentication = () => fs.writeFile(marker, 'foreign-lock-owner')
  await assert.rejects(f.guard.abandonRequests(f.options), { code: 'auth/lock-lost' })
  await unchanged(f)
  assert.equal(await fs.readFile(marker, 'utf8'), 'foreign-lock-owner')
  assert(f.control.batches.every(pids => JSON.stringify(pids) === '[5,6]'))
})
