import { spawn } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { authError } from './central-auth-store.js'

// Pshermes-owned Pi children load this observer beside the owner's extensions;
// it only records standard write/edit results and never runs or gates a tool.
const CHANGE_EXTENSION = fileURLToPath(new URL('./pi-change-extension.js', import.meta.url))
const AUTH_EXTENSION = fileURLToPath(new URL('./pi-auth-extension.js', import.meta.url))
// Reports the system prompt Pi actually renders. Pi's RPC surface has no command
// for it, so Trajectory would otherwise describe Pi's request as an approximation.
const CONTEXT_EXTENSION = fileURLToPath(new URL('./pi-context-extension.js', import.meta.url))

/** Strict LF-framed native Pi RPC. Never launch the blocking pi.cmd wrapper. */
export async function startPi({ cwd, sessionId, sessionFile, modelRoute, onUI, onExit, onContext, cliPath, managedRoot, environment = {}, agentDir, centralAuthentication = false, localModels = false }) {
  if (centralAuthentication && (!agentDir || modelRoute.provider !== 'openai')) throw new Error('Managed ChatGPT requires its dedicated Pi configuration and OpenAI route')
  const root = managedRoot ?? process.env.PI_MANAGED_INSTALL_ROOT ?? join(homedir(), '.pi', 'agent', 'install')
  // A configured cliPath or managedRoot can point at a release the user's Pi has
  // already pruned. Pi prunes superseded releases, so an exact version cannot be a
  // contract: pick the first configured or default install whose current-version is
  // 1.4.0 or newer and whose CLI exists, then let the RPC handshake verify it.
  const cli = await resolvePiCli({ cliPath, roots: [root, process.env.PI_MANAGED_INSTALL_ROOT, join(homedir(), '.pi', 'agent', 'install')] })
  const args = piChildArgs({ cli, sessionId, sessionFile, modelRoute, centralAuthentication, localModels })
  const childEnv = { ...process.env, ...environment, ...(agentDir ? { PI_CODING_AGENT_DIR: agentDir } : {}), PI_MANAGED_INSTALL_ROOT: root }
  for (const key of Object.keys(childEnv)) {
    // Never let the launching Pi session's identity leak into a managed child: its own
    // PI_SESSION_FILE/PI_PROVIDER/PI_MODEL would point the child at another conversation.
    if ((centralAuthentication && /^(OPENAI_|CHATGPT_|CODEX_)/i.test(key))
      || (/^PI_/i.test(key) && !['PI_CODING_AGENT_DIR', 'PI_MANAGED_INSTALL_ROOT'].includes(key))) delete childEnv[key]
  }
  let child
  try {
    // Both observers report over the child's IPC channel, so it is always open.
    child = spawn(process.execPath, args, { cwd, windowsHide: true, env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'] })
  } catch (error) { throw error }
  // A Pi child that dies before the handshake keeps its only explanation on stderr,
  // which used to be discarded. Keep a bounded, redacted tail for the refusal.
  let stderrTail = ''
  child.stderr.on('data', chunk => { stderrTail = (stderrTail + chunk).slice(-4000) })
  const client = connectPi(child, { onUI, onExit, onContext })
  try {
    const ready = centralAuthentication ? waitForAuthentication(child, modelRoute, () => stderrTail) : Promise.resolve()
    await ready
    return client
  } catch (error) {
    try { await client.closeAndWait() }
    catch (cleanup) {
      throw Object.assign(new AggregateError([error, cleanup], 'Pi admission and child cleanup failed'), {
        code: 'pi/cleanup-unconfirmed', confirmStopped: () => client.closeAndWait(),
      })
    }
    throw error
  }
}

const piCliIn = (root, version) => join(root, 'releases', version, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')

/**
 * The argv for one pshermes-owned Pi child.
 *
 * A managed child loads only the extensions named after `--no-extensions`, so every
 * pshermes observer must be named there as well. Naming one before that flag silently
 * disables it, which is how the context report first went missing.
 *
 * @returns argv including the resolved CLI path.
 */
export function piChildArgs({ cli, sessionId, sessionFile, modelRoute, centralAuthentication = false, localModels = false }) {
  const observers = ['--extension', CHANGE_EXTENSION, '--extension', CONTEXT_EXTENSION]
  if (localModels) observers.push('--extension', fileURLToPath(new URL('./pi-local-models.js', import.meta.url)))
  return [cli, '--mode', 'rpc', ...(sessionFile ? ['--session', sessionFile] : ['--session-id', sessionId]),
    ...(centralAuthentication ? ['--no-extensions', '--no-mcp', ...observers, '--extension', AUTH_EXTENSION] : observers),
    '--provider', modelRoute.provider, '--model', modelRoute.model]
}

/** Semver triple compare: 1.3.10 is older than 1.4.0, which digit concatenation gets wrong. */
export function atLeastVersion(version, minimum) {
  const [a, b] = [version.split('.').map(Number), minimum.split('.').map(Number)]
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}

/** The first configured or default install holding a usable (>= 1.4.0) Pi CLI. */
export async function resolvePiCli({ cliPath, roots }) {
  const isFile = async path => { try { await access(path); return true } catch { return false } }
  if (cliPath && await isFile(cliPath)) return cliPath
  for (const root of roots) {
    if (!root) continue
    try {
      const version = (await readFile(join(root, 'current-version'), 'utf8')).trim()
      if (!/^\d+\.\d+\.\d+$/.test(version) || !atLeastVersion(version, '1.4.0')) continue
      const cli = piCliIn(root, version)
      if (await isFile(cli)) return cli
    } catch { /* an unusable root is simply not a candidate */ }
  }
  throw new Error('Pi adapter requires an installed Pi RPC release of 1.4.0 or newer')
}

function waitForAuthentication(child, route, stderrTail = () => '') {
  return new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer)
      child.off('message', message)
      child.off('exit', exited)
      child.off('error', exited)
      if (error) reject(error)
      else resolve()
    }
    const died = () => {
      const lines = stderrTail().split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      const crash = lines.find(line => /^(?:Uncaught\s+)?(?:[A-Z]\w*Error|Error)\b/.test(line)) ?? lines.find(line => /^ERR_/.test(line)) ?? lines.at(-1) ?? ''
      return crash.slice(0, 600).replace(/(token|key|secret)=\S+/gi, '$1=redacted')
    }
    const exited = (reason = '') => {
      const detail = (/^[a-z-]{1,40}$/.test(reason) ? reason : '') || died()
      finish(new Error(`Managed Pi authentication was not activated${detail ? `: ${detail}` : ''}`))
    }
    const message = value => {
      if (value?.type === 'pshermes/consumer-ready') return
      if (value?.type === 'pshermes/siwc-failed' && value.pid === child.pid) {
        if (value.reason === 'account-changed') return finish(authError('account-changed'))
        return exited(/^[a-z-]{1,40}$/.test(value.reason ?? '') ? value.reason : 'refused')
      }
      if (value?.type !== 'pshermes/siwc-ready' || value.pid !== child.pid || value.provider !== route.provider
        || value.model !== route.model || Object.keys(value).sort().join(',') !== 'model,pid,provider,type') return exited()
      finish()
    }
    const timer = setTimeout(exited, 90000)
    child.on('message', message)
    child.once('exit', exited)
    child.once('error', exited)
  })
}

export function connectPi(child, { onUI = () => {}, onExit = () => {}, onContext = () => {}, timeoutMs = 90_000 } = {}) {
  const pending = new Map()
  const listeners = new Set()
  let fragments = []
  let closed = false
  let closing = false
  let didExit = false
  let resolveExit
  const exited = new Promise(resolve => { resolveExit = resolve })
  child.once('exit', () => { didExit = true; resolveExit() })
  let writes = Promise.resolve()
  const fail = error => {
    if (closed) return
    closed = true
    fragments = []
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error) }
    pending.clear()
    onExit(error)
  }
  const send = record => {
    const line = JSON.stringify(record) + '\n'
    const written = writes.then(() => new Promise((resolve, reject) => {
      if (closed) { reject(new Error('Pi RPC is closed')); return }
      child.stdin.write(line, error => error ? reject(error) : resolve())
    }))
    writes = written.catch(fail)
    return written
  }
  child.stdin.on('error', fail)
  child.on('error', fail)
  // The context observer reports over IPC; a report is optional evidence, never a gate.
  child.on('message', message => {
    if (message?.type === 'pshermes/pi-context') onContext(message)
    if (message?.type !== 'pshermes/pi-models') return
    const request = pending.get(message.id)
    if (request?.type !== message.type) return
    pending.delete(message.id)
    clearTimeout(request.timer)
    if (Array.isArray(message.models) && message.models.every(row => typeof row === 'string' || (typeof row?.id === 'string' && Array.isArray(row.levels)
      && row.levels.every(level => ['minimal','low','medium','high','xhigh','max'].includes(level))))) request.resolve(message.models)
    else request.reject(new Error('Pi local catalog unavailable'))
  })
  child.on('exit', () => fail(new Error('Pi process exited; outcome may be unknown, no resend')))
  // Drain without logging: extension/provider diagnostics can contain secrets.
  child.stderr.resume()
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', data => {
    if (closed) return
    try {
      let start = 0
      let newline
      // Native history may be large; join each LF record once, not once per chunk.
      while ((newline = data.indexOf('\n', start)) !== -1) {
        fragments.push(data.slice(start, newline))
        const line = fragments.join('').replace(/\r$/, '')
        fragments = []
        start = newline + 1
        if (!line) continue
        const record = JSON.parse(line)
        if (record.type === 'response') {
          const request = pending.get(record.id)
          if (!request || request.type === 'pshermes/pi-models') continue
          pending.delete(record.id)
          clearTimeout(request.timer)
          if (record.success) request.resolve(record.data)
          else request.reject(new Error(record.error ?? 'Pi command failed'))
        } else if (record.type === 'extension_ui_request') {
          onUI(record)
        } else for (const listener of [...listeners]) listener(record)
      }
      if (start < data.length) fragments.push(data.slice(start))
    } catch (error) { fail(error); child.kill() }
  })
  return {
    get closed() { return closed },
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    respond: response => send({ ...response, type: 'extension_ui_response' }),
    request(type, args = {}) {
      if (closed) return Promise.reject(new Error('Pi RPC is closed'))
      const id = randomUUID()
      return new Promise((resolve, reject) => {
        // Extension commands acknowledge prompt only after their work/questions finish.
        const timer = type === 'prompt' ? undefined : setTimeout(() => {
          pending.delete(id)
          reject(new Error(`Pi ${type} timed out; no automatic retry`))
        }, type === 'pshermes/pi-models' ? Math.min(timeoutMs, 16_000) : timeoutMs)
        pending.set(id, { type, resolve, reject, timer })
        const failed = error => {
          if (error) { clearTimeout(timer); pending.delete(id); reject(error) }
        }
        const record = { ...args, id, type }
        if (type === 'pshermes/pi-models') child.send(record, failed)
        else void send(record).catch(failed)
      })
    },
    close() {
      if (closing || didExit) return
      closing = true
      fail(new Error('Pi adapter closed'))
      child.stdin.end()
      const timer = setTimeout(() => child.kill(), 2000)
      timer.unref?.()
      child.once('exit', () => clearTimeout(timer))
    },
    async closeAndWait(timeoutMs = 5000) {
      this.close()
      let timer
      try {
        await Promise.race([exited, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Pi child exit could not be confirmed; history retained')), timeoutMs)
        })])
      } finally { clearTimeout(timer) }
    },
  }
}
