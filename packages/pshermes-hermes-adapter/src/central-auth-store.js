import fs from 'node:fs/promises'
import { join, resolve, dirname, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

export const authError = code => Object.assign(new Error(`auth/${code}`), { code: `auth/${code}` })
const run = promisify(execFile)
const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
let sidPromise
const sid = () => sidPromise ??= run(join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { timeout: 5000, windowsHide: true })
  .then(({ stdout }) => { const value = stdout.match(/S-1-[0-9-]+/)?.[0]; if (!value) throw authError('permissions'); return value })
const normalized = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)

async function protect(path, directory) {
  if (process.platform === 'win32') await run(join(system32, 'icacls.exe'),
    [path, '/inheritance:r', '/grant:r', `*${await sid()}:${directory ? '(OI)(CI)' : ''}(F)`], { timeout: 5000, windowsHide: true })
}
async function verify(path) {
  const info = await fs.lstat(path)
  if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())
    || normalized(await fs.realpath(path)) !== normalized(path)) throw authError('unsafe-path')
  if (process.platform !== 'win32') {
    if (info.uid !== process.getuid() || (info.mode & 0o077)) throw authError('permissions')
  } else {
    const user = await sid()
    const script = `$ErrorActionPreference='Stop'; $a=[System.IO.${info.isDirectory() ? 'Directory' : 'File'}]::GetAccessControl('${path.replaceAll("'", "''")}'); `
      + `$r=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])); `
      + `if (!$a.AreAccessRulesProtected -or $a.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne '${user}' -or $r.Count -ne 1) {exit 1}; `
      + `if ($r[0].IdentityReference.Value -ne '${user}' -or $r[0].AccessControlType -ne 'Allow' -or ([int]$r[0].FileSystemRights -band 2032127) -ne 2032127) {exit 2}`
    await run(join(system32, 'WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout: 5000, windowsHide: true })
  }
  return info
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

/** Shared private persistence for credential and lifecycle records; neither caller owns the other's state. */
export async function openProtectedStore(directory, { validate, initialState }) {
  if (!isAbsolute(directory)) throw authError('unsafe-path')
  directory = resolve(directory)
  let mayInitialize = false
  try {
    if (normalized(await fs.realpath(dirname(directory))) !== normalized(dirname(directory))) throw authError('unsafe-path')
    try { await fs.mkdir(directory, { mode: 0o700 }); await protect(directory, true); mayInitialize = true }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    await verify(directory)
  } catch { throw authError('permissions') }
  const file = join(directory, 'state.json')
  async function raw() {
    await verify(directory)
    try {
      const info = await verify(file)
      if (!info.isFile() || info.size > 1024 * 1024) throw authError('store-invalid')
      return await fs.readFile(file, 'utf8')
    } catch (error) { if (error.code === 'ENOENT') return undefined; throw authError('store-invalid') }
  }
  async function lock(name, fn, { signal, wait = true } = {}) {
    const timeout = AbortSignal.timeout(name === 'login' ? 600000 : 12000)
    const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout
    const path = join(directory, `${name}.lock`)
    const nonce = randomUUID()
    for (;;) {
      bounded.throwIfAborted()
      try { await fs.mkdir(path, { mode: 0o700 }); break }
      catch (error) { if (error.code !== 'EEXIST') throw authError('lock-failed'); if (!wait) throw authError('login-busy'); await delay(25, undefined, { signal: bounded }) }
    }
    const marker = join(path, 'owner')
    try {
      await fs.writeFile(marker, nonce, { flag: 'wx', mode: 0o600 })
      const fence = async () => {
        bounded.throwIfAborted()
        if (await fs.readFile(marker, 'utf8').catch(() => '') !== nonce) throw authError('lock-lost')
      }
      const result = await fn(fence)
      await fence()
      return result
    } finally {
      if (await fs.readFile(marker, 'utf8').catch(() => '') === nonce) await fs.rm(path, { recursive: true })
    }
  }
  async function transaction(fn, options) {
    try {
      return await lock('state', async fence => {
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
            await protect(temporary, false)
            await verify(temporary)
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
      }, options)
    } catch (error) { throw error?.code?.startsWith('auth/') ? error : authError('store-invalid') }
  }
  await transaction(() => {})
  return {
    read: options => transaction(tx => structuredClone(tx.state), options),
    transaction,
    withLogin: (fn, { signal } = {}) => lock('login', fn, { signal, wait: false }),
  }
}
