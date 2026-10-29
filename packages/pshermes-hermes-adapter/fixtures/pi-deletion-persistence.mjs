import assert from 'node:assert/strict'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { hostModule } from '../src/host-modules.js'
import { openMappings } from '../src/mapping.js'
import { openChangeStore } from '../src/pi-changes-store.js'
import { createPiDeletion } from '../src/pi-deletion.js'
import { apply as installDelete } from '../../better-dsh-session-deletetool/host.js'

const [rootArg, mode] = process.argv.slice(2)
const root = resolve(rootArg)
process.argv[1] = process.env.PSHERMES_DSH_ENTRY
const { Context } = await hostModule('@deepseek-ai/cordis')
const { Session } = await hostModule('@deepseek-ai/dsh-session')
const persistence = await hostModule('@deepseek-ai/dsh-session-persistence-jsonl')
const { JsonStorageBackend } = await hostModule('@deepseek-ai/dsh-storage-json')
const { DomainFacility } = await hostModule('@deepseek-ai/dsh-storage-domain')
const host = new Context()
const fiber = host.plugin(persistence, { root: join(root, 'display'), compression: 'zstd' })
await fiber.await()
const backend = new JsonStorageBackend(join(root, 'index'))
const facility = new DomainFacility({ storage: { backend: { get: () => backend } }, emit() {},
  logger: { warn: console.error, error: console.error } }, { backend: 'json' })
const mappings = await openMappings({ storageDomain: facility }, 'pi')
const changes = await openChangeStore({ storageDomain: facility })
const id = 'session-pshermes-pi-deletion-fixture'
const nativeFile = join(root, 'native.jsonl')
await mkdir(root, { recursive: true })
let publication
if (mode === 'seed') {
  const session = Session.create(id, [], { version: 4, isSeeded: false, id, cwd: root,
    createdAt: Date.now(), agentPreset: 'pshermes-pi-owned' })
  publication = await host.sessionPersistence.create(session.header)
  await publication.append(session.snapshotEvents())
  await publication.flush()
  await writeFile(nativeFile, JSON.stringify({ type: 'session', version: 3, id: 'native-fixed', cwd: root }) + '\n')
  await writeFile(join(root, 'unrelated.txt'), 'keep me')
  await mappings.put(id, { storedId: 'native-fixed', fingerprint: 'fixture', pending: false, sessionFile: nativeFile })
  await mappings.rememberView(id, { cwd: root })
  await changes.putTurn(id, 1, { summary: { turn: 1, cwd: root, files: [], total: 0, added: 0, deleted: 0 }, diffs: [] })
} else if (await host.sessionPersistence.stat(id)) publication = await host.sessionPersistence.open(id, 'write')

const routes = new Map()
const events = []
const registry = {
  archivedSessionIds: mode === 'finish' ? [] : [id],
  list: () => [{ id: 'scratch', path: root, title: 'scratch', sessionIds: [id], detachSession: async () => {} }],
  async unarchiveSession() {}, async unpinSession() {},
}
let failEvidence = mode === 'seed'
const services = { sessionPersistence: host.sessionPersistence, workspaceRegistry: registry, storageDomain: facility,
  sessions: { get: () => undefined }, agents: { get: () => undefined }, subagents: { listDescendants: async () => [] },
  sessionQuery: {
    listSessions: () => host.sessionPersistence.list(),
    readTitleSnapshots: async ids => ids.map(id => ({ status: 'fulfilled', value: { session: { id } } })),
    observeSession: async id => ({ header: { id }, projections: { values: { subagentCatalog: [] } }, [Symbol.dispose]() {} }),
  },
}
const ctx = { get: key => services[key], sessionPersistence: host.sessionPersistence, workspaceRegistry: registry,
  waterfall: async () => [], emit: (...event) => events.push(event), effect: setup => setup(),
  connection: { fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } } },
}
services.pshermesSessionDeletion = createPiDeletion(ctx, { mappings, handles: new Map(),
  release: async () => { await publication?.close(); publication = undefined },
  changes: { async forget(id) { if (failEvidence) { failEvidence = false; throw new Error('injected evidence failure') } await changes.forget(id) } },
})
installDelete(ctx)
const route = routes.get('/api/better-dsh-session-deletetool/delete')
const response = await route.fetch(new Request('http://127.0.0.1/api/better-dsh-session-deletetool/delete', {
  method: 'POST', headers: { 'content-type': 'application/json', host: '127.0.0.1' },
  body: JSON.stringify({ sessionId: id, descendants: [] }),
}))
const result = await response.json()
if (mode === 'seed') {
  assert.equal(response.status, 500, JSON.stringify(result))
  assert.match(result.message, /injected evidence failure/)
  assert.ok(mappings.deletion(id))
  assert.equal(await host.sessionPersistence.stat(id), undefined)
  await assert.rejects(access(nativeFile), { code: 'ENOENT' })
  assert.ok(changes.readTurn(id, 1))
  const catalog = await routes.get('/api/better-dsh-session-deletetool/catalog').fetch(new Request('http://127.0.0.1/api/better-dsh-session-deletetool/catalog', { headers: { host: '127.0.0.1' } }))
  assert.equal(catalog.status, 200)
  assert.ok((await catalog.json()).workspaces.some(workspace => workspace.sessions.some(row => row.id === id)), 'pending deletion stays visible for retry in the bulk catalog')
} else {
  assert.equal(response.status, 200, JSON.stringify(result))
  assert.equal(mappings.get(id), undefined)
  assert.deepEqual(mappings.views(), [])
  assert.equal(mappings.deletion(id), undefined)
  assert.equal(changes.readTurn(id, 1), undefined)
  assert.equal(await host.sessionPersistence.stat(id), undefined)
  assert.deepEqual(events, [['api-session/removed', id]])
}
assert.equal(await readFile(join(root, 'unrelated.txt'), 'utf8'), 'keep me')
await publication?.close()
await changes.close(); await mappings.close(); await backend.close(); await fiber.dispose()
console.log(JSON.stringify({ mode, status: response.status, unrelatedPreserved: true }))
