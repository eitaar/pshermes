import { open, lstat, realpath, readdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

const samePath = (a, b) => resolve(a) === resolve(b)

/** Pi's own session root; its subdirectories are per workspace. */
const piSessionsRoot = () => process.env.PI_CODING_AGENT_SESSION_DIR ?? join(homedir(), '.pi', 'agent', 'sessions')

/** The one Pi transcript that names this native session; identity is still verified by inspectNative. */
async function locateNative(storedId) {
  if (!storedId) return undefined
  const root = piSessionsRoot()
  const suffix = `_${storedId}.jsonl`
  const hits = []
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue
    for (const name of await readdir(join(root, entry.name)).catch(() => [])) {
      if (name.endsWith(suffix)) hits.push(join(root, entry.name, name))
    }
  }
  return hits.length === 1 ? hits[0] : undefined
}

/** Verify the file itself, not its filename or a client-supplied path. */
async function inspectNative(path, storedId, cwd) {
  if (!isAbsolute(path) || !path.endsWith('.jsonl') || !samePath(await realpath(path), path)) throw new Error('Pi history path is not canonical')
  const link = await lstat(path, { bigint: true })
  if (!link.isFile() || link.isSymbolicLink()) throw new Error('Pi history must be a regular file')
  const file = await open(path, 'r')
  try {
    const stat = await file.stat({ bigint: true })
    if (stat.dev !== link.dev || stat.ino !== link.ino) throw new Error('Pi history file changed during verification')
    const buffer = Buffer.alloc(65536)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    const newline = buffer.subarray(0, bytesRead).indexOf(10)
    if (newline < 0) throw new Error('Pi history header is incomplete')
    const header = JSON.parse(buffer.subarray(0, newline).toString('utf8'))
    if (header.type !== 'session' || header.version !== 3 || header.id !== storedId || typeof header.cwd !== 'string' || !samePath(header.cwd, cwd)) {
      throw new Error('Pi history identity or workspace does not match')
    }
    return { path, dev: String(stat.dev), ino: String(stat.ino) }
  } finally { await file.close() }
}

async function assertNoNativeChildren(path) {
  const children = await readdir(path.slice(0, -6)).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  // shortcut: refuse subagent-bearing histories until their native worker lifetimes can be verified.
  if (children.length) throw new Error('Native Pi subagent activity cannot be verified; history retained')
}

/** Explicit, journaled deletion; an intent also blocks lazy runtime restoration. */
export function createPiDeletion(ctx, { mappings, handles, release, changes }) {
  const active = new Set()
  const record = id => mappings.deletion(id)
  const owns = id => !!record(id) || mappings.views().some(([key]) => key === id)
  return {
    owns, record, records: () => mappings.deletions(),
    async remove(id, removeDisplay) {
      if (active.has(id)) throw new Error('Pi deletion is already in progress')
      if (!owns(id)) throw new Error('Not a managed Pi conversation')
      active.add(id)
      try {
        let intent = record(id)
        const resuming = !!intent
        const view = mappings.views().find(([key]) => key === id)?.[1]
        const saved = mappings.get(id)
        if (saved?.pending || handles.get(id)?.agent.status === 'running') throw new Error('Pi work must be confirmed inactive before deletion')
        if (!intent && !ctx.workspaceRegistry.archivedSessionIds.includes(id)) throw new Error('Archive the Pi conversation before deleting it')
        if (typeof ctx.waterfall !== 'function') throw new Error('Session activity cannot be verified')
        const activity = await ctx.waterfall('workspace/session-activity', { sessionId: id }, () => Promise.resolve([]))
        if (!Array.isArray(activity) || activity.length) throw new Error('Session or child work is active or unconfirmed')
        const snapshot = await ctx.sessionPersistence.stat(id)
        const header = snapshot?.header ?? intent?.header
        if (header?.id !== id || header.agentPreset !== 'pshermes-pi-owned' || !header.cwd
          || (view && !samePath(header.cwd, view.cwd))) throw new Error('Pi display ownership could not be verified')
        const storedId = intent?.storedId ?? saved?.storedId ?? null
        if (intent && saved && saved.storedId !== intent.storedId) throw new Error('Pi mapping changed since deletion was authorized')
        const nativePath = intent?.nativeFile?.path ?? saved?.sessionFile ?? (saved ? await locateNative(storedId) : undefined)
        const references = [...mappings.entries(), ...mappings.deletions().map(([key, row]) =>
          [key, { storedId: row.storedId, sessionFile: row.nativeFile?.path }])]
        for (const [other, row] of references) {
          if (other === id) continue
          let sharedPath = false
          if (nativePath && row.sessionFile) {
            const path = await realpath(row.sessionFile).catch(error => {
              if (error.code === 'ENOENT') return resolve(row.sessionFile)
              throw error
            })
            sharedPath = samePath(path, nativePath)
          }
          if ((storedId && row.storedId === storedId) || sharedPath) throw new Error('Pi history is shared by another view')
        }
        const headers = await ctx.sessionPersistence.list()
        if (headers.some(row => row.header.parentSession === id)) throw new Error('Referenced child conversations must be handled before deleting their parent')
        if (!intent) {
          let nativeFile = null
          if (saved) {
            // A view created before the path was recorded still has exactly one
            // transcript named after its native session; verify it before use.
            if (!nativePath) throw new Error('Open this Pi conversation once to verify its native history path before deletion')
            nativeFile = await inspectNative(nativePath, storedId, header.cwd)
            await assertNoNativeChildren(nativePath)
          }
          intent = { header, storedId, nativeFile }
        }
        const handle = handles.get(id)
        if (handle) await handle.prepareDeletion()
        if (!resuming) await mappings.beginDeletion(id, intent)
        if (handle) await handle.dispose()
        await release(id)
        // Claim the normal backend writer lock after releasing our publication.
        const claim = snapshot ? await ctx.sessionPersistence.open(id, 'write') : undefined
        let report
        try {
          if (intent.nativeFile) {
            await assertNoNativeChildren(intent.nativeFile.path)
            try {
              const current = await inspectNative(intent.nativeFile.path, intent.storedId, header.cwd)
              if (current.dev !== intent.nativeFile.dev || current.ino !== intent.nativeFile.ino) throw new Error('Pi history was replaced after deletion was authorized')
              await unlink(current.path)
            } catch (error) {
              if (error.code !== 'ENOENT') throw error
            }
          }
          report = await removeDisplay()
          if (!report?.removed || report.warnings?.length) throw new Error('Display cleanup is incomplete; retry the recorded deletion')
        } finally { await claim?.close() }
        await changes.forget(id)
        await mappings.forget(id)
        await mappings.finishDeletion(id)
        handles.delete(id)
        ctx.emit('api-session/removed', id)
        return report
      } finally { active.delete(id) }
    },
  }
}
