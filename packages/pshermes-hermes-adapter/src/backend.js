import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { prepareManagedConsumer } from './host-lifecycle.js'
import { inspectSystemProcess, inspectSystemDescendant, terminateSystemProcessTree } from './process-identity.js'

/** Authenticate the native singleton before attaching; never log its token. */
export async function discoverBackend(environment = process.env) {
  const stateHome = environment.XDG_STATE_HOME
  const root = environment.HERMES_GATEWAY_LOCK_DIR
    ?? join(stateHome && isAbsolute(stateHome) ? stateHome : join(homedir(), '.local', 'state'), 'hermes', 'gateway-locks')
  let record
  try {
    const file = join(root, 'host-serve.json')
    if (process.platform !== 'win32') {
      const [directory, info] = await Promise.all([stat(root), stat(file)])
      if (directory.uid !== process.getuid() || info.uid !== process.getuid() || (directory.mode & 0o022)) {
        throw new Error('Hermes rendezvous is not private to this OS user')
      }
    }
    record = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw new Error('Cannot read Hermes rendezvous', { cause: error })
  }
  if (!Number.isSafeInteger(record.pid) || record.pid <= 0) throw new Error('Invalid Hermes owner PID')
  try { process.kill(record.pid, 0) } catch (error) { if (error.code === 'ESRCH') return; throw error }
  if (record.role !== 'serve' || record.protocolVersion !== 1
    || !Number.isInteger(record.port) || record.port < 1 || record.port > 65535
    || !['127.0.0.1', '::1', '0.0.0.0', '::'].includes(record.host)) {
    throw new Error('Unsupported Hermes rendezvous; refusing another backend')
  }
  const token = (await readFile(join(root, 'host-serve.token'), 'utf8')).replace(/^\uFEFF/, '').trim()
  if (!token || createHash('sha256').update(token).digest('hex').slice(0, 16) !== record.tokenFingerprint) {
    throw new Error('Hermes credential and owner record disagree')
  }
  const host = record.host === '::1' ? '::1' : '127.0.0.1'
  const address = host === '::1' ? `[${host}]` : host
  const response = await fetch(`http://${address}:${record.port}/api/host/identity`, {
    headers: { 'X-Hermes-Token': token, Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  const identity = response.ok ? await response.json() : undefined
  if (identity?.pid !== record.pid || identity?.role !== 'serve') throw new Error('Hermes owner identity was not verified')
  return { host, port: record.port, token, owned: false, stop() {} }
}

async function hostControl(port, token, action) {
  const response = await fetch(`http://127.0.0.1:${port}/api/${action ? 'health/retirement' : 'host/identity'}`, {
    method: action ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(action ? { body: JSON.stringify(action) } : {}), redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  if (!response.ok || !response.body) throw new Error('Hermes control request refused')
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 8192) throw new Error('Hermes control response too large')
      chunks.push(Buffer.from(value))
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch { await reader.cancel().catch(() => {}); throw new Error('Hermes control response invalid') }
  finally { reader.releaseLock() }
}

async function waitForProcessExit(identity) {
  const deadline = performance.now() + 10000
  for (;;) {
    const current = await inspectSystemProcess(identity.pid)
    if (current === null || current.bootId !== identity.bootId || current.started !== identity.started) return
    if (performance.now() >= deadline) throw new Error('Hermes process exit could not be verified')
    await delay(50)
  }
}

/** Start only when no live owner exists. Shutdown stops only our own process. */
export async function startBackend(binary, token, log, environment = {}) {
  const launcher = await prepareManagedConsumer()
  let native
  let child
  try {
    if (launcher && process.platform !== 'win32') throw new Error('Guarded Hermes process ownership is not qualified on this platform')
    const attached = await discoverBackend({ ...process.env, ...environment })
    if (attached) {
      if (launcher) throw new Error('Guarded Hermes cannot attach an unregistered native backend')
      return attached
    }
    native = launcher && await prepareManagedConsumer()
    child = spawn(binary, ['serve', '--host', '127.0.0.1', '--port', '0'], {
      env: { ...process.env, ...environment, HERMES_DASHBOARD_SESSION_TOKEN: token },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    })
  } catch (error) { launcher?.fail(error); native?.fail(error); throw error }
  let exited = false
  let exitResolve
  const whenExited = new Promise(resolve => { exitResolve = resolve })
  child.once('exit', () => { exited = true; exitResolve() })
  child.once('error', () => { if (!child.pid) { exited = true; exitResolve() } })
  let launcherIdentity
  let termination
  const stop = () => {
    if (launcherIdentity) return termination ??= (async () => {
      const native = identity && identity.pid !== launcherIdentity.pid ? identity : undefined
      // The guarded launcher's release proves every process exited; waiting here would
      // exceed the Host's fixed disposal budget and abort the drain it is waiting for.
      await terminateSystemProcessTree(launcherIdentity, native, { background: true })
    })()
    if (exited) return
    if (launcher) {
      child.kill()
      child.stdout.destroy(); child.stderr.destroy()
      return
    }
    if (process.platform === 'win32') {
      const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      killer.on('error', error => log.error('Could not stop owned Hermes backend: %s', error.message))
    } else child.kill()
  }
  let identity
  let port
  let stopping
  const stopAndWait = () => stopping ??= (async () => {
    if (identity) {
      const prepared = await hostControl(port, token, { action: 'prepare' })
      if (prepared?.ok !== true || prepared.idle !== true || typeof prepared.token !== 'string' || !prepared.token || prepared.token.length > 1024) {
        throw new Error('Hermes retirement is busy or unverified')
      }
      const committed = await hostControl(port, token, { action: 'commit', token: prepared.token })
      if (committed?.ok !== true) throw new Error('Hermes retirement was not committed')
    }
    await stop()
    if (launcherIdentity) return
    let timer
    try {
      await Promise.race([whenExited, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Hermes launcher exit could not be verified')), 10000)
      })])
      if (identity) await waitForProcessExit(identity)
    } finally { clearTimeout(timer) }
  })()
  try {
    port = await new Promise((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => { stop(); reject(new Error('Hermes backend readiness timed out')) }, 90_000)
      const scan = chunk => {
        output = (output + chunk.toString('utf8')).slice(-8192)
        const match = /HERMES_BACKEND_READY port=(\d+)/.exec(output)
        if (!match) return
        clearTimeout(timer)
        const value = Number(match[1])
        if (!Number.isInteger(value) || value < 1 || value > 65535) reject(new Error('Invalid Hermes readiness port'))
        else resolve(value)
      }
      child.stdout.on('data', scan); child.stderr.on('data', scan)
      child.on('error', error => { clearTimeout(timer); reject(error) })
      child.on('exit', () => { clearTimeout(timer); reject(new Error('Hermes exited before readiness')) })
    })
    if (launcher) {
      launcherIdentity = await launcher.adopt(child.pid, stopAndWait)
      const actual = await hostControl(port, token)
      if (actual?.ok !== true || actual.protocolVersion !== 1 || actual.role !== 'serve'
        || !Number.isSafeInteger(actual.pid) || actual.pid <= 0) throw new Error('Hermes process identity was not verified')
      const expected = await inspectSystemDescendant(actual.pid, launcherIdentity)
      identity = await native.adopt(actual.pid, stopAndWait, expected)
    }
    return { host: '127.0.0.1', port, token, owned: true, stop, stopAndWait, pid: identity?.pid, exited: () => exited }
  } catch (error) {
    launcher?.fail(error); native?.fail(error)
    try { await stop(); await stopAndWait() }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Hermes admission and child cleanup failed') }
    throw error
  }
}
