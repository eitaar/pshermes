import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fork } from 'node:child_process'
import { once } from 'node:events'

async function fixture(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-startup-guard-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const env = { SystemRoot: process.env.SystemRoot, TEMP: tmpdir(), TMP: tmpdir(), HERMES_DISABLE_LAZY_INSTALLS: '1',
    DSH_HOME: join(directory, 'dsh'), HERMES_HOME: join(directory, 'hermes') }
  return { directory, env }
}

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
