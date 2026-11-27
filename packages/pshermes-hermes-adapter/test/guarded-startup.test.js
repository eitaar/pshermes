import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { prepareModelConfiguration, publishModelConfiguration } from '../src/model-configuration.js'
import { validateNativeConfiguration } from '../src/native-model-validation.js'
import { createCentralAuth } from '@pshermes/provider/central-auth'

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
  Object.assign(f.env, { NODE_OPTIONS: `--import ${pathToFileURL(wire).href}`, PSHERMES_TEST_ROOT: f.directory,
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
    new URL('../', new URL(`file:///${process.env.PSHERMES_PI_CLI.replaceAll('\\', '/')}`))).href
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
