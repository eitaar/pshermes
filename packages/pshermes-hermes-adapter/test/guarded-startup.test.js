import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { withStoppedOwnership } from '../src/host-lifecycle.js'
import { runStartup } from '../src/startup.js'
import { openHostOwnership } from '../src/host-ownership.js'
import { apply } from '../src/index.js'
import { createCentralAuth } from '../src/central-auth.js'
import { openAuthStore } from '../src/central-auth-store.js'

async function fixture(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-startup-guard-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const env = { SystemRoot: process.env.SystemRoot, TEMP: tmpdir(), TMP: tmpdir(), HERMES_DISABLE_LAZY_INSTALLS: '1',
    DSH_HOME: join(directory, 'dsh'), HERMES_HOME: join(directory, 'hermes') }
  const plan = { directory, conflicts: [], environments: { dsh: {} }, registry: { providers: {}, runtimes: {
    dsh: { configFile: join(env.DSH_HOME, 'profiles', 'fixture', 'cordis.patch.yml') }, hermes: { directory: env.HERMES_HOME },
  } } }
  const calls = []
  const deps = { env, prepare: async () => { calls.push('prepare'); return plan }, validate: async () => {},
    discover: async () => undefined, publish: async () => { calls.push('publish') },
    launch: async request => { calls.push('launch'); return { exitCode: 0, request } } }
  const options = { directory, profile: 'fixture', dshEntry: join(directory, 'entry.mjs'), stopped: true, args: [] }
  return { directory, env, plan, calls, deps, options }
}

test('generated central configuration mounts the real plugin and all three native harnesses', { skip: !process.env.PSHERMES_DSH_ENTRY || !process.env.PSHERMES_PI_CLI || !process.env.PSHERMES_HERMES_SOURCE || !process.env.PSHERMES_HERMES_PYTHON, timeout: 480000 }, async t => {
  const f = await fixture(t)
  const { prepareComposition } = await import('../fixtures/managed-composition.mjs')
  const { prepareModelConfiguration, publishModelConfiguration } = await import('../src/model-configuration.js')
  const { validateNativeConfiguration } = await import('../src/native-model-validation.js')
  await prepareComposition(f.directory)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const auth = await createCentralAuth({ directory: join(f.directory, '.pshermes-auth'), now: () => 1700000000000,
    provider: { login: async () => ({
      clientId: 'fixture-issued-client', issuer: 'https://auth.openai.com', subject: 'fixture-subject', email: '',
      tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', idToken: 'fixture-id',
        expiresAt: 1700000600000, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null },
    }) } })
  await auth.login({ expectedGeneration: (await auth.status()).generation, background: false })
  const wire = fileURLToPath(new URL('../fixtures/managed-pi-wire.mjs', import.meta.url))
  const fixtureModule = new URL('../fixtures/managed-composition.mjs', import.meta.url).href
  Object.assign(f.env, { NODE_OPTIONS: '--import ' + pathToFileURL(wire).href, PSHERMES_TEST_ROOT: f.directory,
    PSHERMES_TEST_SCENARIO: 'completed', PSHERMES_TEST_HARNESS: 'dsh', PSHERMES_TEST_COMPOSITION: '1',
    PSHERMES_TEST_GATEWAY_HOME: join(f.directory, 'generated', 'hermes-chatgpt'),
    HOME: f.directory, USERPROFILE: f.directory, APPDATA: f.directory, LOCALAPPDATA: f.directory, TEMP: f.directory, TMP: f.directory })
  await fs.writeFile(f.options.dshEntry, `import {runComposition} from ${JSON.stringify(fixtureModule)};\nawait runComposition(${[
    f.directory, process.env.PSHERMES_DSH_ENTRY, process.env.PSHERMES_HERMES_PYTHON, process.env.PSHERMES_HERMES_SOURCE,
    process.env.PSHERMES_PI_CLI, process.env.PI_MANAGED_INSTALL_ROOT,
  ].map(value => JSON.stringify(value)).join(',')});\n`)
  const result = await runStartup(f.options, { ...f.deps, prepare: prepareModelConfiguration, publish: publishModelConfiguration,
    validate: plan => validateNativeConfiguration(plan, process.env.PSHERMES_DSH_ENTRY), launch: undefined })
  assert.equal(result.exitCode, 0, await fs.readFile(join(f.directory, 'generated', 'hermes-chatgpt', 'fixture-startup-error.txt'), 'utf8').catch(() => 'Host failed'))
  assert.deepEqual(JSON.parse(await fs.readFile(join(f.directory, 'composition-result.json'), 'utf8')),
    { plugin: true, hermes: true, pi: true, concurrentDsh: true, refused: true })
  const records = (await fs.readFile(join(f.directory, 'wire.ndjson'), 'utf8')).trim().split('\n').map(JSON.parse)
  assert.deepEqual(records.filter(record => record.kind === 'refresh'), [{ kind: 'refresh', valid: true }])
  assert(records.filter(record => record.kind === 'isolation').every(record => record.networkAttempts === 0))
  const requests = records.filter(record => record.kind === 'inference')
  assert.equal(requests.length, 3)
  assert(requests.every(request => request.bearerMatches && request.body.model === 'gpt-6.1-sol'
    && request.body.reasoning.effort === 'high' && request.body.store === false && request.body.stream === true))
  const hermes = JSON.parse(await fs.readFile(join(f.directory, 'generated', 'hermes-chatgpt', 'gateway-stats.json'), 'utf8'))
  assert.equal(hermes.forbidden, 0)
  assert.equal(hermes.requests.length, 1)
  assert(hermes.requests.every(request => request.bearerMatches && request.model === 'gpt-6.1-sol' && request.reasoning === 'high'))
  const repair = await guard.reserve('repair')
  await guard.release(repair)
})

test('warm central Pi admission exposes shared uncertainty before any native or display mutation', { timeout: 120000 }, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const auth = await createCentralAuth({ directory: join(f.directory, '.pshermes-auth'), provider: {
    login: async () => ({ clientId: 'fixture-issued-client', issuer: 'https://auth.openai.com', subject: 'fixture-subject', email: '',
      tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', idToken: 'fixture-id',
        expiresAt: Date.now() + 3600000, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }),
  } })
  await auth.login({ expectedGeneration: (await auth.status()).generation })
  await fs.writeFile(f.options.dshEntry, `
    import assert from 'node:assert/strict';
    import {initializeHostAuthentication} from ${JSON.stringify(new URL('../src/native-auth.js', import.meta.url).href)};
    import {createPiRuntime} from ${JSON.stringify(new URL('../src/pi-runtime.js', import.meta.url).href)};
    globalThis.fetch=()=>{throw new Error('No network allowed in warm admission fixture')};
    const authority=await initializeHostAuthentication(${JSON.stringify(f.directory)});
    let saved;
    let starts=0;
    const events=[];
    const native=[];
    const calls=[];
    const session={header:{cwd:${JSON.stringify(f.directory)}},append:(...args)=>events.push(args)};
    const runtime=createPiRuntime({sessions:{get:()=>session,flush:async()=>{}},
      sessionQuery:{readSession:async()=>({events:structuredClone(events)})}},
      {sessionId:'warm-central-view',modelRegistryDir:${JSON.stringify(f.directory)},
        modelRoute:{provider:'openai',model:'gpt-6.1-sol',reasoningEffort:'high'},
        modelRoutes:{'gpt-6.1-sol':{harness:'pi',provider:'openai',reasoningEfforts:['high']}},
        pi:{centralAuthentication:true}},
      {mappings:{get:()=>saved,put:async(_id,value)=>{saved=structuredClone(value)}},startPi:async()=>{
        starts++;
        return {close(){},request:async(type)=>{
          calls.push(type);
          if(type==='get_state')return {sessionId:saved.storedId,model:{provider:'openai',id:'gpt-6.1-sol'},
            thinkingLevel:'high',isStreaming:false,isCompacting:false,pendingMessageCount:0};
          if(type==='get_entries')return {entries:structuredClone(native),leafId:null};
          assert.equal(type,'set_thinking_level','no prompt may reach native RPC');
        }};
      }},()=>assert.fail('No display stream may be emitted'));
    try {
      await runtime.start();
      assert.equal((await runtime.readSettings()).status,'ready');
      const before=structuredClone({saved,events,native,calls});
      const receipt=await authority.begin();
      await authority.uncertain(receipt.requestId);
      await assert.rejects(runtime.submit({requestId:'blocked-warm-input',content:[{type:'text',text:'Never dispatch this fixture input'}]}),
        {code:'auth/request-uncertain'});
      assert.deepEqual({saved,events,native,calls},before);
      assert.equal(starts,1,'reuse the warm startup promise, do not reopen the child');
      const settings=await runtime.readSettings();
      assert.equal(settings.status,'ready','RPC availability is distinct from central admission');
      assert.equal(settings.authenticationError,'auth/request-uncertain');
      assert.equal(settings.recoveryRequired,undefined,'a central hold is not a native discardable turn');
      await assert.rejects(runtime.discard(),/No unknown-outcome Pi turn to discard/);
      assert.deepEqual({saved,events,native,calls},before);
      await assert.rejects(authority.preflight(),{code:'auth/request-uncertain'});
    } finally {runtime.dispose()}
  `)
  const result = await runStartup(f.options, { ...f.deps, launch: undefined })
  assert.equal(result.exitCode, 0, 'guarded child must complete all warm-admission assertions')
  assert.equal(result.ownershipRetained, true, 'synthetic uncertainty must remain fenced')
  const state = JSON.parse(await fs.readFile(join(f.directory, '.pshermes-ownership/state.json'), 'utf8'))
  assert.deepEqual(state.owner.requests.map(request => request.phase), ['uncertain'])
})

test('guarded startup reserves before preparation and retains ownership after an unqualified launch', async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const result = await runStartup(f.options, { ...f.deps, prepare: async () => {
    await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
    return f.deps.prepare()
  } })
  assert.deepEqual(f.calls, ['prepare', 'publish', 'launch'])
  assert.equal(result.request.ownership.directory, f.directory)
  assert.equal(typeof result.request.ownership.nonce, 'string')
  await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
})

test('check-only creates no ownership; uncommissioned activation refuses before preparation', async t => {
  const f = await fixture(t)
  assert.equal((await runStartup({ ...f.options, check: true, guarded: true }, f.deps)).checked, true)
  await assert.rejects(fs.stat(join(f.directory, '.pshermes-ownership')), { code: 'ENOENT' })
  f.calls.length = 0
  await assert.rejects(runStartup({ ...f.options, guarded: true }, f.deps), { code: 'auth/cutover-required' })
  assert.deepEqual(f.calls, [])
})

test('stopped operations exclude startup through completion and release on callback failure', async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const failure = new Error('synthetic operation refusal')
  await assert.rejects(withStoppedOwnership(f.directory, async () => {
    await assert.rejects(runStartup(f.options, f.deps), { code: 'auth/owner-busy' })
    assert.deepEqual(f.calls, [])
    throw failure
  }), error => error === failure)
  const nonce = await guard.reserve('startup')
  let ran = false
  await assert.rejects(withStoppedOwnership(f.directory, () => { ran = true }), { code: 'auth/owner-busy' })
  assert.equal(ran, false)
  await guard.release(nonce)
})

test('pre-launch validation failure releases its own reservation without publishing', async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const failure = new Error('synthetic validation failure')
  await assert.rejects(runStartup(f.options, { ...f.deps, validate: async () => { throw failure } }), error => error === failure)
  assert.deepEqual(f.calls, ['prepare'])
  const nonce = await guard.reserve('repair')
  await guard.release(nonce)
  await assert.rejects(runStartup(f.options, { ...f.deps, launch: async () => { throw failure } }), error => error === failure)
  await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
})

test('failed preparation and lost ownership preserve both failures without deleting replacement ownership', async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const primary = new Error('synthetic preparation failure')
  const file = join(f.directory, '.pshermes-ownership', 'state.json')
  const idle = await fs.readFile(file, 'utf8')
  const fail = async () => {
    const state = JSON.parse(await fs.readFile(file, 'utf8'))
    await fs.writeFile(file, JSON.stringify({ ...state, owner: { ...state.owner, nonce: 'replacement-owner' } }))
    throw primary
  }
  for (const run of [() => runStartup(f.options, { ...f.deps, prepare: fail }), () => withStoppedOwnership(f.directory, fail)]) {
    await assert.rejects(run(), error => error instanceof AggregateError && error.errors[0] === primary && error.errors[1].code === 'auth/owner-lost')
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).owner.nonce, 'replacement-owner')
    await fs.writeFile(file, idle)
  }
  await assert.rejects(runStartup(f.options, { ...f.deps, validate: async () => {
    const state = JSON.parse(await fs.readFile(file, 'utf8'))
    await fs.writeFile(file, JSON.stringify({ ...state, owner: { ...state.owner, nonce: 'replacement-before-publish' } }))
  } }), error => error instanceof AggregateError && error.errors.every(item => item.code === 'auth/owner-lost'))
  assert.deepEqual(f.calls, ['prepare'], 'ownership loss must refuse before publication and launch')
})

test('a stale bootstrap nonce cannot execute a native entry even with an IPC channel', { timeout: 45000 }, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const entered = join(f.directory, 'should-not-exist')
  await fs.writeFile(f.options.dshEntry, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(entered)}, 'entered')`)
  const child = fork(f.options.dshEntry, [], {
    execArgv: ['--import', new URL('../src/host-bootstrap.js', import.meta.url).href],
    env: { ...f.env, PSHERMES_MODEL_CONFIG_DIR: f.directory, PSHERMES_HOST_OWNERSHIP_NONCE: 'stale-bootstrap' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const exited = once(child, 'exit')
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited })
  const [code] = await exited
  assert.notEqual(code, 0)
  assert.doesNotMatch(stderr, /stale-bootstrap/)
  await assert.rejects(fs.stat(entered), { code: 'ENOENT' })
})

test('missing or malformed parent approval refuses entry after a valid child claim', { timeout: 120000 }, async t => {
  for (const response of ['disconnect', 'malformed']) {
    const f = await fixture(t)
    const guard = await openHostOwnership({ directory: f.directory })
    await guard.commission(async () => true)
    const nonce = await guard.reserve('startup')
    const entered = join(f.directory, 'should-not-exist')
    await fs.writeFile(f.options.dshEntry, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(entered)}, 'entered')`)
    const child = fork(f.options.dshEntry, [], {
      execArgv: ['--import', new URL('../src/host-bootstrap.js', import.meta.url).href],
      env: { ...f.env, PSHERMES_MODEL_CONFIG_DIR: f.directory, PSHERMES_HOST_OWNERSHIP_NONCE: nonce },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    const exited = once(child, 'exit')
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited })
    const [message] = await once(child, 'message', { signal: AbortSignal.timeout(30000) })
    assert.deepEqual(message, { type: 'pshermes/host-claimed', pid: child.pid })
    await assert.rejects(guard.assertClaimed(nonce, process.pid), { code: 'auth/owner-lost' })
    await assert.rejects(guard.assertLauncher(nonce), { code: 'auth/owner-lost' })
    await assert.rejects(fs.stat(entered), { code: 'ENOENT' })
    if (response === 'disconnect') child.disconnect()
    else child.send({ type: 'pshermes/host-approved', extra: true })
    const [code] = await exited
    assert.notEqual(code, 0)
    await assert.rejects(fs.stat(entered), { code: 'ENOENT' })
    await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
  }
})

test('direct adapter initialization refuses a guarded installation before native preparation or storage', async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  let touched = false
  await assert.rejects(apply({ get storageDomain() { touched = true; throw new Error('storage accessed') } }, {
    sessionId: 'fixture', modelRegistryDir: f.directory,
  }), { code: 'auth/owner-lost' })
  assert.equal(touched, false)
})

for (const mode of ['direct', 'helper', 'settlement-failure']) test(`an adopted native child obtains access-only central credentials under real Host ownership (${mode})`, { timeout: 300000 }, async t => {
  const delegated = mode !== 'direct'
  const failing = mode === 'settlement-failure'
  const f = await fixture(t)
  const fault = join(f.directory, 'settlement-fault.mjs')
  await fs.writeFile(fault, `
    import fs from 'node:fs'; import {resolve} from 'node:path';
    const rename=fs.promises.rename;
    fs.promises.rename=async(from,to)=>{
      if(resolve(to)===${JSON.stringify(join(f.directory, '.pshermes-ownership', 'state.json'))}) {
        const next=JSON.parse(await fs.promises.readFile(from,'utf8'));
        if(next.owner?.requests.some(request=>request.phase==='uncertain')) throw new Error('fixture settlement write refused');
      }
      return rename(from,to);
    };
  `)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const auth = await createCentralAuth({ directory: join(f.directory, '.pshermes-auth'), provider: {
    login: async () => ({ clientId: 'fixture-issued-client', issuer: 'https://auth.openai.com', subject: 'fixture-subject', email: '',
      tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', idToken: 'fixture-id',
        expiresAt: Date.now() + 3600000, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }),
  } })
  await auth.login({ expectedGeneration: (await auth.status()).generation })
  const lifecycle = new URL('../src/host-lifecycle.js', import.meta.url).href
  const nativeAuth = new URL('../src/native-auth.js', import.meta.url).href
  const childFile = join(f.directory, 'native.mjs')
  await fs.writeFile(childFile, `
    import assert from 'node:assert/strict';
    import { spawn } from 'node:child_process';
    import { once } from 'node:events';
    import { createInterface } from 'node:readline';
    import { openNativeAuthentication } from ${JSON.stringify(nativeAuth)};
    ${delegated ? `
    const helper = spawn(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(`import {spawn} from 'node:child_process'; import {once} from 'node:events'; const child=spawn(process.execPath, [${JSON.stringify(fileURLToPath(new URL('../src/hermes-auth-helper.mjs', import.meta.url)))},${JSON.stringify(f.directory)}], {stdio:'inherit'}); process.exitCode=(await once(child,'exit'))[0]??1;`)}], {stdio:['pipe','pipe','inherit'], env:{...process.env,${failing ? `NODE_OPTIONS:${JSON.stringify('--import=' + new URL('file:///' + fault.replaceAll('\\', '/')).href)}` : ''}}});
    const exited = once(helper,'exit');
    const lines = createInterface({input:helper.stdout})[Symbol.asyncIterator]();
    const authority = {
      isConfigured: async()=>true,
      begin: async()=>JSON.parse((await lines.next()).value),
      finish: async requestId=>{
        helper.stdin.end(JSON.stringify({operation:${JSON.stringify(failing ? 'uncertain' : 'finish')},requestId})+'\\n');
        ${failing ? `assert.equal((await lines.next()).done,true);
        assert.equal((await exited)[0],1);
        const peer=await openNativeAuthentication(${JSON.stringify(f.directory)});
        await assert.rejects(()=>peer.preflight(),{code:'auth/request-uncertain'});`
          : `assert.deepEqual(JSON.parse((await lines.next()).value),{ok:true}); assert.equal((await exited)[0],0);`}
      },
    };` : `const authority = await openNativeAuthentication(${JSON.stringify(f.directory)});`}
    assert.equal(await authority.isConfigured(), true);
    const receipt = await authority.begin();
    assert.deepEqual(Object.keys(receipt).sort(), ['accessToken','epoch','expiresAt','generation','registrationId','requestId']);
    assert.equal(receipt.accessToken === 'fixture-access', true);
    await authority.finish(receipt.requestId);
  `)
  await fs.writeFile(f.options.dshEntry, `
    import assert from 'node:assert/strict';
    import { spawn } from 'node:child_process';
    import { once } from 'node:events';
    import { initializeHostAuthentication } from ${JSON.stringify(nativeAuth)};
    import { prepareManagedConsumer, shutdownManagedHost } from ${JSON.stringify(lifecycle)};
    const authority = await initializeHostAuthentication(${JSON.stringify(f.directory)});
    assert.equal(await authority.isConfigured(), true);
    const reservation = await prepareManagedConsumer();
    const child = spawn(process.execPath, ['--import', ${JSON.stringify(new URL('../src/consumer-bootstrap.js', import.meta.url).href)}, ${JSON.stringify(childFile)}],
      {env:{...process.env,...reservation.environment},stdio:['ignore','ignore','inherit','ipc']});
    const exited = once(child, 'exit');
    const stop = async () => { if(child.exitCode === null && child.signalCode === null) child.kill(); await exited };
    try {
      await reservation.adoptNode(child, stop);
      const [code] = await exited;
      assert.equal(code, 0);
      ${failing ? 'await assert.rejects(()=>shutdownManagedHost());' : 'await shutdownManagedHost();'}
    } finally { await stop() }
  `)
  const result = await runStartup(f.options, { ...f.deps, launch: undefined })
  assert.equal(result.exitCode, 0)
  if (failing) await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
  else { const repair = await guard.reserve('repair'); await guard.release(repair) }
})

test('offline Pi preload survives dispatcher replacement and refuses socket access', { timeout: 30000 }, async t => {
  const f = await fixture(t)
  const script = join(f.directory, 'isolation.mjs')
  const dispatcher = process.env.PSHERMES_PI_CLI && new URL('core/http-dispatcher.js',
    new URL('../', new URL('file:///' + process.env.PSHERMES_PI_CLI.replaceAll('\\', '/')))).href
  await fs.writeFile(script, `
    import assert from 'node:assert/strict';
    import net from 'node:net';
    import tls from 'node:tls';
    const before=globalThis.fetch;
    ${dispatcher ? `const {configureHttpDispatcher}=await import(${JSON.stringify(dispatcher)}); configureHttpDispatcher();` : 'globalThis.fetch=()=>{throw new Error("mock was replaced")};'}
    assert.equal(globalThis.fetch,before);
    assert.equal((await fetch('https://auth.openai.com/.well-known/openid-configuration')).status,200);
    assert.throws(()=>net.connect({host:'127.0.0.1',port:9}),/fixture native network forbidden/);
    assert.throws(()=>tls.connect({host:'127.0.0.1',port:9}),/fixture native network forbidden/);
  `)
  const child = fork(script, [], { execArgv: ['--import', new URL('../fixtures/managed-pi-wire.mjs', import.meta.url).href],
    env: { ...f.env, PSHERMES_TEST_ROOT: f.directory }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exited = once(child, 'exit')
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited })
  const [code] = await exited
  assert.equal(code, 0)
  const result = JSON.parse((await fs.readFile(join(f.directory, 'wire.ndjson'), 'utf8')).trim())
  assert.equal(result.networkAttempts, 2)
  assert(result.fetchReplacements >= 1)
})

test('actual managed dsh renews central credentials during native tool continuation', {
  skip: !process.env.PSHERMES_DSH_ENTRY, timeout: 180000,
}, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const authDirectory = join(f.directory, '.pshermes-auth')
  const auth = await createCentralAuth({ directory: authDirectory, now: () => 1700000000000, provider: {
    login: async () => ({ clientId: 'fixture-issued-client', issuer: 'https://auth.openai.com', subject: 'fixture-subject', email: '',
      tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', idToken: 'fixture-id',
        expiresAt: 1700000600000, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }),
  } })
  await auth.login({ expectedGeneration: (await auth.status()).generation })
  Object.assign(f.env, { PSHERMES_TEST_ROOT: f.directory, PSHERMES_TEST_HARNESS: 'dsh',
    NODE_OPTIONS: '--import=' + new URL('../fixtures/managed-pi-wire.mjs', import.meta.url).href,
    OPENAI_API_KEY: 'sk-fixture-ambient' })
  await fs.writeFile(f.options.dshEntry, `
    import { initializeHostAuthentication } from ${JSON.stringify(new URL('../src/native-auth.js', import.meta.url).href)};
    import { shutdownManagedHost } from ${JSON.stringify(new URL('../src/host-lifecycle.js', import.meta.url).href)};
    import { runManagedDsh } from ${JSON.stringify(new URL('../fixtures/managed-dsh.mjs', import.meta.url).href)};
    const authority = await initializeHostAuthentication(${JSON.stringify(f.directory)});
    try { await runManagedDsh(authority, ${JSON.stringify(f.directory)}, ${JSON.stringify(process.env.PSHERMES_DSH_ENTRY)}); }
    finally { await shutdownManagedHost(); }
  `)
  const result = await runStartup(f.options, { ...f.deps, launch: undefined })
  assert.equal(result.exitCode, 0)
  const records = (await fs.readFile(join(f.directory, 'wire.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const isolation = records.filter(record => record.kind === 'isolation')
  assert(isolation.length > 0)
  assert(isolation.every(record => record.networkAttempts === 0))
  assert.deepEqual(records.filter(record => record.kind === 'refresh'), [{ kind: 'refresh', valid: true }])
  const requests = records.filter(record => record.kind === 'inference')
  assert.equal(requests.length, 2)
  for (const { body, bearerMatches, url } of requests) {
    assert.equal(bearerMatches, true)
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.equal(body.model, 'gpt-6.1-sol')
    assert.equal(body.reasoning.effort, 'high')
    assert.equal(body.store, false)
    assert.equal(body.stream, true)
    for (const field of ['previous_response_id', 'max_output_tokens', 'temperature', 'metadata', 'prompt_cache_retention']) assert(!Object.hasOwn(body, field))
    assert.deepEqual(body.input.filter(item => item.role === 'user').map(item => item.content.map(part => part.text).join('')), ['Run the local fixture tool.'])
  }
  assert.deepEqual(requests[1].body.input.slice(0, requests[0].body.input.length), requests[0].body.input)
  const continuation = requests[1].body.input.slice(requests[0].body.input.length)
  assert.deepEqual(continuation.map(item => item.type), ['function_call', 'function_call_output'])
  assert.equal(continuation[0].name, 'write')
  assert.equal(continuation[0].call_id, continuation[1].call_id)
  assert.equal(await fs.readFile(join(f.directory, 'clock-step'), 'utf8'), 'fixture tool ran')
  const state = await (await openAuthStore(authDirectory)).read()
  const active = state.registrations[state.active]
  assert.equal(active.epoch === 1 && active.tokens.accessToken === 'fixture-access-renewed'
    && active.tokens.refreshToken === 'fixture-refresh-renewed' && active.tokens.expiresAt === 1700004000000, true)
  const nonce = await guard.reserve('repair')
  await guard.release(nonce)
})

for (const gateway of [false, true]) test(`actual Hermes native loop uses central auth through its private Node helper (gateway=${gateway})`, { skip: !process.env.PSHERMES_HERMES_PYTHON, timeout: 300000 }, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const authDirectory = join(f.directory, '.pshermes-auth')
  const auth = await createCentralAuth({ directory: authDirectory, now: () => 1700000000000, provider: {
    login: async () => ({ clientId: 'fixture-issued-client', issuer: 'https://auth.openai.com', subject: 'fixture-subject', email: '',
      tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', idToken: 'fixture-id',
        expiresAt: 1700000600000, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }),
  } })
  await auth.login({ expectedGeneration: (await auth.status()).generation })
  Object.assign(f.env, { PSHERMES_TEST_ROOT: f.directory, CODEX_CONTRACT_ROOT: f.directory, HERMES_HOME: f.directory,
    HOME: f.directory, USERPROFILE: f.directory, APPDATA: f.directory, LOCALAPPDATA: f.directory, TEMP: f.directory, TMP: f.directory,
    NODE_OPTIONS: '--import=' + new URL('../fixtures/managed-pi-wire.mjs', import.meta.url).href,
    ...(gateway ? { PSHERMES_TEST_GATEWAY_HOME: join(f.directory, 'generated', 'hermes-chatgpt') } : {}),
    PSHERMES_AUTH_NODE: process.execPath,
    PSHERMES_AUTH_HELPER: fileURLToPath(new URL('../src/hermes-auth-helper.mjs', import.meta.url)) })
  f.plan.registry.runtimes.hermes.directory = f.directory
  const output = join(f.directory, 'hermes-result.json')
  await fs.writeFile(f.options.dshEntry, gateway ? `
    import fs from 'node:fs/promises';
    import {initializeHostAuthentication} from ${JSON.stringify(new URL('../src/native-auth.js', import.meta.url).href)};
    import {shutdownManagedHost} from ${JSON.stringify(new URL('../src/host-lifecycle.js', import.meta.url).href)};
    import {runManagedHermesGateway} from ${JSON.stringify(new URL('../fixtures/managed-hermes-gateway.mjs', import.meta.url).href)};
    const authority=await initializeHostAuthentication(${JSON.stringify(f.directory)});
    try { const result=await runManagedHermesGateway(${JSON.stringify(f.directory)},authority,${JSON.stringify(process.env.PSHERMES_HERMES_PYTHON)},${JSON.stringify(process.env.PSHERMES_HERMES_SOURCE)}); await fs.writeFile(${JSON.stringify(output)},JSON.stringify(result)); }
    finally {await shutdownManagedHost()}
  ` : `
    import assert from 'node:assert/strict';
    import {spawn} from 'node:child_process';
    import {once} from 'node:events';
    import fs from 'node:fs/promises';
    import {initializeHostAuthentication} from ${JSON.stringify(new URL('../src/native-auth.js', import.meta.url).href)};
    import {prepareManagedConsumer,shutdownManagedHost} from ${JSON.stringify(new URL('../src/host-lifecycle.js', import.meta.url).href)};
    await initializeHostAuthentication(${JSON.stringify(f.directory)});
    const reservation=await prepareManagedConsumer();
    const child=spawn(${JSON.stringify(process.env.PSHERMES_HERMES_PYTHON)}, ['-I','-B',${JSON.stringify(fileURLToPath(new URL('../fixtures/codex-hermes-client.py', import.meta.url)))},${JSON.stringify(process.env.PSHERMES_HERMES_SOURCE)},'siwc-central-loop'], {env:process.env,cwd:${JSON.stringify(f.directory)},stdio:['pipe','pipe','inherit']});
    let output=''; child.stdout.on('data',chunk=>{output+=chunk});
    const exited=once(child,'exit');
    const stop=async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited};
    try { await reservation.adopt(child.pid,stop); child.stdin.end('go\\n'); assert.equal((await exited)[0],0); await fs.writeFile(${JSON.stringify(output)},output); await shutdownManagedHost(); }
    finally {await stop()}
  `)
  assert.equal((await runStartup(f.options, { ...f.deps, launch: undefined })).exitCode, 0)
  const result = JSON.parse(await fs.readFile(output, 'utf8'))
  assert.equal(result.completed, true)
  if (!gateway) assert.equal(result.toolCalls, 1)
  else assert.equal(result.sameStoredSession && result.refused && result.rotationPersisted, true)
  assert.equal(result.requests.length, 3)
  assert(result.requests.every(request => request.bearerMatches && request.url === 'https://api.openai.com/v1/responses'))
  assert(result.requests.every(request => request.body.model === 'gpt-6.1-sol' && request.body.reasoning.effort === 'high'))
  const records = (await fs.readFile(join(f.directory, 'wire.ndjson'), 'utf8')).trim().split('\n').map(JSON.parse)
  assert.deepEqual(records.filter(record => record.kind === 'refresh'), [{ kind: 'refresh', valid: true }])
  assert(records.filter(record => record.kind === 'isolation').every(record => record.networkAttempts === 0))
  if (!gateway) {
    const state = await (await openAuthStore(authDirectory)).read()
    const active = state.registrations[state.active]
    assert.equal(active.epoch === 1 && active.tokens.accessToken === 'fixture-access-renewed'
      && active.tokens.refreshToken === 'fixture-refresh-renewed' && active.tokens.expiresAt === 1700004000000, true)
  }
  const nonce = await guard.reserve('repair')
  await guard.release(nonce)
})

for (const scenario of ['complete', 'refresh-refused', 'setup-refused', 'truncated', 'runtime-refused']) test(`actual managed Pi RPC ${scenario}: central renewal during native tool continuation`, {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 360000,
}, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const authDirectory = join(f.directory, '.pshermes-auth')
  const auth = await createCentralAuth({ directory: authDirectory, now: () => 1700000000000, provider: {
    login: async () => ({ clientId: 'fixture-issued-client', issuer: 'https://auth.openai.com', subject: 'fixture-subject', email: '',
      tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', idToken: 'fixture-id',
        expiresAt: 1700000600000, scopes: ['chatgpt.tokens.use.direct'], earliestRefreshAt: null } }),
  } })
  await auth.login({ expectedGeneration: (await auth.status()).generation })
  const managedRoot = join(f.directory, 'pi-install')
  const agentDir = join(f.directory, 'pi-agent')
  await fs.mkdir(join(managedRoot, 'releases'), { recursive: true })
  await fs.mkdir(agentDir)
  await fs.mkdir(join(f.directory, '.git'))
  await fs.writeFile(join(managedRoot, 'current-version'), '1.4.0')
  const packageRoot = dirname(dirname(dirname(process.env.PSHERMES_PI_CLI)))
  await fs.symlink(join(packageRoot, '../../..'), join(managedRoot, 'releases', '1.4.0'), 'junction')
  await fs.writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { openai: {
    baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', models: ['gpt-6.1-sol', 'gpt-6-astra'].map(id => ({ id, reasoning: true,
      input: ['text'], contextWindow: 500000, maxTokens: 128000 })),
  } } }))
  await fs.writeFile(join(agentDir, 'SYSTEM.md'), 'Offline managed OAuth fixture.')
  Object.assign(f.env, { PSHERMES_TEST_ROOT: f.directory, PSHERMES_TEST_SCENARIO: scenario,
    PSHERMES_TEST_TIMINGS: process.env.PSHERMES_TEST_TIMINGS ?? '0', TEMP: f.directory, TMP: f.directory,
    NODE_OPTIONS: '--import=' + new URL('../fixtures/managed-pi-wire.mjs', import.meta.url).href,
    PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0', OPENAI_API_KEY: 'sk-fixture-ambient' })
  await fs.writeFile(f.options.dshEntry, `
    import assert from 'node:assert/strict';
    import { initializeHostAuthentication } from ${JSON.stringify(new URL('../src/native-auth.js', import.meta.url).href)};
    import { createCentralAuth } from ${JSON.stringify(new URL('../src/central-auth.js', import.meta.url).href)};
    import { readFile, appendFile } from 'node:fs/promises';
    import { shutdownManagedHost } from ${JSON.stringify(new URL('../src/host-lifecycle.js', import.meta.url).href)};
    import { startPi } from ${JSON.stringify(new URL('../src/pi-rpc.js', import.meta.url).href)};
    const { createPiRuntime, piHistoryFingerprint } = await import(${JSON.stringify(new URL('../src/pi-runtime.js', import.meta.url).href)});
    const authority = await initializeHostAuthentication(${JSON.stringify(f.directory)});
    const client = await startPi({cwd:${JSON.stringify(f.directory)},sessionId:'00000000-0000-4000-8000-000000000091',
      modelRoute:{provider:'openai',model:'gpt-6.1-sol'},cliPath:${JSON.stringify(process.env.PSHERMES_PI_CLI)},
      managedRoot:${JSON.stringify(managedRoot)},agentDir:${JSON.stringify(agentDir)},centralAuthentication:true});
    let timer;
    const errors = [];
    try {
      await client.request('set_thinking_level',{level:'high'});
      const state=await client.request('get_state');
      assert.equal(state.model.provider,'openai');
      assert.equal(state.model.id,'gpt-6.1-sol');
      assert.equal(state.thinkingLevel,'high');
      const ended = new Promise((resolve,reject)=>{
        timer=setTimeout(()=>reject(new Error('fixture native turn timed out')),180000);
        client.onEvent(event=>{if(event.type==='agent_end') resolve(event)});
      });
      await authority.preflight();
      const phase=async name=>{if(process.env.PSHERMES_TEST_TIMINGS==='1') await appendFile(${JSON.stringify(join(f.directory, 'wire.ndjson'))},
        JSON.stringify({kind:'phase',name,at:performance.timeOrigin+performance.now()})+String.fromCharCode(10))};
      await phase('before-prompt');
      await client.request('prompt',{message:'Run the local fixture tool.'});
      const event=await ended;
      await phase('after-turn');
      const last=event.messages.at(-1);
      if(!['refresh-refused','truncated'].includes(${JSON.stringify(scenario)})) {
        assert.equal(last.stopReason,'stop',last.errorMessage);
        assert.equal(last.content.filter(item=>item.type==='text').map(item=>item.text).join(''),'offline complete');
      } else {
        assert.equal(last.stopReason,'error');
        if(${JSON.stringify(scenario)}==='refresh-refused') assert(last.errorMessage.includes('auth/refresh-uncertain'));
        const before=await client.request('get_messages');
        await assert.rejects(()=>authority.preflight(),{code:${JSON.stringify(scenario === 'truncated' ? 'auth/request-uncertain' : 'auth/reauth-required')}});
        assert.deepEqual(await client.request('get_messages'),before);
      }
      const after=await client.request('get_state');
      assert.equal(after.model.provider,'openai');
      assert.equal(after.model.id,'gpt-6.1-sol');
      assert.equal(after.thinkingLevel,'high');
      if(${JSON.stringify(scenario)}==='runtime-refused') {
        let saved={storedId:after.sessionId,fingerprint:piHistoryFingerprint(await client.request('get_entries')),pending:false};
        await client.closeAndWait();
        const events=[];
        const session={header:{cwd:${JSON.stringify(f.directory)}},append(type,data,extra){
          const event={seq:events.length+1,type,data,...extra};events.push(event);return event;
        }};
        const makeRuntime=()=>createPiRuntime({sessions:{get:()=>session,flush:async()=>{}},
          sessionQuery:{readSession:async()=>({events:structuredClone(events)})}},
          {sessionId:'managed-view',modelRoute:{provider:'openai',model:'gpt-6.1-sol',reasoningEffort:'high'},
            modelRoutes:{'gpt-6.1-sol':{harness:'pi',provider:'openai',reasoningEfforts:['high']}},
            pi:{cliPath:${JSON.stringify(process.env.PSHERMES_PI_CLI)},managedRoot:${JSON.stringify(managedRoot)},
              agentDir:${JSON.stringify(agentDir)},centralAuthenticationProvider:'openai'}},
          {mappings:{get:()=>saved,put:async(_id,value)=>{saved=structuredClone(value)}}},()=>{});
        const originalSaved=saved;
        saved=undefined;
        await makeRuntime().submit({requestId:'cancelled-input',content:[{type:'text',text:'Never admitted.'}],signal:AbortSignal.abort()});
        assert.equal(saved,undefined,'pre-cancelled input must not start or map a native session');
        saved=originalSaved;
        const runtime=makeRuntime();
        const resumed=await runtime.start();
        const before={native:await resumed.request('get_entries'),saved:structuredClone(saved),events:structuredClone(events)};
        const auth=await createCentralAuth({directory:${JSON.stringify(authDirectory)},provider:{revoke:async()=>{}}});
        await auth.logout({expectedGeneration:(await auth.status()).generation});
        await assert.rejects(()=>runtime.submit({requestId:'refused-input',content:[{type:'text',text:'Must not enter either history.'}]}),
          error=>error.code?.startsWith('auth/'));
        assert.deepEqual(await resumed.request('get_entries'),before.native);
        assert.deepEqual(saved,before.saved);
        assert.deepEqual(events,before.events);
        await runtime.prepareDeletion();
        const nativeBytes=await readFile(after.sessionFile);
        await assert.rejects(()=>makeRuntime().start());
        assert.deepEqual(saved,before.saved);
        assert.deepEqual(await readFile(after.sessionFile),nativeBytes);
        saved=undefined;
        await assert.rejects(()=>makeRuntime().start());
        assert.equal(saved,undefined,'refused new sessions must not acquire a native mapping');
        assert.deepEqual(events,before.events);
      }
      if(${JSON.stringify(scenario)}==='setup-refused') {
        await client.closeAndWait();
        const before=await readFile(after.sessionFile);
        const auth=await createCentralAuth({directory:${JSON.stringify(authDirectory)},provider:{revoke:async()=>{}}});
        await auth.logout({expectedGeneration:(await auth.status()).generation});
        await assert.rejects(()=>startPi({cwd:${JSON.stringify(f.directory)},sessionFile:after.sessionFile,
          modelRoute:{provider:'openai',model:'gpt-6-astra'},cliPath:${JSON.stringify(process.env.PSHERMES_PI_CLI)},
          managedRoot:${JSON.stringify(managedRoot)},agentDir:${JSON.stringify(agentDir)},centralAuthentication:true}));
        assert.deepEqual(await readFile(after.sessionFile),before,'failed authentication must not mutate resumed history');
      }
    } catch(error) { errors.push(error) }
    finally {
      clearTimeout(timer);
      for(const cleanup of [()=>client.closeAndWait(),()=>${scenario === 'truncated' ? 'assert.rejects(()=>shutdownManagedHost())' : 'shutdownManagedHost()'}]) {
        try {await cleanup()} catch(error) {errors.push(error)}
      }
    }
    if(errors.length) throw new AggregateError(errors,'managed Pi fixture failed');
  `)
  const result = await runStartup(f.options, { ...f.deps, launch: undefined })
  const records = (await fs.readFile(join(f.directory, 'wire.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const isolation = records.filter(record => record.kind === 'isolation')
  if (process.env.PSHERMES_TEST_TIMINGS === '1') console.log(JSON.stringify({ phases: records.filter(record => record.kind === 'phase'),
    timings: records.filter(record => record.kind === 'process-timing'), requests: records.filter(record => record.kind === 'inference').map(({ at, pid }) => ({ at, pid })) }))
  assert.equal(result.exitCode, 0, JSON.stringify({ isolation, refusals: records.filter(record => record.kind === 'startup-refusal'), capturedRequests: records.filter(record => record.kind === 'inference').length }))
  assert(isolation.length >= 2)
  assert(isolation.every(record => record.networkAttempts === 0), 'no native socket attempt may escape the transport fixture')
  assert(isolation.some(record => record.fetchReplacements >= 1), 'exercise actual CLI dispatcher replacement')
  assert.deepEqual(records.filter(record => record.kind === 'refresh'), scenario === 'truncated' ? [] : [{ kind: 'refresh', valid: true }])
  const requests = records.filter(record => record.kind === 'inference')
  assert.equal(requests.length, ['refresh-refused', 'truncated'].includes(scenario) ? 1 : 2)
  for (const { body, bearerMatches, url } of requests) {
    assert.equal(bearerMatches, true)
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.equal(body.model, 'gpt-6.1-sol')
    assert.equal(body.reasoning.effort, 'high')
    assert.equal(body.store, false)
    assert.equal(body.stream, true)
    assert(JSON.stringify([body.instructions, ...body.input.filter(item => item.role === 'developer')]).includes('Offline managed OAuth fixture.'))
    for (const field of ['previous_response_id', 'max_output_tokens', 'temperature', 'metadata', 'prompt_cache_retention']) assert(!Object.hasOwn(body, field))
    assert.deepEqual(body.input.filter(item => item.role === 'user').map(item => item.content.map(part => part.text).join('')), ['Run the local fixture tool.'])
  }
  if (!['refresh-refused', 'truncated'].includes(scenario)) {
    assert.deepEqual(requests[1].body.input.slice(0, requests[0].body.input.length), requests[0].body.input)
    const continued = requests[1].body.input.slice(requests[0].body.input.length)
    assert.equal(continued.length, 2)
    assert.equal(continued[0].type, 'function_call')
    assert.equal(continued[0].name, 'write')
    assert.equal(continued[0].call_id, 'call_fixture')
    assert.deepEqual(JSON.parse(continued[0].arguments), { path: join(f.directory, 'clock-step'), content: 'fixture tool ran' })
    assert.equal(continued[1].type, 'function_call_output')
    assert.equal(continued[1].call_id, 'call_fixture')
  }
  if (scenario === 'truncated') await assert.rejects(fs.access(join(f.directory, 'clock-step')), { code: 'ENOENT' })
  else assert.equal(await fs.readFile(join(f.directory, 'clock-step'), 'utf8'), 'fixture tool ran')
  const state = await (await openAuthStore(authDirectory)).read()
  const active = state.registrations[state.active]
  if (['setup-refused', 'runtime-refused'].includes(scenario)) {
    assert.equal(state.active, null)
    assert(Object.values(state.registrations).every(record => record.tokens === null))
  } else if (scenario === 'complete') {
    assert.equal(active.tokens.accessToken === 'fixture-access-renewed' && active.tokens.refreshToken === 'fixture-refresh-renewed'
      && active.tokens.expiresAt === 1700004000000 && active.epoch === 1, true, 'exact rotating tuple must be persisted')
  } else {
    assert.equal(active.tokens.accessToken === 'fixture-access' && active.tokens.refreshToken === 'fixture-refresh'
      && active.tokens.expiresAt === 1700000600000 && active.epoch === 0
      && (scenario === 'truncated' ? active.attempt === null : active.attempt?.kind === 'refresh'), true,
    'refused requests must preserve the exact old credential tuple')
  }
  if (scenario === 'truncated') {
    assert.equal(result.ownershipRetained, true)
    await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
  } else {
    const repair = await guard.reserve('repair')
    await guard.release(repair)
  }
})

test('sealed managed shutdown stops registered consumers and lets the launcher release ownership', { timeout: 120000 }, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const lifecycle = new URL('../src/host-lifecycle.js', import.meta.url).href
  await fs.writeFile(f.options.dshEntry, `
    import assert from 'node:assert/strict';
    import { spawn } from 'node:child_process';
    import { once } from 'node:events';
    import { prepareManagedConsumer, shutdownManagedHost } from ${JSON.stringify(lifecycle)};
    const reservation = await prepareManagedConsumer();
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {stdio:'ignore'});
    const exited = once(child, 'exit');
    const stop = async () => { if(child.exitCode === null && child.signalCode === null) child.kill(); await exited };
    try {
      await reservation.adopt(child.pid, stop);
      await shutdownManagedHost();
      assert(child.exitCode !== null || child.signalCode !== null);
      await assert.rejects(prepareManagedConsumer(), {code:'auth/owner-closing'});
    } finally { await stop() }
  `)
  const result = await runStartup(f.options, { ...f.deps, launch: undefined })
  assert.equal(result.exitCode, 0)
  assert.equal(result.ownershipRetained, false)
  const repair = await guard.reserve('repair')
  await guard.release(repair)
})

test('caught consumer-cleanup failure cannot acknowledge shutdown even after the child exited', { timeout: 120000 }, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const lifecycle = new URL('../src/host-lifecycle.js', import.meta.url).href
  await fs.writeFile(f.options.dshEntry, `
    import assert from 'node:assert/strict'; import {spawn} from 'node:child_process'; import {once} from 'node:events';
    import {prepareManagedConsumer,shutdownManagedHost} from ${JSON.stringify(lifecycle)};
    const reservation=await prepareManagedConsumer();
    const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
    const exited=once(child,'exit');
    const stop=async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited};
    try {
      await reservation.adopt(child.pid,async()=>{await stop();throw new Error('synthetic cleanup uncertainty')});
      await assert.rejects(shutdownManagedHost(),AggregateError);
    } finally {await stop()}
  `)
  const result = await runStartup(f.options, { ...f.deps, launch: undefined })
  assert.equal(result.exitCode, 0)
  assert.equal(result.ownershipRetained, true)
  await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
})

test('managed Pi startup waits for consumer adoption and verified shutdown awaits its actual exit', { timeout: 150000 }, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const lifecycle = new URL('../src/host-lifecycle.js', import.meta.url).href
  const piModule = new URL('../src/pi-rpc.js', import.meta.url).href
  const piEntry = join(f.directory, 'pi-fixture.mjs')
  await fs.writeFile(join(f.directory, 'current-version'), '1.4.0')
  await fs.writeFile(piEntry, `
    import assert from 'node:assert/strict'; import readline from 'node:readline';
    import { assertManagedConsumer } from ${JSON.stringify(lifecycle)};
    await assertManagedConsumer();
    assert(!process.env.PSHERMES_MANAGED_CONSUMER);
    readline.createInterface({input:process.stdin}).on('line', line => {
      const request=JSON.parse(line);
      process.stdout.write(JSON.stringify({type:'response',id:request.id,success:true,data:{admitted:true}})+'\\n');
    });
  `)
  await fs.writeFile(f.options.dshEntry, `
    import assert from 'node:assert/strict';
    import { startPi } from ${JSON.stringify(piModule)};
    import { shutdownManagedHost } from ${JSON.stringify(lifecycle)};
    const client=await startPi({cwd:${JSON.stringify(f.directory)}, sessionId:'owned-pi',
      cliPath:${JSON.stringify(piEntry)}, managedRoot:${JSON.stringify(f.directory)}, modelRoute:{provider:'fixture',model:'fixture'}});
    try {
      assert.equal((await client.request('get_state')).admitted,true);
      await shutdownManagedHost();
      assert(client.closed);
    } finally { await client.closeAndWait() }
  `)
  const result = await runStartup(f.options, { ...f.deps, launch: undefined })
  assert.equal(result.exitCode, 0)
  assert.equal(result.ownershipRetained, false)
})

test('actual Cordis plugin disposal awaits managed consumer shutdown and durable completion', {
  timeout: 150000, skip: !process.env.PSHERMES_DSH_ENTRY,
}, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const lifecycle = new URL('../src/host-lifecycle.js', import.meta.url).href
  await fs.writeFile(f.options.dshEntry, `
    import assert from 'node:assert/strict'; import {spawn} from 'node:child_process'; import {once} from 'node:events';
    import {createRequire} from 'node:module'; import {pathToFileURL} from 'node:url';
    import {installManagedHostLifetime,prepareManagedConsumer} from ${JSON.stringify(lifecycle)};
    const {Context}=await import(pathToFileURL(createRequire(${JSON.stringify(process.env.PSHERMES_DSH_ENTRY)}).resolve('@deepseek-ai/cordis')));
    const ctx=new Context();
    let child, otherDisposed=false;
    const fiber=ctx.plugin({name:'fixture-owned-lifetime',apply(scoped){
      installManagedHostLifetime(scoped);
      scoped.effect(()=>async()=>{
        await assert.rejects(prepareManagedConsumer(),{code:'auth/owner-closing'});
        otherDisposed=true;
      });
    }});
    await fiber.await();
    const reservation=await prepareManagedConsumer();
    child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
    const exited=once(child,'exit');
    const stop=async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited};
    try {
      await reservation.adopt(child.pid,stop);
      await fiber.dispose();
      assert(otherDisposed);
      assert(child.exitCode!==null||child.signalCode!==null);
    } finally {await stop()}
  `)
  const result = await runStartup(f.options, { ...f.deps, launch: undefined })
  assert.equal(result.exitCode, 0)
  assert.equal(result.ownershipRetained, false)
})

for (const busy of [false, true]) test(busy ? 'managed Hermes refuses busy retirement and retains ownership'
  : 'managed Hermes registers the authenticated server behind its launcher and awaits both exits', {
  timeout: 180000, skip: process.platform !== 'win32' || !process.env.PSHERMES_HERMES_PYTHON,
}, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  f.env.HERMES_GATEWAY_LOCK_DIR = join(f.directory, 'native-locks')
  f.env.PYTHONDONTWRITEBYTECODE = '1'
  f.env.PSHERMES_BACKEND_FIXTURE_BUSY = busy ? '1' : '0'
  const backendModule = new URL('../src/backend.js', import.meta.url).href
  const lifecycle = new URL('../src/host-lifecycle.js', import.meta.url).href
  const fixturePath = fileURLToPath(new URL('../fixtures/managed-backend.py', import.meta.url))
  await fs.writeFile(join(f.directory, 'serve'), `import runpy\nrunpy.run_path(${JSON.stringify(fixturePath)}, run_name='__main__')\n`)
  await fs.writeFile(f.options.dshEntry, `
    import assert from 'node:assert/strict'; import fs from 'node:fs/promises';
    import { startBackend } from ${JSON.stringify(backendModule)};
    import { shutdownManagedHost } from ${JSON.stringify(lifecycle)};
    process.chdir(${JSON.stringify(f.directory)});
    const backend=await startBackend(${JSON.stringify(process.env.PSHERMES_HERMES_PYTHON)}, 'fixture-backend-token', {error(){}},
      {PSHERMES_BACKEND_FIXTURE_HOST_PID:String(process.pid)});
    try {
      assert(Number.isSafeInteger(backend.pid));
      const state=JSON.parse(await fs.readFile(${JSON.stringify(join(f.directory, '.pshermes-ownership', 'state.json'))},'utf8'));
      assert.equal(new Set(state.owner.consumers.map(value=>value.process.pid)).size,2);
      assert(state.owner.consumers.some(value=>value.process.pid===backend.pid));
      if(${busy}) {
        await assert.rejects(shutdownManagedHost(),AggregateError);
        assert.equal(backend.exited(),false);
      } else await shutdownManagedHost();
    } finally {
      if(${busy}) await backend.stop();
      else await backend.stopAndWait();
    }
  `)
  const result = await runStartup(f.options, { ...f.deps, launch: undefined })
  assert.equal(result.exitCode, 0)
  assert.equal(result.ownershipRetained, busy)
  if (busy) await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
})

test('default launcher completes ownership handshake before executing the child entry and scrubs its nonce', { timeout: 90000 }, async t => {
  const f = await fixture(t)
  const guard = await openHostOwnership({ directory: f.directory })
  await guard.commission(async () => true)
  const resultFile = join(f.directory, 'result.json')
  const lifecycle = new URL('../src/host-lifecycle.js', import.meta.url).href
  await fs.writeFile(f.options.dshEntry, `
    import assert from 'node:assert/strict';
    import fs from 'node:fs/promises';
    import { assertManagedHost } from ${JSON.stringify(lifecycle)};
    await assertManagedHost(process.env.PSHERMES_MODEL_CONFIG_DIR);
    assert(!process.env.PSHERMES_HOST_OWNERSHIP_NONCE);
    await fs.writeFile(${JSON.stringify(resultFile)}, JSON.stringify({entered:true,pid:process.pid}));
  `)
  const result = await runStartup(f.options, { ...f.deps, launch: undefined })
  assert.equal(result.exitCode, 0)
  const entered = JSON.parse(await fs.readFile(resultFile, 'utf8'))
  const state = JSON.parse(await fs.readFile(join(f.directory, '.pshermes-ownership', 'state.json'), 'utf8'))
  assert.equal(entered.entered, true)
  assert.equal(state.owner.host.pid, entered.pid)
  assert.notEqual(entered.pid, process.pid)
  await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
})
