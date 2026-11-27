/**
 * Host-half test: mounts the real `apply()` against fake Host services and a
 * temporary artifact directory, then archives the way dsh does. Nothing here
 * touches a live profile; run it with the bundled Node:
 *
 *   node --test test/host.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, inject } from '../host.js'

/** One fake Host context carrying only what the archive hook touches. */
function fakeContext({ services = {} } = {}) {
  const state = { emitted: [], logs: [] }
  const ctx = {
    logger: {
      info: (message) => state.logs.push(message),
      warn: (message) => state.logs.push(message),
    },
    effect: (factory) => {
      factory()
      return () => {}
    },
    emit: (event, ...args) => state.emitted.push([event, ...args]),
    get: (name) => services[name],
  }
  apply(ctx)
  return { state }
}

/** Build a temporary Session artifact directory that looks like the real one. */
async function fakeArtifact(sessionId) {
  const root = await mkdtemp(join(tmpdir(), 'dsd-test-'))
  const directory = join(root, '--F-OneDrive-Project_lzc--', sessionId)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'session.v4.jsonl.zstd'), 'log')
  await writeFile(join(directory, 'session.v3.jsonl.zstd'), 'older')
  return { root, directory }
}

/** Host fakes for one Session, with every cleanup step observable. */
function servicesFor({ sessionId, directory }) {
  const calls = { detached: 0, unarchived: 0, unpinned: 0, deleted: [], archived: [] }
  const services = {
    calls,
    sessionPersistence: {
      async stat(id) {
        return id === sessionId ? { header: { id, cwd: 'F:\\OneDrive\\Project_lzc' } } : undefined
      },
      locate() {
        return { kind: 'jsonl', path: join(directory, 'session.v4.jsonl.zstd') }
      },
    },
    storageDomain: {
      get: (name) => (name === 'session_projcache'
        ? { table: () => ({ delete: async (id) => { calls.deleted.push(id); return true } }) }
        : undefined),
    },
    workspaceRegistry: {
      async archiveSession(id, options) { calls.archived.push([id, options]) },
      list: () => [{ detachSession: async () => { calls.detached += 1 } }],
      unarchiveSession: async () => { calls.unarchived += 1 },
      unpinSession: async () => { calls.unpinned += 1 },
    },
  }
  return services
}

test('activation waits for the archive seam it patches', () => {
  assert.deepEqual(inject, ['workspaceRegistry'])
})

test('a managed Pi view without its owner coordinator keeps every artifact', async t => {
  const id = 'session-pshermes-pi-protected'
  const { root, directory } = await fakeArtifact(id)
  t.after(() => rm(root, { recursive: true, force: true }))
  const services = servicesFor({ sessionId: id, directory })
  const { state } = fakeContext({ services })
  await services.workspaceRegistry.archiveSession(id, {})
  assert.deepEqual(services.calls.archived, [[id, {}]], 'dsh still archives')
  await stat(directory)
  assert.equal(services.calls.detached, 0)
  assert.deepEqual(state.emitted, [])
})

test('unsupported Hermes ownership cannot be mistaken for native dsh deletion', async t => {
  const id = 'session-pshermes-hermes-protected'
  const { root, directory } = await fakeArtifact(id)
  t.after(() => rm(root, { recursive: true, force: true }))
  const services = servicesFor({ sessionId: id, directory })
  services.pshermesSessionDeletion = {
    owns: () => false,
    record: () => undefined,
    remove: async () => { throw new Error('the coordinator must not run for another owner') },
  }
  fakeContext({ services })
  await services.workspaceRegistry.archiveSession(id, {})
  await stat(directory)
  assert.equal(services.calls.detached, 0)
})

test('Pi deletion invokes the coordinator before any artifact removal and emits nothing', async t => {
  const id = 'session-pshermes-pi-coordinated'
  const { root, directory } = await fakeArtifact(id)
  t.after(() => rm(root, { recursive: true, force: true }))
  const services = servicesFor({ sessionId: id, directory })
  let coordinated = false
  services.pshermesSessionDeletion = {
    owns: (target) => target === id,
    record: () => undefined,
    async remove(target, removeDisplay) {
      assert.equal(target, id)
      await stat(directory)
      coordinated = true
      return removeDisplay()
    },
  }
  const { state } = fakeContext({ services })
  await services.workspaceRegistry.archiveSession(id, {})
  assert.equal(coordinated, true)
  await assert.rejects(stat(directory), { code: 'ENOENT' })
  assert.equal(services.calls.detached, 1)
  assert.deepEqual(services.calls.deleted, [id])
  assert.deepEqual(state.emitted, [])
})

test('an incomplete display cleanup keeps the transcript and logs the failure', async t => {
  const id = 'session-pshermes-pi-incomplete'
  const { root, directory } = await fakeArtifact(id)
  t.after(() => rm(root, { recursive: true, force: true }))
  const services = servicesFor({ sessionId: id, directory })
  services.storageDomain = undefined
  services.pshermesSessionDeletion = {
    owns: (target) => target === id,
    record: () => undefined,
    remove: async (_target, removeDisplay) => removeDisplay(),
  }
  const { state } = fakeContext({ services })
  await services.workspaceRegistry.archiveSession(id, {})
  await stat(directory)
  assert.match(state.logs.join('\n'), /archived Pi cleanup failed: Pi display cleanup is incomplete/)
})

test('archiving a managed Pi view removes it, while dsh keeps the archive', async () => {
  const removed = []
  const archived = []
  const registry = { archiveSession: async (id, options) => { archived.push([id, options]) } }
  const services = {
    workspaceRegistry: registry,
    sessionPersistence: { stat: async () => ({ header: { id: 'session-pi-1' } }) },
    pshermesSessionDeletion: {
      owns: (id) => id === 'session-pi-1',
      record: () => undefined,
      remove: async (id) => { removed.push(id) },
    },
  }
  fakeContext({ services })
  await registry.archiveSession('session-pi-1', {})
  await registry.archiveSession('session-dsh-1', {})
  assert.deepEqual(archived.map(([id]) => id), ['session-pi-1', 'session-dsh-1'], 'the stock archive still runs')
  assert.deepEqual(removed, ['session-pi-1'], 'only the managed Pi view is deleted')
})
