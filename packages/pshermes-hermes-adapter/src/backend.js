import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

/** Authenticate the native singleton before attaching; never log its token. */
export async function discoverBackend() {
  const stateHome = process.env.XDG_STATE_HOME
  const root = process.env.HERMES_GATEWAY_LOCK_DIR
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

/** Start only when no live owner exists. Shutdown stops only our own process. */
export async function startBackend(binary, token, log, environment = {}) {
  const attached = await discoverBackend()
  if (attached) return attached
  const child = spawn(binary, ['serve', '--host', '127.0.0.1', '--port', '0'], {
    env: { ...process.env, ...environment, HERMES_DASHBOARD_SESSION_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  let exited = false
  child.once('exit', () => { exited = true })
  const stop = () => {
    if (exited) return
    if (process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      killer.on('error', error => log.error('Could not stop owned Hermes backend: %s', error.message))
    } else child.kill()
  }
  return new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => { stop(); reject(new Error('Hermes backend readiness timed out')) }, 90_000)
    const scan = chunk => {
      output = (output + chunk.toString('utf8')).slice(-8192)
      const match = /HERMES_BACKEND_READY port=(\d+)/.exec(output)
      if (!match) return
      clearTimeout(timer)
      resolve({ host: '127.0.0.1', port: Number(match[1]), token, owned: true, stop, exited: () => exited })
    }
    child.stdout.on('data', scan)
    child.stderr.on('data', scan)
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('exit', () => { clearTimeout(timer); reject(new Error('Hermes exited before readiness')) })
  })
}
