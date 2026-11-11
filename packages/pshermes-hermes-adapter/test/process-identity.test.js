import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import * as processIdentity from '../src/process-identity.js'

test('Windows process inspection supports histories exceeding one batch', { skip: process.platform !== 'win32' }, async () => {
  const absent = Array.from({ length: 1025 }, (_, i) => 100000000 + i)
  const snapshot = await processIdentity.inspectSystemProcesses([...absent, process.pid])
  assert.equal(snapshot.size, absent.length + 1)
  for (const pid of absent) assert.equal(snapshot.get(pid), null)
  assert.deepEqual(snapshot.get(process.pid), await processIdentity.inspectSystemProcess(process.pid))
})

const keepAlive = () => spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })

/** Launcher whose adopted descendant outlives it: taskkill /T on the launcher can no longer reach it. */
const launcherWithOrphan = async t => {
  const script = `const {spawn}=require('node:child_process');`
    + `const g=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true,windowsHide:true});`
    + `process.stdout.write(String(g.pid));g.unref();setInterval(()=>{},1000)`
  const parent = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] })
  const [chunk] = await once(parent.stdout, 'data')
  const orphanPid = Number(chunk.toString().trim())
  assert(Number.isSafeInteger(orphanPid) && orphanPid > 0)
  const teardown = async () => {
    for (const pid of [parent.pid, orphanPid]) {
      try { process.kill(pid) } catch {}
    }
  }
  t.after(teardown)
  const identity = await processIdentity.inspectSystemProcess(parent.pid)
  const orphan = await processIdentity.inspectSystemProcess(orphanPid)
  return { parent, identity, orphan }
}

test('Windows tree termination confirms an adopted descendant after its launcher has exited', { skip: process.platform !== 'win32' }, async t => {
  const { parent, identity, orphan } = await launcherWithOrphan(t)
  const exited = once(parent, 'exit')
  process.kill(parent.pid)
  await exited
  assert.equal(await processIdentity.inspectSystemProcess(parent.pid), null)
  assert.deepEqual(await processIdentity.inspectSystemProcess(orphan.pid), orphan)
  await processIdentity.terminateSystemProcessTree(identity, orphan)
  assert.equal(await processIdentity.inspectSystemProcess(orphan.pid), null)
})

test('Windows tree termination stops both supplied identities in one guarded call', { skip: process.platform !== 'win32' }, async t => {
  const { parent, identity, orphan } = await launcherWithOrphan(t)
  assert.deepEqual(await processIdentity.inspectSystemProcess(orphan.pid), orphan)
  const exited = once(parent, 'exit')
  await processIdentity.terminateSystemProcessTree(identity, orphan)
  await exited
  assert.equal(await processIdentity.inspectSystemProcess(parent.pid), null)
  assert.equal(await processIdentity.inspectSystemProcess(orphan.pid), null)
})

test('Windows tree termination refuses an unusable descendant before stopping anything', { skip: process.platform !== 'win32' }, async t => {
  const parent = keepAlive()
  const parentExited = once(parent, 'exit')
  const survivor = keepAlive()
  const survivorExited = once(survivor, 'exit')
  t.after(async () => {
    for (const child of [parent, survivor]) if (child.exitCode === null && child.signalCode === null) child.kill()
    await Promise.all([parentExited, survivorExited])
  })
  const identity = await processIdentity.inspectSystemProcess(parent.pid)
  const survivorIdentity = await processIdentity.inspectSystemProcess(survivor.pid)
  const self = await processIdentity.inspectSystemProcess(process.pid)
  for (const descendant of [{ ...survivorIdentity, pid: identity.pid }, { pid: 0 }, self, { ...survivorIdentity, started: 'x' }]) {
    await assert.rejects(processIdentity.terminateSystemProcessTree(identity, descendant), { code: 'auth/owner-unknown' })
    assert.deepEqual(await processIdentity.inspectSystemProcess(parent.pid), identity, 'a refused descendant leaves the launcher alive')
  }
  await processIdentity.terminateSystemProcessTree(identity, { ...survivorIdentity, started: '1' })
  assert.equal(await processIdentity.inspectSystemProcess(parent.pid), null)
  assert.deepEqual(await processIdentity.inspectSystemProcess(survivor.pid), survivorIdentity, 'a stale descendant identity is never terminated')
  const other = keepAlive()
  const otherExited = once(other, 'exit')
  t.after(async () => { if (other.exitCode === null && other.signalCode === null) other.kill(); await otherExited })
  const otherIdentity = await processIdentity.inspectSystemProcess(other.pid)
  await processIdentity.terminateSystemProcessTree(otherIdentity, { ...survivorIdentity, bootId: '1' })
  assert.equal(await processIdentity.inspectSystemProcess(other.pid), null)
  assert.deepEqual(await processIdentity.inspectSystemProcess(survivor.pid), survivorIdentity, 'a descendant from another boot is never terminated')
})

test('Windows tree termination stops the whole tree and leaves unrelated processes alone', { skip: process.platform !== 'win32' }, async t => {
  const script = `const {spawn}=require('node:child_process');`
    + `const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});`
    + `process.stdout.write(String(c.pid));setInterval(()=>{},1000)`
  const parent = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] })
  const [chunk] = await once(parent.stdout, 'data')
  const childPid = Number(chunk.toString().trim())
  const unrelated = keepAlive()
  const parentExited = once(parent, 'exit')
  const unrelatedExited = once(unrelated, 'exit')
  t.after(async () => {
    for (const pid of [parent.pid, childPid]) { try { process.kill(pid) } catch {} }
    if (unrelated.exitCode === null && unrelated.signalCode === null) unrelated.kill()
    await unrelatedExited
  })
  const identity = await processIdentity.inspectSystemProcess(parent.pid)
  const child = await processIdentity.inspectSystemProcess(childPid)
  const unrelatedIdentity = await processIdentity.inspectSystemProcess(unrelated.pid)
  assert(child)
  const started = Date.now()
  await processIdentity.terminateSystemProcessTree(identity)
  const elapsed = Date.now() - started
  await parentExited
  assert.equal(await processIdentity.inspectSystemProcess(parent.pid), null)
  assert.equal(await processIdentity.inspectSystemProcess(childPid), null, 'the descendant tree must die with its root')
  assert.deepEqual(await processIdentity.inspectSystemProcess(unrelated.pid), unrelatedIdentity, 'an unrelated process must survive')
  assert(elapsed < 5000, `termination must stay inside the budget (${elapsed}ms)`)
})

test('Windows background termination returns after dispatch and the whole tree still dies', { skip: process.platform !== 'win32' }, async t => {
  const { parent, identity, orphan } = await launcherWithOrphan(t)
  const parentExited = once(parent, 'exit')
  const started = Date.now()
  await processIdentity.terminateSystemProcessTree(identity, orphan, { background: true })
  const dispatchMs = Date.now() - started
  assert(dispatchMs < 3000, `dispatch must not wait for the tree (${dispatchMs}ms)`)
  await parentExited
  const deadline = Date.now() + 15000
  for (;;) {
    if (await processIdentity.inspectSystemProcess(orphan.pid) === null) break
    assert(Date.now() < deadline, 'the adopted descendant must still be terminated')
    await new Promise(resolve => setTimeout(resolve, 200))
  }
})

test('Windows tree termination holds the exact process identity and refuses a reused PID', { skip: process.platform !== 'win32' }, async t => {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
  const exited = once(child, 'exit')
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited })
  const before = await processIdentity.inspectSystemProcesses([child.pid, process.pid])
  const identity = await processIdentity.inspectSystemProcess(child.pid)
  assert(identity)
  assert.deepEqual(before.get(child.pid), identity)
  assert.equal(before.get(process.pid).pid, process.pid)
  await assert.rejects(processIdentity.inspectSystemProcesses([child.pid, -1]), { code: 'auth/owner-unknown' })
  assert.deepEqual(await processIdentity.inspectSystemDescendant(child.pid, identity), identity)
  await assert.rejects(processIdentity.inspectSystemDescendant(process.pid, identity), { code: 'auth/owner-unknown' })
  await assert.rejects(processIdentity.inspectSystemDescendant(child.pid, { ...identity, started: '1' }), { code: 'auth/owner-unknown' })
  await processIdentity.terminateSystemProcessTree({ ...identity, started: '1' })
  assert.deepEqual(await processIdentity.inspectSystemProcess(child.pid), identity)
  await processIdentity.terminateSystemProcessTree(identity)
  await exited
  assert.equal(await processIdentity.inspectSystemProcess(child.pid), null)
  const after = await processIdentity.inspectSystemProcesses([child.pid, process.pid])
  assert.equal(after.get(child.pid), null)
  assert.equal(after.get(process.pid).pid, process.pid)
  assert.deepEqual(before.get(child.pid), identity, 'later probes cannot mutate an earlier snapshot')
})
