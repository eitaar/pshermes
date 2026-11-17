import { queuedMappings } from '../fixtures/queued-mappings.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { createPiRuntime } from '../src/pi-runtime.js'
import { connectPi } from '../src/pi-rpc.js'
import { mkdtemp, writeFile, readFile, access, rm, rename, mkdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPiDeletion } from '../src/pi-deletion.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pshermes-delete-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const id = 'session-pshermes-pi-delete'
  const nativeFile = join(root, 'native.jsonl')
  const displayFile = join(root, 'display.jsonl')
  const header = { id, cwd: root, agentPreset: 'pshermes-pi-owned' }
  await writeFile(nativeFile, JSON.stringify({ type: 'session', version: 3, id: 'native-1', cwd: root }) + '\n')
  await writeFile(displayFile, 'display history')
  const sessions = new Map([[id, { storedId: 'native-1', fingerprint: 'verified', pending: false, sessionFile: nativeFile }]])
  const views = new Map([[id, { cwd: root }]])
  const intents = new Map()
  const calls = []
  const mappings = queuedMappings({
    get: id => sessions.get(id), entries: () => [...sessions], views: () => [...views],
    put: async (id, row) => sessions.set(id, row), rememberView: async (id, row) => views.set(id, row),
    deletion: id => intents.get(id), deletions: () => [...intents],
    beginDeletion: async (id, row) => { intents.set(id, structuredClone(row)); calls.push('intent') },
    forget: async id => { sessions.delete(id); views.delete(id); calls.push('mapping') },
    finishDeletion: async id => { intents.delete(id); calls.push('finish') },
  })
  const handle = { agent: { status: 'idle' }, prepareDeletion: async () => { calls.push('exit') }, dispose: async () => { calls.push('dispose') } }
  const handles = new Map([[id, handle]])
  const ctx = {
    workspaceRegistry: { archivedSessionIds: [id] },
    sessionPersistence: { stat: async () => ({ header }), list: async () => [{ header }],
      open: async () => ({ close: async () => { calls.push('unlock') } }) },
    waterfall: async () => [],
    emit: (event, target) => { assert.equal(event, 'api-session/removed'); assert.equal(target, id); calls.push('removed') },
  }
  const service = () => createPiDeletion(ctx, { mappings, handles,
    release: async () => { calls.push('release') }, changes: { forget: async () => { calls.push('evidence') } } })
  const removeDisplay = async () => {
    await assert.rejects(access(nativeFile), { code: 'ENOENT' })
    assert.ok(intents.has(id), 'intent survives until both histories are gone')
    await rm(displayFile)
    calls.push('display')
    return { sessionId: id, removed: true, warnings: [] }
  }
  return { root, id, header, nativeFile, displayFile, sessions, views, intents, calls, mappings, handles, handle, ctx, service, removeDisplay }
}

test('Pi deletion confirms exit, deletes only the mapped native file, then removes display, evidence and mapping', async t => {
  const h = await fixture(t)
  const other = join(h.root, 'other.jsonl')
  await writeFile(other, 'unrelated history')
  assert.equal((await h.service().remove(h.id, h.removeDisplay)).removed, true)
  assert.deepEqual(h.calls, ['exit', 'intent', 'dispose', 'release', 'display', 'unlock', 'evidence', 'mapping', 'finish', 'removed'])
  await assert.rejects(access(h.nativeFile), { code: 'ENOENT' })
  await assert.rejects(access(h.displayFile), { code: 'ENOENT' })
  assert.equal(await readFile(other, 'utf8'), 'unrelated history')
  assert.equal(h.sessions.size + h.views.size + h.intents.size, 0)
})

for (const reason of ['unarchived', 'pending', 'running', 'shared', 'shared-path', 'wrong-header', 'wrong-version', 'child', 'native-child', 'unverified-path']) {
  test(`Pi deletion refuses ${reason} before deleting either history`, async t => {
    const h = await fixture(t)
    if (reason === 'unarchived') h.ctx.workspaceRegistry.archivedSessionIds = []
    if (reason === 'pending') h.sessions.get(h.id).pending = true
    if (reason === 'running') h.handle.agent.status = 'running'
    if (reason === 'shared') h.sessions.set('another-view', { ...h.sessions.get(h.id) })
    if (reason === 'shared-path') h.sessions.set('another-view', { ...h.sessions.get(h.id), storedId: 'other-id' })
    if (reason === 'wrong-header') await writeFile(h.nativeFile, JSON.stringify({ type: 'session', version: 3, id: 'another-native', cwd: h.root }) + '\n')
    if (reason === 'wrong-version') await writeFile(h.nativeFile, JSON.stringify({ type: 'session', version: 99, id: 'native-1', cwd: h.root }) + '\n')
    if (reason === 'child') h.ctx.sessionPersistence.list = async () => [{ header: { id: 'child', parentSession: h.id } }]
    if (reason === 'native-child') { await mkdir(h.nativeFile.slice(0, -6)); await writeFile(join(h.nativeFile.slice(0, -6), 'run'), 'child') }
    if (reason === 'unverified-path') delete h.sessions.get(h.id).sessionFile
    await assert.rejects(h.service().remove(h.id, h.removeDisplay))
    await access(h.nativeFile); await access(h.displayFile)
    assert.deepEqual(h.calls, [])
  })
}

test('a native history reached through a junction is refused without following it for deletion', async t => {
  const h = await fixture(t)
  const target = join(h.root, 'target')
  const link = join(h.root, 'link')
  await mkdir(target)
  await rename(h.nativeFile, join(target, 'native.jsonl'))
  await symlink(target, link, 'junction')
  h.sessions.get(h.id).sessionFile = join(link, 'native.jsonl')
  await assert.rejects(h.service().remove(h.id, h.removeDisplay), /canonical/)
  await access(join(target, 'native.jsonl')); await access(h.displayFile)
  assert.deepEqual(h.calls, [])
})

test('native child data appearing during shutdown prevents parent removal', async t => {
  const h = await fixture(t)
  h.handle.prepareDeletion = async () => {
    await mkdir(h.nativeFile.slice(0, -6))
    await writeFile(join(h.nativeFile.slice(0, -6), 'worker'), 'still active or unknown')
  }
  await assert.rejects(h.service().remove(h.id, h.removeDisplay), /subagent/)
  await access(h.nativeFile); await access(h.displayFile)
  assert.ok(h.intents.has(h.id))
})

test('a failed exit confirmation keeps both histories without admitting filesystem deletion', async t => {
  const h = await fixture(t)
  h.handle.prepareDeletion = async () => { throw new Error('child did not exit') }
  await assert.rejects(h.service().remove(h.id, h.removeDisplay), /did not exit/)
  await access(h.nativeFile); await access(h.displayFile)
  assert.equal(h.intents.has(h.id), false)
  h.handle.prepareDeletion = async () => {}
  await h.service().remove(h.id, h.removeDisplay)
  assert.equal(h.intents.size, 0)
})

test('real Pi RPC exits before its mapped transcript is deleted without replacing the native session', {
  skip: !process.env.PSHERMES_PI_CLI, timeout: 60000,
}, async t => {
  const h = await fixture(t)
  await writeFile(h.nativeFile, JSON.stringify({ type: 'session', version: 3, id: 'native-1', cwd: h.root, timestamp: new Date().toISOString() }) + '\n')
  h.sessions.get(h.id).fingerprint = ''
  let client
  let child
  const requests = []
  const runtime = createPiRuntime({ sessions: { get: () => ({ header: h.header }) }, sessionQuery: { readSession: async () => ({ events: [] }) } }, {
    sessionId: h.id, modelRoute: { model: 'gpt-4o', provider: 'openai', reasoningEffort: 'off' },
    efforts: ['off'],
  }, { mappings: h.mappings, async startPi({ onExit }) {
    child = spawn(process.execPath, [process.env.PSHERMES_PI_CLI, '--mode', 'rpc', '--session', h.nativeFile,
      '--provider', 'openai', '--model', 'gpt-4o', '--no-extensions', '--no-skills', '--no-prompt-templates'], {
      cwd: h.root, env: { ...process.env, PI_CODING_AGENT_DIR: join(h.root, 'agent'), PI_CODING_AGENT_SESSION_DIR: h.root },
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    })
    client = connectPi(child, { onExit, timeoutMs: 30000 })
    const request = client.request.bind(client)
    client.request = (method, args) => { requests.push(method); return request(method, args) }
    return client
  } }, () => {})
  try {
    await runtime.start()
    assert.equal(h.sessions.get(h.id).sessionFile, h.nativeFile)
    h.handle.prepareDeletion = () => runtime.prepareDeletion()
    h.handle.dispose = () => runtime.dispose()
    await h.service().remove(h.id, async () => {
      assert.ok(child.exitCode !== null || child.signalCode !== null, 'process exit, not merely logical RPC closure')
      return h.removeDisplay()
    })
    assert.equal(requests.includes('prompt'), false)
    assert.equal(requests.includes('new_session'), false)
    await assert.rejects(access(h.nativeFile), { code: 'ENOENT' })
  } finally {
    runtime.dispose()
    if (client) await client.closeAndWait()
  }
})

test('the runtime is reserved before a journal write can suspend and admit new input', async t => {
  const h = await fixture(t)
  const write = h.mappings.beginDeletion
  h.mappings.beginDeletion = async (...args) => {
    assert.ok(h.calls.includes('exit'), 'reserve and retire the runtime before an asynchronous storage write')
    await write(...args)
  }
  await h.service().remove(h.id, h.removeDisplay)
})

test('a new coordinator resumes an intent after native deletion without accepting a replacement file', async t => {
  const h = await fixture(t)
  await assert.rejects(h.service().remove(h.id, async () => { throw new Error('display storage unavailable') }), /display storage/)
  await assert.rejects(access(h.nativeFile), { code: 'ENOENT' })
  await access(h.displayFile)
  assert.ok(h.intents.has(h.id)); assert.ok(h.sessions.has(h.id))
  await writeFile(h.nativeFile, JSON.stringify({ type: 'session', version: 3, id: 'native-1', cwd: h.root }) + '\n')
  // Keep the old inode allocated so the replacement cannot inherit it.
  const replacement = h.nativeFile + '.replacement'
  await rename(h.nativeFile, replacement)
  await writeFile(h.nativeFile, await readFile(replacement))
  await assert.rejects(h.service().remove(h.id, h.removeDisplay), /replaced/)
  await access(h.nativeFile); await access(h.displayFile)
  await rm(h.nativeFile)
  await h.service().remove(h.id, h.removeDisplay)
  assert.equal(h.intents.size, 0)
})

test('a crash after display removal still leaves a retryable intent and never restores the view', async t => {
  const h = await fixture(t)
  const forget = h.mappings.forget
  h.mappings.forget = async () => { throw new Error('mapping storage failed') }
  await assert.rejects(h.service().remove(h.id, h.removeDisplay), /mapping storage/)
  assert.ok(h.service().record(h.id))
  h.ctx.sessionPersistence.stat = async () => undefined
  h.ctx.workspaceRegistry.archivedSessionIds = []
  h.mappings.forget = forget
  await h.service().remove(h.id, async () => ({ removed: true, warnings: [] }))
  assert.equal(h.intents.size, 0)
})

test('a view without a recorded path still deletes the single transcript named after its native session', async t => {
  const h = await fixture(t)
  const sessionsRoot = join(h.root, 'pi-sessions')
  const workspace = join(sessionsRoot, '--workspace--')
  await mkdir(workspace, { recursive: true })
  const discovered = join(workspace, `2026-10-29T00-00-00-000Z_native-1.jsonl`)
  await rename(h.nativeFile, discovered)
  h.sessions.set(h.id, { storedId: 'native-1', fingerprint: 'verified', pending: false })
  const previous = process.env.PI_CODING_AGENT_SESSION_DIR
  process.env.PI_CODING_AGENT_SESSION_DIR = sessionsRoot
  t.after(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR
    else process.env.PI_CODING_AGENT_SESSION_DIR = previous })
  assert.equal((await h.service().remove(h.id, async () => {
    await assert.rejects(access(discovered), { code: 'ENOENT' })
    await rm(h.displayFile)
    return { sessionId: h.id, removed: true, warnings: [] }
  })).removed, true)
  await assert.rejects(access(discovered), { code: 'ENOENT' })
})

test('an unrecorded path with no unique transcript is refused instead of guessing', async t => {
  const h = await fixture(t)
  const sessionsRoot = join(h.root, 'pi-sessions')
  await mkdir(join(sessionsRoot, '--workspace--'), { recursive: true })
  h.sessions.set(h.id, { storedId: 'native-1', fingerprint: 'verified', pending: false })
  const previous = process.env.PI_CODING_AGENT_SESSION_DIR
  process.env.PI_CODING_AGENT_SESSION_DIR = sessionsRoot
  t.after(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR
    else process.env.PI_CODING_AGENT_SESSION_DIR = previous })
  await assert.rejects(h.service().remove(h.id, h.removeDisplay), /verify its native history path/)
  await access(h.nativeFile)
  await access(h.displayFile)
})
