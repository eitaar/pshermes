import assert from 'node:assert/strict'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { hostModule } from '../src/host-modules.js'
import { openMappings } from '../src/mapping.js'
import { createPiDeletion } from '../src/pi-deletion.js'
import { apply as installDelete } from '../../pshermes-session-deletion/host.js'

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
} else if (await host.sessionPersistence.stat(id)) publication = await host.sessionPersistence.open(id, 'write')

const routes = new Map()
const events = []
const registry = {
  archivedSessionIds: mode === 'finish' ? [] : [id],
  list: () => [{ id: 'scratch', path: root, title: 'scratch', sessionIds: [id], detachSession: async () => {} }],
  async unarchiveSession() {}, async unpinSession() {},
}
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
})
installDelete(ctx)
if (mode === 'finish') {
  assert.equal(await host.sessionPersistence.stat(id), undefined, 'the previous process left no display history')
  assert.equal(mappings.get(id), undefined, 'the previous process left no mapping')
  await assert.rejects(access(nativeFile), { code: 'ENOENT' })
  assert.equal(await readFile(join(root, 'unrelated.txt'), 'utf8'), 'keep me')
  await mappings.close(); await backend.close(); await fiber.dispose()
  process.stdout.write(`${JSON.stringify({ mode, status: 200, unrelatedPreserved: true })}
`)
  process.exit(0)
}
const route = routes.get('/api/pshermes/session-deletion/delete')
const response = await route.fetch(new Request('http://127.0.0.1/api/pshermes/session-deletion/delete', {
  method: 'POST', headers: { 'content-type': 'application/json', host: '127.0.0.1' },
  body: JSON.stringify({ sessionId: id, descendants: [] }),
}))
const result = await response.json()
if (mode === 'seed') {
  assert.equal(response.status, 200, JSON.stringify(result))
  assert.equal(mappings.deletion(id), undefined, 'the whole deletion settles in one pass now')
  assert.equal(await host.sessionPersistence.stat(id), undefined)
  await assert.rejects(access(nativeFile), { code: 'ENOENT' })
  const catalog = await routes.get('/api/pshermes/session-deletion/catalog').fetch(new Request('http://127.0.0.1/api/pshermes/session-deletion/catalog', { headers: { host: '127.0.0.1' } }))
  assert.equal(catalog.status, 200)
  assert.equal((await catalog.json()).workspaces.some(workspace => workspace.sessions.some(row => row.id === id)), false,
    'a settled deletion leaves no row behind in the bulk catalog')
} else {
  assert.equal(response.status, 200, JSON.stringify(result))
  assert.equal(mappings.get(id), undefined)
  assert.deepEqual(mappings.views(), [])
  assert.equal(mappings.deletion(id), undefined)
  assert.equal(await host.sessionPersistence.stat(id), undefined)
  assert.deepEqual(events, [['api-session/removed', id]])
}
assert.equal(await readFile(join(root, 'unrelated.txt'), 'utf8'), 'keep me')
await publication?.close()
await mappings.close(); await backend.close(); await fiber.dispose()
process.stdout.write(`${JSON.stringify({ mode, status: response.status, unrelatedPreserved: true })}
`)
