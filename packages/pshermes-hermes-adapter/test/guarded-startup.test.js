import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'
import { validateNativeConfiguration } from '../src/native-model-validation.js'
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
  const options = { directory, profile: 'fixture', dshEntry: join(directory, 'entry.mjs') }
  return { directory, env, plan, options }
}

/**
 * The launcher is gone, so the Host's own projection replaces it: prepare, optionally verify
 * against the native schemas, publish, then run the entry exactly as dsh would.
 *
 * An opt-in entry case has no models.yml on disk -- the fixture only holds an in-memory plan -- so
 * it stages that plan directly. Real projection belongs to the integrated case that builds one.
 */
async function launchComposition(f, { prepared, prepare = prepareModelConfiguration, validate } = {}) {
  const plan = prepared ?? await prepare(f.directory)
  if (validate) await validate(plan)
  if (prepared === undefined) await publishModelConfiguration(plan)
  const child = spawn(process.execPath, [f.options.dshEntry], { stdio: 'inherit',
    env: { ...f.env, ...plan.environments.dsh, PSHERMES_MODEL_CONFIG_DIR: plan.directory } })
  const [code] = await once(child, 'exit')
  return { exitCode: code }
}

test('generated central configuration mounts the real plugin and all three native harnesses', { skip: !process.env.PSHERMES_DSH_ENTRY || !process.env.PSHERMES_PI_CLI || !process.env.PSHERMES_HERMES_SOURCE || !process.env.PSHERMES_HERMES_PYTHON, timeout: 480000 }, async t => {
  const f = await fixture(t)
  const { prepareComposition } = await import('../fixtures/managed-composition.mjs')
  await prepareComposition(f.directory)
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
    PSHERMES_TEST_GATEWAY_HOME: join(f.directory, 'hermes-home'),
    HOME: f.directory, USERPROFILE: f.directory, APPDATA: f.directory, LOCALAPPDATA: f.directory, TEMP: f.directory, TMP: f.directory })
  await fs.writeFile(f.options.dshEntry, `import {runComposition} from ${JSON.stringify(fixtureModule)};\nawait runComposition(${[
    f.directory, process.env.PSHERMES_DSH_ENTRY, process.env.PSHERMES_HERMES_PYTHON, process.env.PSHERMES_HERMES_SOURCE,
    process.env.PSHERMES_PI_CLI, process.env.PI_MANAGED_INSTALL_ROOT,
  ].map(value => JSON.stringify(value)).join(',')});\n`)
  const result = await launchComposition(f, { validate: plan => validateNativeConfiguration(plan, process.env.PSHERMES_DSH_ENTRY) })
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
})

test('one pshermes per configuration directory: a live holder is refused and a dead one is taken', async t => {
  const f = await fixture(t)
  const { openStartupLock } = await import('../src/startup-lock.js')
  const first = await openStartupLock(f.directory)
  await first.acquire()
  const second = await openStartupLock(f.directory)
  await assert.rejects(second.acquire(), { code: 'auth/owner-busy' })
  await first.release()
  await second.acquire()
  const marker = join(f.directory, '.pshermes-startup', 'lock', 'owner')
  // A holder that no longer exists cannot release its lock: the next start takes it.
  await fs.writeFile(marker, ['crashed', 2 ** 22 + 7, 'boot', ''].join(String.fromCharCode(10)))
  const third = await openStartupLock(f.directory)
  await third.acquire()
  await third.release()
  // Windows hands a dead holder's pid to an unrelated process quickly, so liveness is the
  // marker's freshness plus its pid: a stale marker is taken even when that pid answers.
  const fourth = await openStartupLock(f.directory)
  await fourth.acquire()
  await fs.writeFile(marker, ['recycled', process.pid, 'boot', ''].join(String.fromCharCode(10)))
  const stale = new Date(Date.now() - 600000)
  await fs.utimes(marker, stale, stale)
  const fifth = await openStartupLock(f.directory)
  await fifth.acquire()
  await fifth.release()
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
    import { runManagedDsh } from ${JSON.stringify(new URL('../fixtures/managed-dsh.mjs', import.meta.url).href)};
    const authority = await initializeHostAuthentication(${JSON.stringify(f.directory)});
    try { await runManagedDsh(authority, ${JSON.stringify(f.directory)}, ${JSON.stringify(process.env.PSHERMES_DSH_ENTRY)}); }
    finally { }
  `)
  const result = await launchComposition(f, { prepared: f.plan })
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
})

for (const gateway of [false, true]) test(`actual Hermes native loop uses central auth through its private Node helper (gateway=${gateway})`, { skip: !process.env.PSHERMES_HERMES_PYTHON, timeout: 300000 }, async t => {
  const f = await fixture(t)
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
    ...(gateway ? { PSHERMES_TEST_GATEWAY_HOME: join(f.directory, 'hermes-home') } : {}),
    PSHERMES_AUTH_NODE: process.execPath,
    PSHERMES_AUTH_HELPER: fileURLToPath(new URL('../src/hermes-auth-helper.mjs', import.meta.url)) })
  f.plan.registry.runtimes.hermes.directory = f.directory
  const output = join(f.directory, 'hermes-result.json')
  await fs.writeFile(f.options.dshEntry, gateway ? `
    import fs from 'node:fs/promises';
    import {initializeHostAuthentication} from ${JSON.stringify(new URL('../src/native-auth.js', import.meta.url).href)};
    import {runManagedHermesGateway} from ${JSON.stringify(new URL('../fixtures/managed-hermes-gateway.mjs', import.meta.url).href)};
    const authority=await initializeHostAuthentication(${JSON.stringify(f.directory)});
    try { const result=await runManagedHermesGateway(${JSON.stringify(f.directory)},authority,${JSON.stringify(process.env.PSHERMES_HERMES_PYTHON)},${JSON.stringify(process.env.PSHERMES_HERMES_SOURCE)}); await fs.writeFile(${JSON.stringify(output)},JSON.stringify(result)); }
    finally {}
  ` : `
    import assert from 'node:assert/strict';
    import {spawn} from 'node:child_process';
    import {once} from 'node:events';
    import fs from 'node:fs/promises';
    import {initializeHostAuthentication} from ${JSON.stringify(new URL('../src/native-auth.js', import.meta.url).href)};
    await initializeHostAuthentication(${JSON.stringify(f.directory)});
    const child=spawn(${JSON.stringify(process.env.PSHERMES_HERMES_PYTHON)}, ['-I','-B',${JSON.stringify(fileURLToPath(new URL('../fixtures/codex-hermes-client.py', import.meta.url)))},${JSON.stringify(process.env.PSHERMES_HERMES_SOURCE)},'siwc-central-loop'], {env:process.env,cwd:${JSON.stringify(f.directory)},stdio:['pipe','pipe','inherit']});
    let output=''; child.stdout.on('data',chunk=>{output+=chunk});
    const exited=once(child,'exit');
    const stop=async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited};
    try { child.stdin.end('go\\n'); assert.equal((await exited)[0],0); await fs.writeFile(${JSON.stringify(output)},output); }
    finally {await stop()}
  `)
  assert.equal((await launchComposition(f, { prepared: f.plan })).exitCode, 0)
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
})

for (const scenario of ['complete', 'refresh-refused', 'setup-refused', 'truncated', 'runtime-refused']) test(`actual managed Pi RPC ${scenario}: central renewal during native tool continuation`, {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 360000,
}, async t => {
  const f = await fixture(t)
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
        const {queuedMappings}=await import(${JSON.stringify(new URL('../fixtures/queued-mappings.mjs', import.meta.url).href)});
        const makeRuntime=()=>createPiRuntime({sessions:{get:()=>session,flush:async()=>{}},
          sessionQuery:{readSession:async()=>({events:structuredClone(events)})}},
          {sessionId:'managed-view',modelRoute:{provider:'openai',model:'gpt-6.1-sol',reasoningEffort:'high'},
            efforts:['high'],
            pi:{cliPath:${JSON.stringify(process.env.PSHERMES_PI_CLI)},managedRoot:${JSON.stringify(managedRoot)},
              agentDir:${JSON.stringify(agentDir)},centralAuthenticationProvider:'openai'}},
          {mappings:queuedMappings({get:()=>saved,put:async(_id,value)=>{saved=structuredClone(value)}})},()=>{});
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
      for(const cleanup of [()=>client.closeAndWait()]) {
        try {await cleanup()} catch(error) {errors.push(error)}
      }
    }
    if(errors.length) throw new AggregateError(errors,'managed Pi fixture failed');
  `)
  const result = await launchComposition(f, { prepared: f.plan })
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
})

test('liveDshApply writes both dsh namespaces through the host settings service and reports fallback when absent', async () => {
  const { liveDshSettingsApply } = await import('../src/index.js')
  const providers = { river: { baseURL: 'https://river.invalid/v1', api: 'openai-completions',
    models: [{ id: 'basic' }] } }
  const replaced = []
  const settings = {
    // Both revisions are read before either write, so a native edit between them is detectable.
    describe: async () => [{ ns: 'llm-pi-ai', revision: 7 }, { ns: 'agent-default-model', revision: 2 }],
    replace: async (...args) => { replaced.push(args) },
  }
  // dsh's own registry is the evidence the write was adopted: a replaced row is not a served route.
  const llm = { listProviders: () => [{ id: 'river' }],
    listModels: async provider => provider === 'river' ? [{ id: 'basic' }] : [] }
  const ctx = { get: name => ({ settings, llm })[name] }
  assert.equal(await liveDshSettingsApply(ctx, { providers, default: { provider: 'river', model: 'basic' } }), 'applied')
  assert.deepEqual(replaced, [['llm-pi-ai', { providers }, 7],
    ['agent-default-model', { provider: 'river', model: 'basic' }, 2]],
  'each namespace is replaced wholesale with the plan\'s own projected body and the revision it was read at')
  // A Host without the settings service (no dsh-base, or not booted from a profile) has no live path.
  assert.equal(await liveDshSettingsApply({ get: () => undefined }, { providers, default: { provider: 'river', model: 'basic' } }),
    'fallback')
  assert.equal(await liveDshSettingsApply({ get: () => ({ replace: async () => {} }) }, { providers, default: undefined }),
    'fallback')
})

test('a live dsh apply reports a namespace the plan does not project as a fallback and a failed replace as a throw', async () => {
  const { liveDshSettingsApply } = await import('../src/index.js')
  let consulted = 0, replaced = 0
  const ctx = { get: () => { consulted++; return { replace: async () => { replaced++ } } } }
  // An unprojected namespace is not an empty one: writing it would erase the owner's managed rows.
  assert.equal(await liveDshSettingsApply(ctx, { providers: undefined, default: { provider: 'river', model: 'basic' } }), 'fallback')
  assert.equal(await liveDshSettingsApply(ctx, { providers: {}, default: undefined }), 'fallback')
  assert.deepEqual([consulted, replaced], [0, 0], 'a fallback writes nothing and reads nothing')
  // The engine classifies the failure (conflict ⇒ refusal, anything else ⇒ failed live apply).
  const failure = Object.assign(new Error('settings namespace "llm-pi-ai" changed since it was read'), { code: 'SETTINGS_CONFLICT' })
  const replacing = { get: name => name === 'settings' ? { replace: async () => { throw failure } } : undefined }
  await assert.rejects(liveDshSettingsApply(replacing,
    { providers: {}, default: { provider: 'river', model: 'basic' } }), error => error === failure)
})

test('a live dsh apply refuses a plan aimed at another profile before writing anything', async () => {
  const { liveDshSettingsApply } = await import('../src/index.js')
  const replaced = []
  const ctx = { get: name => name === 'settings' ? { describe: async () => [], replace: async (...args) => { replaced.push(args) } }
    : name === 'profileContext' ? { patchPath: join('somewhere', 'else', 'cordis.patch.yml') } : undefined }
  const plan = { registry: { runtimes: { dsh: { configFile: join('this', 'profile', 'cordis.patch.yml') } } } }
  // The seam persists to the running profile, so this plan would rewrite a foreign profile's rows.
  await assert.rejects(liveDshSettingsApply(ctx, { providers: {}, default: { provider: 'river', model: 'basic' } }, { plan }),
    { code: 'pshermes/live-refused' })
  assert.deepEqual(replaced, [], 'a refusal writes nothing')
  // The same file named two ways is the same profile, so a matching target goes ahead.
  assert.equal(await liveDshSettingsApply(ctx, { providers: {}, default: { provider: 'river', model: 'basic' } },
    { plan: { registry: { runtimes: { dsh: { configFile: join('somewhere', 'else', '.', 'cordis.patch.yml') } } } } }), 'applied')
})

test('a changed local sender requires restart without bypassing the foreign-profile refusal', async () => {
  const { liveDshSettingsApply } = await import('../src/index.js')
  const running = join('running', 'cordis.patch.yml')
  const localDsh = { directory: '/old' }
  const plan = { registry: { runtimes: { dsh: { configFile: running } } }, localDsh: { directory: '/new' } }
  const ctx = { get: name => {
    if (name === 'profileContext') return { patchPath: running }
    assert.fail('a changed sender must not reach the live settings service')
  } }
  const sections = { providers: {}, default: { provider: 'pshermes', model: 'work/a' } }
  assert.equal(await liveDshSettingsApply(ctx, sections, { plan, localDsh }), 'fallback')
  plan.registry.runtimes.dsh.configFile = join('another', 'cordis.patch.yml')
  await assert.rejects(liveDshSettingsApply(ctx, sections, { plan, localDsh }), { code: 'pshermes/live-refused' })
})

test('a live dsh apply falls back rather than adopt a ChatGPT model this Host never gated', async () => {
  const { liveDshSettingsApply } = await import('../src/index.js')
  let replaced = 0
  const ctx = { get: () => ({ replace: async () => { replaced++ } }) }
  // Admission hooks install at boot; nothing may fabricate one mid-apply, so the owner is told to restart.
  assert.equal(await liveDshSettingsApply(ctx, { providers: {}, default: { provider: 'river', model: 'basic' } },
    { admitChatgpt: false }), 'fallback')
  assert.equal(replaced, 0, 'a fallback writes nothing')
})

test('a live dsh apply reports the plan failed when dsh did not adopt the registration', async () => {
  const { liveDshSettingsApply } = await import('../src/index.js')
  // llm-pi-ai catches a route conflict, logs it and keeps the old registration, so a resolved
  // replace is not evidence of adoption: the registry itself has to answer.
  const sections = { providers: { river: { models: [{ id: 'basic' }] } }, default: { provider: 'river', model: 'basic' } }
  const ctxWith = llm => ({ get: name => ({ settings: { describe: async () => [], replace: async () => {} }, llm })[name] })
  await assert.rejects(liveDshSettingsApply(ctxWith({ listProviders: () => [], listModels: async () => [] }), sections),
    { message: /dsh registration is missing providers: river/ })
  await assert.rejects(liveDshSettingsApply(ctxWith({ listProviders: () => [{ id: 'river' }], listModels: async () => [{ id: 'other' }] }),
    sections), { message: /dsh registration is missing models for river: basic/ })
  // An empty model list is not proof either way: dsh answers [] for a missing credential exactly as
  // for a missing route, so a provider with expected models it cannot enumerate stays unverified.
  await assert.rejects(liveDshSettingsApply(ctxWith({ listProviders: () => [{ id: 'river' }], listModels: async () => [] }),
    sections), { message: /dsh registration could not confirm models for river: basic/ })
  // Nothing to confirm: a provider projected without models is verified by its own registration.
  assert.equal(await liveDshSettingsApply(ctxWith({ listProviders: () => [{ id: 'river' }], listModels: async () => [] }),
    { providers: { river: {} }, default: { provider: 'river', model: 'basic' } }), 'applied')
})

test('the dsh settings service is resolved per apply rather than injected', async () => {
  const { inject } = await import('../src/index.js')
  // Only a profile-backed Host provides it; a required inject would deadlock every other mount.
  assert.equal(inject.includes('settings'), false)
  const source = await fs.readFile(new URL('../src/index.js', import.meta.url), 'utf8')
  assert.ok(source.includes('liveDshApply: (sections, plan) => liveDshSettingsApply(ctx, sections, { plan,'),
    'the apply engine live-applies dsh through the settings seam, handing it the plan it is applying')
})
