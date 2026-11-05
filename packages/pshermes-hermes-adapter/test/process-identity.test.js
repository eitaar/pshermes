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
