import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { withStoppedOwnership } from '../src/host-lifecycle.js'
import { runStartup } from '../src/startup.js'
import { openHostOwnership } from '../src/host-ownership.js'
import { apply } from '../src/index.js'

async function fixture(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-startup-guard-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const env = { SystemRoot: process.env.SystemRoot, TEMP: tmpdir(), TMP: tmpdir(),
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
