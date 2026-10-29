// Disposable-Host fixture only: synthetic history, no inference or user-store access.
import { writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { publishSession } from '../../../pshermes-session/src/index.js'
import { openMappings } from '../../../pshermes-hermes-adapter/src/mapping.js'
import { openChangeStore } from '../../../pshermes-hermes-adapter/src/pi-changes-store.js'
import { createPiDeletion } from '../../../pshermes-hermes-adapter/src/pi-deletion.js'

export const inject = ['sessions', 'sessionPersistence', 'sessionQuery', 'workspaceRegistry', 'storageDomain', 'connection']
export async function apply(ctx, config) {
  const id = 'session-pshermes-pi-delete-browser-fixture'
  const mappings = await openMappings(ctx, 'pi')
  const changes = await openChangeStore(ctx)
  ctx.effect(() => () => mappings.close(), 'delete-fixture.mappings')
  ctx.effect(() => () => changes.close(), 'delete-fixture.changes')
  const nativeFile = join(config.cwd, 'native.jsonl')
  const publication = await publishSession(ctx, { sessionId: id, cwd: config.cwd, agentPreset: 'pshermes-pi-owned' })
  if (!mappings.get(id)) {
    publication.session.append('turn/start', { turn: 1 })
    publication.session.append('user/message', { id: 'fixture-message', role: 'user', source: { kind: 'user', rpcId: 'fixture' },
      content: [{ type: 'text', text: 'Pi deletion browser fixture (no inference)' }] }, { surfaceOp: 'append' })
    publication.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await ctx.sessions.flush(publication.session)
    await writeFile(nativeFile, JSON.stringify({ type: 'session', version: 3, id: 'native-browser-fixture', cwd: config.cwd }) + '\n')
    await mappings.put(id, { storedId: 'native-browser-fixture', fingerprint: 'fixture', pending: false, sessionFile: nativeFile })
    await mappings.rememberView(id, { cwd: config.cwd })
    await changes.putTurn(id, 1, { summary: { turn: 1, cwd: config.cwd, files: [], total: 0, added: 0, deleted: 0 }, diffs: [] })
    await ctx.workspaceRegistry.archiveSession(id)
  }
  const handles = new Map()
  ctx.provide('pshermesSessionDeletion', createPiDeletion(ctx, { mappings, handles, release: async () => publication.dispose(), changes }))
  ctx.connection.fetch.register({ path: '/api/pshermes-delete-fixture/state', methods: ['GET'], requestBody: 'buffered',
    async fetch() {
      let nativeExists = true
      try { await stat(nativeFile) } catch (error) { if (error.code !== 'ENOENT') throw error; nativeExists = false }
      return Response.json({ id, nativeExists, displayExists: !!await ctx.sessionPersistence.stat(id),
        mappingExists: !!mappings.get(id), viewExists: mappings.views().some(([key]) => key === id),
        evidenceExists: !!changes.readTurn(id, 1), deletionPending: !!mappings.deletion(id),
      })
    },
  })
}
