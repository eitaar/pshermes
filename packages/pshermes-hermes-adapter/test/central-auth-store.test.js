import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openAuthStore } from '../src/central-auth-store.js'

test('central store creates protected durable identity and never caches malformed state', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = join(root, 'auth')
  const store = await openAuthStore(directory)
  const first = await store.read()
  assert.equal(first.version, 1)
  assert.equal(first.active, null)
  assert.match(first.hostId, /^urn:uuid:/)
  await store.transaction(async tx => { await tx.commit({ ...tx.state, generation: 'next' }) })
  const reopened = await openAuthStore(directory)
  assert.equal((await reopened.read()).generation, 'next')
  assert.equal((await reopened.read()).hostId, first.hostId)
  await fs.writeFile(join(directory, 'state.json'), '{ synthetic-secret')
  await assert.rejects(store.read(), { message: 'auth/store-invalid' })
  await fs.unlink(join(directory, 'state.json'))
  await assert.rejects(store.read(), { message: 'auth/store-invalid' })
})

test('transactions serialize and fence foreign writes and lost ownership', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = join(root, 'auth')
  const store = await openAuthStore(directory)
  await Promise.all([1, 2].map(() => store.transaction(async tx => {
    await tx.commit({ ...tx.state, generation: tx.state.generation + 'x' })
  })))
  assert.match((await store.read()).generation, /xx$/)
  await assert.rejects(store.transaction(async tx => {
    await fs.writeFile(join(directory, 'state.json'), JSON.stringify({ ...tx.state, generation: 'foreign' }))
    await tx.commit({ ...tx.state, generation: 'stale' })
  }), { code: 'auth/store-changed' })
  assert.equal((await store.read()).generation, 'foreign')
  await assert.rejects(store.transaction(async tx => {
    await fs.writeFile(join(directory, 'state.lock', 'owner'), 'foreign-owner')
    await tx.commit({ ...tx.state, generation: 'stale' })
  }), { code: 'auth/lock-lost' })
  assert.equal(await fs.readFile(join(directory, 'state.lock', 'owner'), 'utf8'), 'foreign-owner')
})

test('read-only transaction refuses loss of ownership before returning credentials', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = join(root, 'auth')
  const store = await openAuthStore(directory)
  await assert.rejects(store.transaction(async tx => {
    await fs.writeFile(join(directory, 'state.lock', 'owner'), 'replacement-owner')
    return tx.state
  }), { code: 'auth/lock-lost' })
})

test('unsafe credential permissions and linked secret directories are refused', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = join(root, 'auth')
  const store = await openAuthStore(directory)
  const file = join(directory, 'state.json')
  const before = await fs.readFile(file, 'utf8')
  await fs.symlink(directory, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(openAuthStore(join(root, 'linked')), { code: 'auth/permissions' })
  if (process.platform === 'win32') await promisify(execFile)(join(process.env.SystemRoot, 'System32/icacls.exe'),
    [file, '/grant', '*S-1-1-0:(R)'], { windowsHide: true })
  else await fs.chmod(file, 0o644)
  await assert.rejects(store.read(), { code: 'auth/store-invalid' })
  assert.equal(await fs.readFile(file, 'utf8'), before)
})

test('central reads refuse unsafe directory permissions even when the state file stays private', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = join(root, 'auth')
  const store = await openAuthStore(directory)
  const before = await fs.readFile(join(directory, 'state.json'), 'utf8')
  if (process.platform === 'win32') await promisify(execFile)(join(process.env.SystemRoot, 'System32/icacls.exe'),
    [directory, '/grant', '*S-1-1-0:(R)'], { windowsHide: true })
  else await fs.chmod(directory, 0o755)
  await assert.rejects(store.read())
  assert.equal(await fs.readFile(join(directory, 'state.json'), 'utf8'), before)
})

test('permission changes during a transaction refuse its return without changing stored bytes', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = join(root, 'auth')
  const store = await openAuthStore(directory)
  const file = join(directory, 'state.json')
  const before = await fs.readFile(file, 'utf8')
  await assert.rejects(store.transaction(async tx => {
    if (process.platform === 'win32') await promisify(execFile)(join(process.env.SystemRoot, 'System32/icacls.exe'),
      [file, '/grant', '*S-1-1-0:(R)'], { windowsHide: true })
    else await fs.chmod(file, 0o644)
    return tx.state
  }), { code: 'auth/store-invalid' })
  assert.equal(await fs.readFile(file, 'utf8'), before)
})

test('loss of the transaction permission checker refuses the read and leaves no helper behind', { skip: process.platform !== 'win32' }, async t => {
  const { inspectSystemProcess, inspectSystemDescendant, terminateSystemProcessTree } = await import('../src/process-identity.js')
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const store = await openAuthStore(join(root, 'auth'))
  const expected = await store.read()
  const self = await inspectSystemProcess(process.pid)
  let checkerStopped = false
  const children = async () => {
    const script = `$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${process.pid}' | Where-Object {$_.Name -eq 'powershell.exe' -and $_.ProcessId -ne $PID} | ForEach-Object {$_.ProcessId}) | ConvertTo-Json -Compress`
    const { stdout } = await promisify(execFile)(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 5000, windowsHide: true })
    return stdout.trim() ? [].concat(JSON.parse(stdout)) : []
  }
  await assert.rejects(store.transaction(async tx => {
    const pids = await children()
    assert.equal(pids.length, 1)
    const identity = await inspectSystemDescendant(pids[0], self)
    await terminateSystemProcessTree(identity)
    const remaining = await inspectSystemProcess(identity.pid)
    assert(!remaining || remaining.started !== identity.started || remaining.bootId !== identity.bootId)
    checkerStopped = true
    return tx.state
  }), { code: 'auth/store-invalid' })
  assert.equal(checkerStopped, true)
  assert.deepEqual(await store.read(), expected)
  assert.deepEqual(await children(), [])
})

test('competing login is rejected before callback execution', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const store = await openAuthStore(join(root, 'auth'))
  await store.withLogin(async () => {
    await assert.rejects(store.withLogin(() => assert.fail('competing login ran')), { code: 'auth/login-busy' })
  })
})
