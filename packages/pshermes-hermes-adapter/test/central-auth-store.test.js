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

test('same-directory transactions admit an earlier waiter before a later filesystem contender', { timeout: 60000 }, async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = join(root, 'auth')
  const store = await openAuthStore(directory)
  const reopened = await openAuthStore(process.platform === 'win32' ? directory.toUpperCase() : directory + '/.')
  const held = Promise.withResolvers(), release = Promise.withResolvers(), retry = Promise.withResolvers()
  const first = store.transaction(async () => { held.resolve(); await release.promise })
  await held.promise
  const mkdir = fs.mkdir
  let holding = true
  // Pause a contender's filesystem attempt while A owns the lock, not its local admission.
  t.mock.method(fs, 'mkdir', async (...args) => {
    if (args[0].toLowerCase() === join(directory, 'state.lock').toLowerCase() && holding) await retry.promise
    return mkdir(...args)
  })
  const order = [], enteredB = Promise.withResolvers(), enteredC = Promise.withResolvers()
  const pending = [first]
  try {
    const second = reopened.transaction(() => { order.push('B'); enteredB.resolve() })
    pending.push(second)
    holding = false
    release.resolve()
    await first
    const third = store.transaction(() => { order.push('C'); enteredC.resolve() })
    pending.push(third)
    await Promise.race([enteredB.promise, enteredC.promise])
    retry.resolve()
    await Promise.all([second, third])
    assert.deepEqual(order, ['B', 'C'])
  } finally {
    holding = false
    release.resolve()
    retry.resolve()
    await Promise.allSettled(pending)
  }
})

test('canceled waiters and failed predecessors release admission without blocking other stores', { timeout: 60000 }, async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const store = await openAuthStore(join(root, 'auth'))
  const other = await openAuthStore(join(root, 'other'))
  const held = Promise.withResolvers(), release = Promise.withResolvers()
  const first = store.transaction(async () => { held.resolve(); await release.promise; throw new Error('predecessor failed') })
  const failed = assert.rejects(first, { code: 'auth/store-invalid' })
  const pending = [failed]
  try {
    await held.promise
    const controller = new AbortController()
    const canceled = assert.rejects(store.transaction(() => assert.fail('canceled waiter ran'), { signal: controller.signal }), { code: 'auth/store-invalid' })
    const third = store.transaction(() => 'next')
    pending.push(canceled, third)
    await assert.rejects(store.transaction(() => assert.fail('nonwaiting contender ran'), { wait: false }), { code: 'auth/login-busy' })
    controller.abort()
    await canceled
    assert.equal(await other.transaction(() => 'independent'), 'independent')
    release.resolve()
    await failed
    assert.equal(await third, 'next')
    assert.equal(await store.transaction(() => 'reused'), 'reused')
  } finally {
    release.resolve()
    await Promise.allSettled(pending)
  }
})

test('the original state deadline starts before admission and expires while queued', { timeout: 60000 }, async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const store = await openAuthStore(join(root, 'auth'))
  const held = Promise.withResolvers(), release = Promise.withResolvers()
  const first = store.transaction(async () => { held.resolve(); await release.promise })
  await held.promise
  const deadline = new AbortController()
  const timeout = t.mock.method(AbortSignal, 'timeout', milliseconds => {
    assert.equal(milliseconds, 12000)
    return deadline.signal
  })
  const pending = [first]
  try {
    const expired = assert.rejects(store.transaction(() => assert.fail('expired waiter ran')), { code: 'auth/store-invalid' })
    pending.push(expired)
    assert.equal(timeout.mock.callCount(), 1)
    deadline.abort(new DOMException('deadline', 'TimeoutError'))
    await expired
    timeout.mock.restore()
    const next = store.transaction(() => 'next')
    pending.push(next)
    release.resolve()
    await first
    assert.equal(await next, 'next')
  } finally {
    timeout.mock.restore()
    release.resolve()
    await Promise.allSettled(pending)
  }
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

test('a lock is reclaimed only when its recorded holder is gone', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = join(root, 'auth')
  const store = await openAuthStore(directory)
  const lockPath = join(directory, 'login.lock')
  await fs.mkdir(lockPath, { mode: 0o700 })
  // A live holder keeps its lock.
  await fs.writeFile(join(lockPath, 'owner'), `held${String.fromCharCode(10)}${process.pid}`, { mode: 0o600 })
  await assert.rejects(store.withLogin(() => assert.fail('a live holder was evicted')), { code: 'auth/login-busy' })
  // A holder that no longer exists cannot release its lock, so the next login takes it.
  await fs.writeFile(join(lockPath, 'owner'), `dead${String.fromCharCode(10)}${2 ** 22 + 7}`, { mode: 0o600 })
  let ran = false
  await store.withLogin(async () => { ran = true })
  assert.equal(ran, true)
  assert.equal(await fs.readdir(directory).then(names => names.some(name => name.includes('.stale-'))), false)
})

test('competing login is rejected before callback execution', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-auth-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const store = await openAuthStore(join(root, 'auth'))
  await store.withLogin(async () => {
    await assert.rejects(store.withLogin(() => assert.fail('competing login ran')), { code: 'auth/login-busy' })
    await store.transaction(tx => tx.commit({ ...tx.state, generation: 'nested-login' }))
    assert.equal((await store.read()).generation, 'nested-login')
  })
})
