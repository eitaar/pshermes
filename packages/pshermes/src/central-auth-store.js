import fs from 'node:fs/promises'
import { join, resolve, dirname, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const authError = code => Object.assign(new Error(code === 'account-changed'
  ? 'The signed-in account changed. Start an explicit new session to continue.' : `auth/${code}`), { code: `auth/${code}` })
const normalized = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
const stateAdmissions = new Map()

function admitState(directory, signal, wait) {
  signal.throwIfAborted()
  const key = normalized(directory)
  let queue = stateAdmissions.get(key)
  if (queue && !wait) throw authError('login-busy')
  if (!queue) stateAdmissions.set(key, queue = new Set())
  return new Promise((resolve, reject) => {
    const enter = () => {
      signal.removeEventListener('abort', abort)
      resolve(() => {
        queue.delete(enter)
        if (queue.size) queue.values().next().value()
        else stateAdmissions.delete(key)
      })
    }
    const abort = () => { queue.delete(enter); reject(signal.reason) }
    queue.add(enter)
    if (queue.size === 1) enter()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

/** A lock whose recorded holder is gone was left by a crash; only that lock is stale. */
async function staleLock(path) {
  const marker = join(path, 'owner')
  const raw = await fs.readFile(marker, 'utf8').catch(() => undefined)
  if (raw === undefined) return false
  const pid = Number(raw.split(String.fromCharCode(10))[1])
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return false }
  catch (error) { if (error.code !== 'ESRCH') return false }
  // Two processes can read the same dead holder. Renaming the directory is the claim:
  // only one move of a given path can succeed, and the loser finds nothing to take, so
  // a fresh lock acquired by the winner is never the one removed.
  const claim = `${path}.stale-${process.pid}-${Date.now()}`
  try { await fs.rename(path, claim) }
  catch { return false }
  await fs.rm(claim, { recursive: true, force: true })
  return true
}

async function verify(paths) {
  const entries = []
  let failure
  for (const path of paths) {
    try {
      const info = await fs.lstat(path)
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())
        || normalized(await fs.realpath(path)) !== normalized(path)) throw authError('unsafe-path')
      // Owner-only is the whole protection. Windows reports a synthetic mode, so the
      // check applies where POSIX bits are real; there the directory is the user's own.
      if (process.platform !== 'win32' && (info.uid !== process.getuid() || (info.mode & 0o077))) throw authError('permissions')
      entries.push({ path, info })
    } catch (error) { failure = error; break }
  }
  if (failure) throw failure
  return entries.at(-1).info
}
function validateAuthState(state) {
  if (!state || Object.keys(state).sort().join() !== 'active,generation,hostId,registrations,version'
    || state.version !== 1 || typeof state.generation !== 'string' || !state.generation
    || !/^urn:uuid:[0-9a-f-]{36}$/.test(state.hostId) || (state.active !== null && typeof state.active !== 'string')
    || !state.registrations || Array.isArray(state.registrations) || typeof state.registrations !== 'object'
    || Object.keys(state.registrations).some(key => !/^[0-9a-f-]{36}$/.test(key))
    || (state.active !== null && !Object.hasOwn(state.registrations, state.active))) throw authError('store-invalid')
  return state
}

/** Private central store. Locks never expire or steal ownership; crash recovery is explicit. */
export function openAuthStore(directory) {
  return openProtectedStore(directory, { validate: validateAuthState,
    initialState: () => ({ version: 1, hostId: `urn:uuid:${randomUUID()}`, generation: randomUUID(), active: null, registrations: {} }) })
}

/** Preflight only: never initialize directories, acquire locks or modify credentials. */
export async function readAuthSnapshot(directory) {
  if (!isAbsolute(directory)) throw authError('unsafe-path')
  const file = join(directory, 'state.json')
  try {
    {
      const raw = async () => {
        for (const name of ['state.lock', 'login.lock']) {
          try { await fs.lstat(join(directory, name)) }
          catch (error) { if (error.code === 'ENOENT') continue; throw error }
          throw authError('owner-busy')
        }
        const info = await verify([directory, file])
        if (!info.isFile() || info.size > 1024 * 1024) throw authError('store-invalid')
        return fs.readFile(file, 'utf8')
      }
      const before = await raw()
      const state = validateAuthState(JSON.parse(before))
      if (await raw() !== before) throw authError('store-changed')
      return state
    }
  } catch (error) { throw typeof error?.code === 'string' && error.code.startsWith('auth/') ? error : authError('store-invalid') }
}

/** Shared private persistence for credential and lifecycle records; neither caller owns the other's state. */
export async function openProtectedStore(directory, { validate, initialState }) {
  if (!isAbsolute(directory)) throw authError('unsafe-path')
  directory = resolve(directory)
  let mayInitialize = false
  try {
    if (normalized(await fs.realpath(dirname(directory))) !== normalized(dirname(directory))) throw authError('unsafe-path')
    try { await fs.mkdir(directory, { mode: 0o700 }); mayInitialize = true }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    await verify([directory])
  } catch { throw authError('permissions') }
  const file = join(directory, 'state.json')
  async function raw() {
    try {
      const info = await verify([directory, file])
      if (!info.isFile() || info.size > 1024 * 1024) throw authError('store-invalid')
      return await fs.readFile(file, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT' && error.path === file) return undefined
      // Keep a dead permission helper distinguishable so the caller can replace it.
      if (/permission inspection/i.test(String(error?.message ?? ''))) throw error
      throw authError('store-invalid')
    }
  }
  async function lock(name, fn, { signal, wait = true } = {}) {
    const timeout = AbortSignal.timeout(name === 'login' ? 600000 : 12000)
    const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout
    // Login callbacks enter state transactions; their separate nonwaiting lock must not queue here.
    const release = name === 'state' ? await admitState(directory, bounded, wait) : undefined
    try { return await lockFile(name, fn, bounded, wait) }
    finally { release?.() }
  }
  async function lockFile(name, fn, bounded, wait) {
    const path = join(directory, `${name}.lock`)
    const nonce = randomUUID()
    for (;;) {
      bounded.throwIfAborted()
      try { await fs.mkdir(path, { mode: 0o700 }); break }
      catch (error) {
        if (error.code !== 'EEXIST') throw authError('lock-failed')
        // A lock left by a killed process cannot be released by its owner. The marker
        // records the holder, so a lock whose holder is gone is stale and may be taken.
        if (await staleLock(path)) continue
        if (!wait) throw authError('login-busy')
        await delay(25, undefined, { signal: bounded })
      }
    }
    const marker = join(path, 'owner')
    try {
      await fs.writeFile(marker, `${nonce}${String.fromCharCode(10)}${process.pid}`, { flag: 'wx', mode: 0o600 })
      const fence = async () => {
        bounded.throwIfAborted()
        if ((await fs.readFile(marker, 'utf8').catch(() => '')).split(String.fromCharCode(10))[0] !== nonce) throw authError('lock-lost')
      }
      const result = await fn(fence)
      await fence()
      return result
    } finally {
      if ((await fs.readFile(marker, 'utf8').catch(() => '')).split(String.fromCharCode(10))[0] === nonce) await fs.rm(path, { recursive: true })
    }
  }
  async function transaction(fn, options) {
    try {
      return await lock('state', fence => (async () => {
        let before = await raw()
        if (before === undefined && !mayInitialize) throw authError('store-invalid')
        const initial = before === undefined
          ? initialState()
          : validate(JSON.parse(before))
        const tx = { state: structuredClone(initial), commit: async next => {
          validate(next)
          const content = JSON.stringify(next)
          if (Buffer.byteLength(content) > 1024 * 1024) throw authError('store-invalid')
          const temporary = join(directory, `.auth-${randomUUID()}.tmp`)
          const handle = await fs.open(temporary, 'wx', 0o600)
          try {
            await verify([temporary])
            await handle.writeFile(content)
            await handle.sync()
            await handle.close()
            await fence()
            if (await raw() !== before) throw authError('store-changed')
            await fence()
            await fs.rename(temporary, file)
            before = content
            mayInitialize = false
            tx.state = structuredClone(next)
          } finally { await handle.close().catch(() => {}); await fs.rm(temporary, { force: true }) }
        } }
        if (before === undefined) await tx.commit(initial)
        const result = await fn(tx)
        if (await raw() !== before) throw authError('store-changed')
        return result
      })(), options)
    } catch (error) { throw typeof error?.code === 'string' && error.code.startsWith('auth/') ? error : authError('store-invalid') }
  }
  await transaction(() => {})
  return {
    read: options => transaction(tx => structuredClone(tx.state), options),
    transaction,
    withLogin: (fn, { signal } = {}) => lock('login', fn, { signal, wait: false }),
  }
}
