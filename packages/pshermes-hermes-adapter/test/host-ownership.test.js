import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { openHostOwnership } from '../src/host-ownership.js'

async function fixture(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-ownership-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const identities = new Map([[process.pid, { pid: process.pid, started: 'launcher-start', bootId: 'boot-1' }]])
  const inspectProcess = async pid => identities.get(pid) ?? null
  const open = (processId = process.pid) => openHostOwnership({ directory }, { inspectProcess, processId })
  const guard = await open()
  return { directory, guard, identities, inspectProcess, open }
}

async function actor(t, directory) {
  const child = fork(new URL('../fixtures/host-ownership-child.mjs', import.meta.url), [directory], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const exited = new Promise(resolve => child.once('exit', resolve))
  const stop = async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited }
  t.after(stop)
  await new Promise((resolve, reject) => {
    child.once('message', message => message.ready ? resolve() : reject(new Error('child not ready')))
    child.once('error', reject)
    child.once('exit', () => reject(new Error(`fixture child exited: ${stderr}`)))
  })
  let nextId = 0
  return { stop, call: async (method, ...args) => {
    const response = once(child, 'message', { signal: AbortSignal.timeout(20000) })
    const id = ++nextId
    child.send({ id, method, args })
    const [message] = await response
    assert.equal(message.id, id)
    if (message.error) throw Object.assign(new Error(message.error), { code: message.error })
    return message.result
  } }
}

test('fresh ownership requires verified commissioning and excludes competing startup and repair', async t => {
  const { directory, guard, inspectProcess, identities, open } = await fixture(t)
  await assert.rejects(guard.reserve('startup'), { code: 'auth/cutover-required' })
  await assert.rejects(guard.commission(), { code: 'auth/cutover-required' })
  await assert.rejects(guard.commission(async () => false), { code: 'auth/cutover-required' })
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  identities.set(100000101, { pid: 100000101, started: 'host-start', bootId: 'boot-1' })
  const lateHost = await open(100000101)
  const launcher = identities.get(process.pid)
  identities.delete(process.pid)
  await assert.rejects(lateHost.claimHost(nonce), { code: 'auth/owner-lost' })
  identities.set(process.pid, launcher)
  const other = await openHostOwnership({ directory }, { inspectProcess })
  await assert.rejects(other.reserve('repair'), { code: 'auth/owner-busy' })
  await assert.rejects(other.reserve('startup'), { code: 'auth/owner-busy' })
  await guard.release(nonce)
  await assert.rejects(lateHost.claimHost(nonce), { code: 'auth/owner-lost' })
  const repair = await other.reserve('repair')
  await other.release(repair)
  await assert.rejects(guard.release(nonce), { code: 'auth/owner-lost' })
})

test('actual Host handoff and consumer enrollment prevent premature release and orphan use', async t => {
  const { guard, identities, open } = await fixture(t)
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  identities.set(100000101, { pid: 100000101, started: 'host-start', bootId: 'boot-1' })
  identities.set(100000102, { pid: 100000102, started: 'consumer-start', bootId: 'boot-1' })
  const host = await open(100000101)
  const consumer = await open(100000102)
  await host.claimHost(nonce)
  await host.assertHost(nonce)
  await assert.rejects(consumer.assertHost(nonce), { code: 'auth/owner-lost' })
  const ticket = await host.reserveConsumer(nonce)
  await assert.rejects(consumer.assertConsumer(nonce, ticket), { code: 'auth/owner-lost' })
  await consumer.claimConsumer(nonce, ticket)
  await consumer.assertConsumer(nonce, ticket)
  await assert.rejects(guard.release(nonce), { code: 'auth/owner-busy' })
  identities.delete(100000101)
  await assert.rejects(consumer.assertConsumer(nonce, ticket), { code: 'auth/owner-lost' })
  await assert.rejects(guard.release(nonce), { code: 'auth/owner-busy' })
  identities.delete(100000102)
  await guard.release(nonce)
  const repair = await guard.reserve('repair')
  await assert.rejects(guard.claimHost(repair), { code: 'auth/owner-lost' })
  await assert.rejects(guard.reserveConsumer(repair), { code: 'auth/owner-lost' })
  await guard.release(repair)
})

test('PID reuse, unknown liveness and launcher loss never authorize stale ownership or repair', async t => {
  const { guard, identities, open, directory } = await fixture(t)
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  const original = { pid: 100000101, started: 'host-start', bootId: 'boot-1' }
  identities.set(original.pid, original)
  identities.set(100000102, { pid: 100000102, started: 'consumer-start', bootId: 'boot-1' })
  const host = await open(original.pid)
  const consumer = await open(100000102)
  await host.claimHost(nonce)
  const ticket = await host.reserveConsumer(nonce)
  await consumer.claimConsumer(nonce, ticket)
  const file = join(directory, '.pshermes-ownership', 'state.json')
  const before = await fs.readFile(file, 'utf8')
  identities.set(original.pid, { ...original, started: 'reused-pid' })
  await assert.rejects(consumer.assertConsumer(nonce, ticket), { code: 'auth/owner-lost' })
  identities.set(original.pid, 'inspection-denied')
  await assert.rejects(consumer.assertConsumer(nonce, ticket), { code: 'auth/owner-unknown' })
  await assert.rejects(guard.release(nonce), { code: 'auth/owner-unknown' })
  identities.set(original.pid, original)
  identities.delete(process.pid)
  await host.assertHost(nonce)
  await consumer.assertConsumer(nonce, ticket)
  await assert.rejects(host.reserve('repair'), { code: 'auth/owner-busy' })
  await assert.rejects(host.release(nonce), { code: 'auth/owner-lost' })
  assert.equal(await fs.readFile(file, 'utf8'), before)
})

test('pending launch, boot change and missing control remain blocked instead of being reclaimed', async t => {
  const { guard, identities, open, directory } = await fixture(t)
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  identities.set(100000101, { pid: 100000101, started: 'host-start', bootId: 'boot-1' })
  const host = await open(100000101)
  await host.claimHost(nonce)
  await host.reserveConsumer(nonce)
  identities.delete(100000101)
  await assert.rejects(guard.release(nonce), { code: 'auth/owner-busy' })
  identities.set(process.pid, { pid: process.pid, started: 'next-boot-launcher', bootId: 'boot-2' })
  const rebooted = await open()
  await assert.rejects(rebooted.reserve('repair'), { code: 'auth/boot-changed' })
  await assert.rejects(rebooted.commission(async () => true), { code: 'auth/boot-changed' })
  const file = join(directory, '.pshermes-ownership', 'state.json')
  await fs.writeFile(file, '{bad control')
  await assert.rejects(rebooted.reserve('startup'), { code: 'auth/store-invalid' })
  await fs.unlink(file)
  await assert.rejects(open(), { code: 'auth/store-invalid' })
  identities.set(process.pid, { pid: process.pid, started: 'missing-boot' })
  await assert.rejects(open(), { code: 'auth/owner-unknown' })
})

test('impossible ownership states and aliased installation roots are refused', async t => {
  const { guard, directory, inspectProcess } = await fixture(t)
  await guard.commission(async () => true)
  await guard.reserve('startup')
  const file = join(directory, '.pshermes-ownership', 'state.json')
  const original = JSON.parse(await fs.readFile(file, 'utf8'))
  for (const state of [
    { ...original, commissioned: false },
    { ...original, owner: { ...original.owner, consumers: [{ ticket: 'pending-without-host', process: null }] } },
  ]) {
    await fs.writeFile(file, JSON.stringify(state))
    await assert.rejects(openHostOwnership({ directory }, { inspectProcess }), { code: 'auth/store-invalid' })
  }
  const alias = `${directory}-alias`
  t.after(() => fs.rm(alias, { recursive: true, force: true }))
  await fs.symlink(directory, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(openHostOwnership({ directory: alias }, { inspectProcess }), { code: 'auth/unsafe-path' })
})

test('failed ownership publication cannot acknowledge a reservation or erase the previous control state', async t => {
  const { guard, directory } = await fixture(t)
  await guard.commission(async () => true)
  const file = join(directory, '.pshermes-ownership', 'state.json')
  const before = await fs.readFile(file, 'utf8')
  const rename = fs.rename
  const mock = t.mock.method(fs, 'rename', async (source, destination) => {
    if (destination === file) throw Object.assign(new Error('fixture rename failure'), { code: 'EACCES' })
    return rename(source, destination)
  })
  await assert.rejects(guard.reserve('startup'), { code: 'auth/store-invalid' })
  assert.equal(await fs.readFile(file, 'utf8'), before)
  assert.deepEqual((await fs.readdir(join(directory, '.pshermes-ownership'))).sort(), ['state.json'])
  mock.mock.restore()
  const nonce = await guard.reserve('repair')
  await guard.release(nonce)
  const invalid = JSON.parse(await fs.readFile(file, 'utf8'))
  await fs.writeFile(file, JSON.stringify({ ...invalid, installation: 'different-installation' }))
  await assert.rejects(guard.reserve('startup'), { code: 'auth/store-invalid' })
})

test('readiness refuses control replacement during process inspection', async t => {
  const { guard, identities, directory, inspectProcess } = await fixture(t)
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  identities.set(100000101, { pid: 100000101, started: 'host-start', bootId: 'boot-1' })
  let replace = false
  const host = await openHostOwnership({ directory }, { processId: 100000101, inspectProcess: async pid => {
    if (replace) {
      replace = false
      const file = join(directory, '.pshermes-ownership', 'state.json')
      const state = JSON.parse(await fs.readFile(file, 'utf8'))
      await fs.writeFile(file, JSON.stringify({ ...state, owner: { ...state.owner, nonce: 'different-owner' } }))
    }
    return inspectProcess(pid)
  } })
  await host.claimHost(nonce)
  replace = true
  await assert.rejects(host.assertHost(nonce), { code: 'auth/store-changed' })
})

test('real separate processes exclude repair and survive launcher loss without permitting orphan use', { timeout: 180000 }, async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'pshermes-ownership-real-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const guard = await openHostOwnership({ directory })
  await guard.commission(async () => true)
  const host = await actor(t, directory)
  const consumer = await actor(t, directory)
  const attempts = await Promise.allSettled([guard.reserve('startup'), host.call('reserve', 'repair')])
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(attempts.find(result => result.status === 'rejected').reason.code, 'auth/owner-busy')
  if (attempts[1].status === 'fulfilled') await host.call('release', attempts[1].value)
  const nonce = attempts[0].status === 'fulfilled' ? attempts[0].value : await guard.reserve('startup')
  await host.call('claimHost', nonce)
  const ticket = await host.call('reserveConsumer', nonce)
  await consumer.call('claimConsumer', nonce, ticket)
  await consumer.call('assertConsumer', nonce, ticket)
  await assert.rejects(guard.release(nonce), { code: 'auth/owner-busy' })
  await host.stop()
  await assert.rejects(consumer.call('assertConsumer', nonce, ticket), { code: 'auth/owner-lost' })
  await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
  await assert.rejects(guard.release(nonce), { code: 'auth/owner-busy' })
  await consumer.stop()
  await guard.release(nonce)
  const repair = await guard.reserve('repair')
  await guard.release(repair)
  const launcher = await actor(t, directory)
  const nextHost = await actor(t, directory)
  const next = await launcher.call('reserve', 'startup')
  await nextHost.call('claimHost', next)
  await launcher.stop()
  await nextHost.call('assertHost', next)
  await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
  await nextHost.stop()
  await assert.rejects(guard.reserve('startup'), { code: 'auth/owner-busy' })
  await assert.rejects(guard.release(next), { code: 'auth/owner-lost' })
})
