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

test('new consumers retire confirmed exits but retain pending, live and request-owning consumers', async t => {
  const f = await fixture(t)
  await f.guard.commission(async () => true)
  const nonce = await f.guard.reserve('startup')
  const hostIdentity = { pid: 100000101, started: 'host', bootId: 'boot-1' }
  f.identities.set(hostIdentity.pid, hostIdentity)
  const host = await f.open(hostIdentity.pid)
  await host.claimHost(nonce)
  const file = join(f.directory, '.pshermes-ownership', 'state.json')
  const state = JSON.parse(await fs.readFile(file, 'utf8'))
  const dead = Array.from({ length: 1025 }, (_, i) => ({ ticket: `retired-${i}`,
    process: { pid: 100001000 + i, started: 'old', bootId: 'boot-1' } }))
  const live = { ticket: 'live', process: { pid: 100000102, started: 'live', bootId: 'boot-1' } }
  const pending = { ticket: 'pending', process: null }
  const unsettled = { ticket: 'unsettled', process: { pid: 100000103, started: 'exited', bootId: 'boot-1' } }
  f.identities.set(live.process.pid, live.process)
  f.identities.set(dead[0].process.pid, { ...dead[0].process, started: 'reused' })
  state.owner.authentication = { generation: 'generation', registrationId: 'registration' }
  state.owner.consumers = [...dead, live, pending, unsettled]
  state.owner.requests = [{ id: 'request', ticket: unsettled.ticket, process: unsettled.process, phase: 'dispatched' }]
  await fs.writeFile(file, JSON.stringify(state))
  const ticket = await host.reserveConsumer(nonce)
  const after = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.deepEqual(after.owner.consumers, [live, pending, unsettled, { ticket, process: null }])
  assert.deepEqual(after.owner.requests, state.owner.requests)
  await assert.rejects(host.beginRequest(nonce, null, state.owner.authentication), { code: 'auth/request-uncertain' })
  await host.sealHost(nonce)
  await assert.rejects(host.confirmShutdown(nonce), { code: 'auth/owner-busy' })
})

test('consumer retirement refuses uncertain OS inspection without changing ownership', async t => {
  const f = await fixture(t)
  await f.guard.commission(async () => true)
  const nonce = await f.guard.reserve('startup')
  f.identities.set(100000101, { pid: 100000101, started: 'host', bootId: 'boot-1' })
  f.identities.set(100000102, { pid: 100000102, started: 'consumer', bootId: 'boot-1' })
  let uncertain = false
  const host = await openHostOwnership({ directory: f.directory }, { processId: 100000101,
    inspectProcess: pid => {
      if (uncertain && pid === 100000102) throw new Error('OS inspection unavailable')
      return f.inspectProcess(pid)
    } })
  await host.claimHost(nonce)
  const ticket = await host.reserveConsumer(nonce)
  await host.adoptConsumer(nonce, ticket, 100000102)
  const file = join(f.directory, '.pshermes-ownership', 'state.json')
  const before = await fs.readFile(file, 'utf8')
  uncertain = true
  await assert.rejects(host.reserveConsumer(nonce), { code: 'auth/owner-unknown' })
  assert.equal(await fs.readFile(file, 'utf8'), before)
})

test('request helpers retain their own liveness without acquiring another helper reservation', async t => {
  const f = await fixture(t)
  await f.guard.commission(async () => true)
  const nonce = await f.guard.reserve('startup')
  for (const [pid, started] of [[100000101, 'host'], [100000102, 'hermes'], [100000103, 'helper'], [100000104, 'other-helper']]) {
    f.identities.set(pid, { pid, started, bootId: 'boot-1' })
  }
  const host = await f.open(100000101)
  await host.claimHost(nonce)
  const binding = { generation: 'fixture-generation', registrationId: 'fixture-registration' }
  await host.bindAuthentication(nonce, binding)
  const ticket = await host.reserveConsumer(nonce)
  await host.adoptConsumer(nonce, ticket, 100000102)
  const inspectDescendant = async (pid, ancestor) => {
    assert.equal(ancestor.pid, 100000102)
    return f.identities.get(pid)
  }
  const helper = await openHostOwnership({ directory: f.directory }, { processId: 100000102, requestProcessId: 100000103,
    inspectProcess: f.inspectProcess, inspectDescendant })
  const other = await openHostOwnership({ directory: f.directory }, { processId: 100000102, requestProcessId: 100000104,
    inspectProcess: f.inspectProcess, inspectDescendant })
  const id = await helper.beginRequest(nonce, ticket, binding)
  await helper.markRequestDispatched(nonce, ticket, id)
  await assert.rejects(other.finishRequest(nonce, ticket, id), { code: 'auth/request-invalid' })
  f.identities.delete(100000103)
  await assert.rejects(host.beginRequest(nonce, null, binding), { code: 'auth/request-uncertain' })
  await assert.rejects(other.beginRequest(nonce, ticket, binding), { code: 'auth/request-uncertain' })
  await assert.rejects(openHostOwnership({ directory: f.directory }, { processId: 100000102, requestProcessId: 100000104,
    inspectProcess: f.inspectProcess, inspectDescendant: async () => f.identities.get(100000101) }), { code: 'auth/owner-lost' })
})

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

test('release settles a late-exiting consumer inside its bounded window and refuses past it', async t => {
  const { directory, guard, identities, open } = await fixture(t)
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  identities.set(100000201, { pid: 100000201, started: 'host-start', bootId: 'boot-1' })
  identities.set(100000202, { pid: 100000202, started: 'late-consumer', bootId: 'boot-1' })
  const host = await open(100000201)
  const consumer = await open(100000202)
  await host.claimHost(nonce)
  const ticket = await host.reserveConsumer(nonce)
  await host.adoptConsumer(nonce, ticket, 100000202, identities.get(100000202))
  await consumer.assertConsumer(nonce, ticket)
  await host.sealHost(nonce)
  await host.confirmShutdown(nonce)
  // The Host exited and the launcher now owns the proof: it waits for the kill to land.
  const late = setTimeout(() => { identities.delete(100000202); identities.delete(100000201) }, 300)
  t.after(() => clearTimeout(late))
  await guard.release(nonce, { requireShutdown: true, settleMs: 5000 })
  assert.equal(JSON.parse(await fs.readFile(join(directory, '.pshermes-ownership/state.json'), 'utf8')).owner, null)
})

test('release refuses when a consumer outlives the settle window', async t => {
  const { directory, guard, identities, open } = await fixture(t)
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  identities.set(100000301, { pid: 100000301, started: 'host-start', bootId: 'boot-1' })
  identities.set(100000302, { pid: 100000302, started: 'survivor', bootId: 'boot-1' })
  const host = await open(100000301)
  const consumer = await open(100000302)
  await host.claimHost(nonce)
  const ticket = await host.reserveConsumer(nonce)
  await host.adoptConsumer(nonce, ticket, 100000302, identities.get(100000302))
  await consumer.assertConsumer(nonce, ticket)
  await host.sealHost(nonce)
  await host.confirmShutdown(nonce)
  identities.delete(100000301)
  await assert.rejects(guard.release(nonce, { requireShutdown: true, settleMs: 600 }), { code: 'auth/owner-busy' })
  assert.notEqual(JSON.parse(await fs.readFile(join(directory, '.pshermes-ownership/state.json'), 'utf8')).owner, null, 'a survivor must keep the ownership fence')
})

test('Host adopts actual child identity and sealed shutdown releases only after every process exits', async t => {
  const { guard, identities, open } = await fixture(t)
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  identities.set(100000101, { pid: 100000101, started: 'host-start', bootId: 'boot-1' })
  identities.set(100000102, { pid: 100000102, started: 'actual-child-start', bootId: 'boot-1' })
  const host = await open(100000101)
  const consumer = await open(100000102)
  await host.claimHost(nonce)
  const ticket = await host.reserveConsumer(nonce)
  await assert.rejects(host.adoptConsumer(nonce, ticket, 100000102,
    { ...identities.get(100000102), started: 'previous-process' }), { code: 'auth/owner-lost' })
  await host.adoptConsumer(nonce, ticket, 100000102, identities.get(100000102))
  await consumer.assertConsumer(nonce, ticket)
  await assert.rejects(guard.release(nonce, { requireShutdown: true }), { code: 'auth/shutdown-unverified' })
  await host.sealHost(nonce)
  await assert.rejects(host.reserveConsumer(nonce), { code: 'auth/owner-closing' })
  await assert.rejects(consumer.assertConsumer(nonce, ticket), { code: 'auth/owner-closing' })
  await assert.rejects(guard.release(nonce, { requireShutdown: true }), { code: 'auth/shutdown-unverified' })
  // The Host no longer proves consumer exits inside its own budget; the launcher does.
  await host.confirmShutdown(nonce)
  await assert.rejects(guard.release(nonce, { requireShutdown: true }), { code: 'auth/owner-busy' })
  identities.delete(100000102)
  await assert.rejects(guard.release(nonce, { requireShutdown: true }), { code: 'auth/owner-busy' })
  identities.delete(100000101)
  await guard.release(nonce, { requireShutdown: true })
  const repair = await guard.reserve('repair')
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
    { ...original, owner: { ...original.owner, closing: true } },
    { ...original, owner: { ...original.owner, closing: true, drained: true } },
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

test('a dispatched request survives consumer and Host exit and blocks stopped account operations', async t => {
  const { guard, identities, open } = await fixture(t)
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  identities.set(100000101, { pid: 100000101, started: 'host-start', bootId: 'boot-1' })
  identities.set(100000102, { pid: 100000102, started: 'consumer-start', bootId: 'boot-1' })
  const host = await open(100000101)
  const consumer = await open(100000102)
  await host.claimHost(nonce)
  const ticket = await host.reserveConsumer(nonce)
  await consumer.claimConsumer(nonce, ticket)
  const binding = { generation: 'grant-generation-a', registrationId: 'registration-a' }
  await host.bindAuthentication(nonce, binding)
  const request = await consumer.beginRequest(nonce, ticket, binding)
  await consumer.markRequestDispatched(nonce, ticket, request)
  identities.delete(100000102)
  await host.sealHost(nonce)
  await assert.rejects(host.confirmShutdown(nonce), { code: 'auth/owner-busy' })
  identities.delete(100000101)
  await assert.rejects(guard.release(nonce), { code: 'auth/owner-busy' })
  await assert.rejects(guard.reserve('repair'), { code: 'auth/owner-busy' })
})

test('only the bound request owner can settle reservations, including during sealed shutdown', async t => {
  const { guard, identities, open } = await fixture(t)
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  identities.set(100000101, { pid: 100000101, started: 'host-start', bootId: 'boot-1' })
  identities.set(100000102, { pid: 100000102, started: 'consumer-start', bootId: 'boot-1' })
  const host = await open(100000101)
  const consumer = await open(100000102)
  await host.claimHost(nonce)
  const ticket = await host.reserveConsumer(nonce)
  await consumer.claimConsumer(nonce, ticket)
  const binding = { generation: 'grant-generation-a', registrationId: 'registration-a' }
  assert.equal(await host.getAuthentication(nonce, null), null)
  await assert.rejects(consumer.bindAuthentication(nonce, binding), { code: 'auth/owner-lost' })
  await host.bindAuthentication(nonce, binding)
  assert.deepEqual(await host.getAuthentication(nonce, null), binding)
  assert.deepEqual(await consumer.getAuthentication(nonce, ticket), binding)
  await assert.rejects(guard.getAuthentication(nonce, ticket), { code: 'auth/owner-lost' })
  await assert.rejects(consumer.getAuthentication(nonce, 'wrong-ticket'), { code: 'auth/owner-lost' })
  await assert.rejects(host.bindAuthentication(nonce, { ...binding, generation: 'replacement' }), { code: 'auth/adoption-required' })
  await assert.rejects(consumer.beginRequest(nonce, ticket, { ...binding, registrationId: 'wrong-account' }), { code: 'auth/adoption-required' })
  const nativeRequest = await consumer.beginRequest(nonce, ticket, binding)
  const hostRequest = await host.beginRequest(nonce, null, binding)
  await assert.rejects(host.finishRequest(nonce, null, nativeRequest), { code: 'auth/request-invalid' })
  await host.finishRequest(nonce, null, hostRequest)
  await consumer.markRequestDispatched(nonce, ticket, nativeRequest)
  await host.sealHost(nonce)
  await assert.rejects(consumer.getAuthentication(nonce, ticket), { code: 'auth/owner-closing' })
  await assert.rejects(host.confirmShutdown(nonce), { code: 'auth/owner-busy' })
  await consumer.finishRequest(nonce, ticket, nativeRequest)
  identities.delete(100000102)
  await host.confirmShutdown(nonce)
  identities.delete(100000101)
  await guard.release(nonce, { requireShutdown: true })
  const repair = await guard.reserve('repair')
  await guard.release(repair)
})

test('an uncertain provider outcome durably refuses another request and cannot be settled as success', async t => {
  const { guard, identities, open } = await fixture(t)
  await guard.commission(async () => true)
  const nonce = await guard.reserve('startup')
  identities.set(100000101, { pid: 100000101, started: 'host-start', bootId: 'boot-1' })
  const host = await open(100000101)
  await host.claimHost(nonce)
  const binding = { generation: 'grant-generation-a', registrationId: 'registration-a' }
  await host.bindAuthentication(nonce, binding)
  const request = await host.beginRequest(nonce, null, binding)
  const waiting = await host.beginRequest(nonce, null, binding)
  await host.markRequestDispatched(nonce, null, request)
  await host.markRequestUncertain(nonce, null, request)
  await assert.rejects(host.markRequestDispatched(nonce, null, waiting), { code: 'auth/request-uncertain' })
  await host.finishRequest(nonce, null, waiting)
  const reopened = await open(100000101)
  await assert.rejects(reopened.beginRequest(nonce, null, binding), { code: 'auth/request-uncertain' })
  await assert.rejects(reopened.finishRequest(nonce, null, request), { code: 'auth/request-uncertain' })
  await reopened.sealHost(nonce)
  await assert.rejects(reopened.confirmShutdown(nonce), { code: 'auth/owner-busy' })
  identities.delete(100000101)
  await assert.rejects(guard.release(nonce), { code: 'auth/owner-busy' })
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
