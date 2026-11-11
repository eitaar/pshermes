import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { publishModelConfiguration } from '../src/model-configuration.js'

export const generation = '11111111-1111-4111-8111-111111111111'
const run = promisify(execFile)
let sid
const failure = code => Object.assign(new Error(code), { code })

async function windowsSid() {
  if (!sid) {
    const { stdout } = await run(join(process.env.SystemRoot, 'System32/whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 5000 })
    sid = stdout.match(/S-1-[0-9-]+/)?.[0]
    assert(sid, 'fixture current user SID must resolve')
  }
  return sid
}

export async function verifyPrivate(file) {
  const info = await fs.lstat(file)
  assert(!info.isSymbolicLink() && (info.isFile() || info.isDirectory()))
  assert.equal(await fs.realpath(dirname(file)), resolve(dirname(file)))
  if (process.platform !== 'win32') {
    assert.equal(info.uid, process.getuid())
    assert.equal(info.mode & 0o077, 0)
    return
  }
  const user = await windowsSid()
  const script = `$ErrorActionPreference='Stop'; $a=[System.IO.${info.isDirectory() ? 'Directory' : 'File'}]::GetAccessControl('${file.replaceAll("'", "''")}'); `
    + `$r=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])); `
    + `if (!$a.AreAccessRulesProtected -or $a.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne '${user}' -or $r.Count -ne 1) {exit 1}; `
    + `if ($r[0].IdentityReference.Value -ne '${user}' -or $r[0].AccessControlType -ne 'Allow' -or ([int]$r[0].FileSystemRights -band 2032127) -ne 2032127) {exit 2}`
  await run(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 5000 })
}

export async function preparePrivateDirectory(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  if (process.platform === 'win32') {
    const user = await windowsSid()
    await run(join(process.env.SystemRoot, 'System32/icacls.exe'),
      [directory, '/inheritance:r', '/grant:r', `*${user}:(OI)(CI)(F)`], { windowsHide: true, timeout: 5000 })
  }
  await verifyPrivate(directory)
}

/** Test-only use of the existing private/atomic writer; no model preparation. */
export async function publishFixture(file, content, audit = [], point = 'none', beforeRename) {
  await verifyPrivate(dirname(file))
  let before
  try { await verifyPrivate(file); before = await fs.readFile(file, 'utf8') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (before === content) return
  const open = fs.open
  const rename = fs.rename
  fs.rename = async (...args) => {
    if (args[1] === file) await beforeRename?.()
    if (point === 'rename' && args[1] === file) {
      audit.at(-1).injected = point
      throw failure('fixture/injected-rename')
    }
    return rename(...args)
  }
  fs.open = async (...args) => {
    const handle = await open(...args)
    if (args[1] === 'wx') {
      const write = handle.writeFile.bind(handle)
      const sync = handle.sync.bind(handle)
      let observation
      handle.writeFile = async (...values) => {
        await verifyPrivate(args[0])
        const wasEmpty = (await fs.lstat(args[0])).size === 0
        assert(wasEmpty, 'protect staging before any secret bytes')
        observation = { protectedBeforeWrite: true, wasEmpty, wroteBytes: false }
        audit.push(observation)
        if (point === 'permission' || point === 'write') {
          observation.injected = point
          throw failure('fixture/injected-' + point)
        }
        const result = await write(...values)
        observation.wroteBytes = true
        return result
      }
      handle.sync = async () => {
        if (point === 'sync') { observation.injected = point; throw failure('fixture/injected-sync') }
        return sync()
      }
    }
    return handle
  }
  syncBuiltinESMExports()
  try { await publishModelConfiguration({ inputs: [], writes: [{ file, before, content }] }) }
  finally { fs.open = open; fs.rename = rename; syncBuiltinESMExports() }
}

export async function readFixtureState(directory) {
  const file = join(directory, 'oauth.json')
  await verifyPrivate(file)
  assert((await fs.lstat(file)).size <= 65536)
  let state
  try { state = JSON.parse(await fs.readFile(file, 'utf8')) }
  catch { throw failure('fixture/state-invalid') }
  assert.deepEqual(Object.keys(state).sort(), ['attempt', 'credential', 'generation', 'version'])
  assert.equal(state.version, 1)
  assert.match(state.generation, /^[0-9a-f-]{36}$/)
  assert.deepEqual(Object.keys(state.credential).sort(), ['accessToken', 'epoch', 'expiresAt', 'refreshToken'])
  assert.match(state.credential.accessToken, /^fixture-siwc-central-access-[0-9]+$/)
  assert.match(state.credential.refreshToken, /^fixture-siwc-central-refresh-[0-9]+$/)
  assert(Number.isSafeInteger(state.credential.expiresAt) && Number.isSafeInteger(state.credential.epoch))
  if (state.attempt !== null) {
    assert.deepEqual(Object.keys(state.attempt).sort(), ['generation', 'id', 'startedAt'])
    assert.equal(state.attempt.generation, state.generation)
    assert.match(state.attempt.id, /^[0-9a-f-]{36}$/)
    assert(Number.isSafeInteger(state.attempt.startedAt))
  }
  return state
}

async function pause(type) {
  await new Promise(resolve => {
    const resume = message => { if (message.type === 'continue') { process.off('message', resume); resolve() } }
    process.on('message', resume)
    process.send({ type })
  })
}

async function resolveFixture(directory, snapshot, now, audit, fault = 'none') {
  const root = dirname(directory)
  assert(basename(root).startsWith('pshermes-siwc-publication-'))
  assert.equal(dirname(dirname(snapshot)), root)
  assert.equal(basename(snapshot), 'siwc-access.json')
  await verifyPrivate(directory)
  const lock = join(directory, 'refresh.lock')
  const nonce = randomUUID()
  const owner = join(lock, 'owner.json')
  const started = Date.now()
  let announced = false
  while (true) {
    try { await fs.mkdir(lock, { mode: 0o700 }); break }
    catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (!announced) { process.send({ type: 'contended' }); announced = true }
      if (Date.now() - started > 15000) throw failure('fixture/lock-timeout')
      await delay(20)
    }
  }
  await fs.writeFile(owner, nonce, { flag: 'wx', mode: 0o600 })
  const owns = async () => { try { return await fs.readFile(owner, 'utf8') === nonce } catch { return false } }
  try {
    let state = await readFixtureState(directory)
    if (state.generation !== generation) throw failure('fixture/adoption-required')
    if (state.attempt) throw failure('fixture/refresh-uncertain')
    const priorSnapshot = fault === 'snapshot-stale' ? await fs.readFile(snapshot, 'utf8') : undefined
    const fence = async () => {
      if (!await owns()) throw failure('fixture/lock-lost')
      const latest = await readFixtureState(directory)
      if (latest.generation !== generation || latest.attempt?.id !== state.attempt?.id) throw failure('fixture/adoption-required')
    }
    const commit = async next => {
      await fence()
      const point = fault.startsWith('store-') && next.attempt === null ? fault.slice(6) : 'none'
      await publishFixture(join(directory, 'oauth.json'), JSON.stringify(next), audit, point, async () => {
        if (fault.endsWith('-at-rename') && next.attempt === null) await pause('before-rename')
        await fence()
      })
      state = next
    }
    if (state.credential.expiresAt - now <= 300000) {
      await commit({ ...state, attempt: { id: randomUUID(), generation, startedAt: now } })
      const log = await fs.open(join(directory, 'refresh.jsonl'), 'a')
      try {
        await log.writeFile(JSON.stringify({ pid: process.pid, inputHash: createHash('sha256').update(state.credential.refreshToken).digest('hex') }) + '\n')
        await log.sync()
      } finally { await log.close() }
      await pause('refresh-started')
      if (fault === 'unknown') throw Object.assign(new Error('untrusted provider body ' + state.credential.refreshToken), { code: 'fixture/refresh-uncertain' })
      const epoch = state.credential.epoch + 1
      await commit({ ...state, attempt: null, credential: {
        accessToken: fault === 'retained-access' ? state.credential.accessToken : 'fixture-siwc-central-access-' + epoch,
        refreshToken: fault === 'retained-refresh' ? state.credential.refreshToken : 'fixture-siwc-central-refresh-' + epoch,
        epoch, expiresAt: fault === 'wrong-expiry' ? now + 1200000 : now + 600000 } })
    }
    if (!await owns()) throw failure('fixture/lock-lost')
    const current = await readFixtureState(directory)
    if (current.generation !== generation || current.attempt || current.credential.epoch !== state.credential.epoch) throw failure('fixture/adoption-required')
    const { accessToken: apiKey, epoch, expiresAt } = current.credential
    const point = fault.startsWith('snapshot-') ? fault.slice(9) : 'none'
    await publishFixture(snapshot, JSON.stringify({ version: 1, generation, apiKey, epoch, expiresAt }), audit, point, fence)
    if (fault === 'snapshot-stale' || fault === 'snapshot-extra') {
      const corrupted = priorSnapshot ?? JSON.stringify({ version: 1, generation, apiKey, epoch, expiresAt, unexpected: true })
      await publishFixture(snapshot, corrupted, audit)
      audit.at(-1).injected = fault
    }
    await fence()
    return { generation, epoch, expiresAt }
  } finally { if (await owns()) await fs.rm(lock, { recursive: true }) }
}

if (process.argv[2] === '--resolve') {
  const audit = []
  try {
    const result = await resolveFixture(process.argv[3], process.argv[4], Number(process.argv[5]), audit, process.argv[6])
    process.send({ type: 'result', ok: true, result, audit }, () => process.disconnect())
  } catch (error) {
    const code = /^fixture\/[a-z-]+$/.test(error.code) ? error.code : 'fixture/publication-failed'
    process.send({ type: 'result', ok: false, code, audit }, () => process.disconnect())
  }
}
