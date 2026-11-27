/**
 * pshermes-session-deletion — Host half.
 *
 * DSH can only archive a conversation: `ctx.workspaceRegistry.archiveSession()`
 * hides a Session from the sidebar and keeps every artifact. The persistence
 * seam has no deletion API either — `@deepseek-ai/dsh-session-persistence-jsonl`
 * documents "Nothing deletes session files — logs accumulate under `root` until
 * removed externally; the seam has no deletion API".
 *
 * This plugin adds the missing delete, and dsh's own Archive action is the only
 * trigger. An ordinary conversation keeps the stock archive behaviour; an
 * archived managed Pi view is removed for real. One removal takes:
 *   1. the pshermes coordinator that owns the view (mapping, display record,
 *      native transcript), which runs first and fails closed,
 *   2. the Session's own artifact directory (every format generation in it),
 *   3. its account in every Workspace record, plus archive and pin membership,
 *   4. its projection-cache checkpoint record.
 *
 * The plugin publishes no HTTP surface. The upstream plugin this copy derives
 * from also shipped Client-shaped routes (`/delete`, `/inspect`, `/catalog`,
 * `/delete-batch`) for a browser half pshermes does not ship; with no caller
 * left, the archive seam is the whole interface.
 */
import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'

/** The archive seam is what activation needs; the coordinator is awaited below. */
export const inject = ['workspaceRegistry']

export function apply(ctx) {
  // The coordinator is provided by pshermes and may arrive after activation.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['workspaceRegistry', 'pshermesSessionDeletion'], scoped => mountArchiveDeletesPi(scoped))
  } else {
    mountArchiveDeletesPi(ctx)
  }
}

/**
 * Make dsh's own Archive action the only trigger: an ordinary conversation keeps
 * the stock archive behaviour, while an archived managed Pi view is removed for
 * real (its Pi transcript, evidence and pshermes mapping) without a second menu.
 * @param {object} ctx - Host Cordis context.
 */
function mountArchiveDeletesPi(ctx) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined || typeof registry.archiveSession !== 'function') return
  const archiveSession = registry.archiveSession
  ctx.effect(() => {
    registry.archiveSession = async (sessionId, options) => {
      const result = await archiveSession.call(registry, sessionId, options)
      const deletion = ctx.get('pshermesSessionDeletion')
      if (deletion?.owns?.(sessionId) !== true || deletion.record?.(sessionId) !== undefined) return result
      try {
        const persistence = ctx.get('sessionPersistence')
        const header = (await persistence?.stat?.(sessionId))?.header
        const artifactDirectory = header === undefined ? undefined : locateDirectory(persistence, header)
        await deletion.remove(sessionId, () => removeSession(ctx, sessionId, { artifactDirectory, strict: true }))
      } catch (error) {
        // The archive is already durable; keep its intent for a later retry.
        ctx.logger?.warn?.(`[pshermes-session-deletion] archived Pi cleanup failed: ${messageOf(error)}`)
      }
      return result
    }
    return () => { registry.archiveSession = archiveSession }
  }, 'pshermes-session-deletion: archive deletes Pi')
}

/**
 * Remove one Session's artifacts, accounting and checkpoint.
 *
 * The display cleanup runs before the directory so an incomplete step throws
 * with the transcript still in place, which is what a retry needs.
 * @param {object} ctx - Host Cordis context.
 * @param {string} sessionId - the Session to remove.
 * @param {{artifactDirectory?: string, strict?: boolean}} known - what the caller already resolved.
 * @returns {Promise<object>} the removal report.
 */
async function removeSession(ctx, sessionId, known = {}) {
  const report = {
    sessionId,
    artifactDirectory: null,
    removed: false,
    workspaces: 0,
    projectionCheckpoint: false,
    warnings: [],
  }

  let directory = known.artifactDirectory
  if (directory === undefined) {
    const persistence = ctx.get('sessionPersistence')
    const snapshot = persistence === undefined || typeof persistence.stat !== 'function'
      ? undefined
      : await persistence.stat(sessionId)
    const header = snapshot?.header
    if (header === undefined) report.warnings.push('没有持久化记录，可能已经被删除')
    else directory = locateDirectory(persistence, header)
  }

  await detachFromWorkspaces(ctx, sessionId, report)
  report.projectionCheckpoint = await dropProjectionCheckpoint(ctx, sessionId, report)
  if (report.warnings.length) throw new Error('Pi display cleanup is incomplete; retry deletion')

  // The Session's own directory: the current log, every retained historical
  // generation, and any future session-local artifact live in it.
  if (directory !== undefined) {
    report.artifactDirectory = directory
    await rm(directory, { recursive: true, force: true })
    report.removed = true
  }
  return report
}

/**
 * Resolve the directory that holds one Session's artifacts.
 * @param {object} persistence - the Session persistence service.
 * @param {object} header - the Session header.
 * @returns {string|undefined} the directory, when the backend can locate it.
 */
function locateDirectory(persistence, header) {
  if (typeof persistence.locate !== 'function') return undefined
  try {
    const location = persistence.locate(header)
    if (location !== undefined && typeof location.path === 'string' && location.path !== '') {
      return dirname(location.path)
    }
  } catch {
    // A backend that refuses to locate is a backend whose files stay untouched.
  }
  return undefined
}

/**
 * Drop the id from every Workspace account and from the registry-wide sets.
 * @param {object} ctx - Host Cordis context.
 * @param {string} sessionId - the Session to forget.
 * @param {object} removal - report being filled in.
 * @returns {Promise<void>} resolution after the durable writes.
 */
async function detachFromWorkspaces(ctx, sessionId, removal) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) {
    removal.warnings.push('workspaceRegistry is not mounted; the Workspace record was left untouched')
    return
  }
  try {
    if (typeof registry.list === 'function') {
      for (const workspace of registry.list()) {
        if (typeof workspace?.detachSession !== 'function') continue
        await workspace.detachSession(sessionId)
        removal.workspaces += 1
      }
    }
    if (typeof registry.unarchiveSession === 'function') await registry.unarchiveSession(sessionId)
    if (typeof registry.unpinSession === 'function') await registry.unpinSession(sessionId)
  } catch (error) {
    removal.warnings.push(`workspace cleanup failed: ${messageOf(error)}`)
  }
}

/**
 * Delete the projection-cache record for one Session.
 * @param {object} ctx - Host Cordis context.
 * @param {string} sessionId - the Session whose checkpoint goes away.
 * @param {object} removal - report being filled in.
 * @returns {Promise<boolean>} whether a record was dropped.
 */
async function dropProjectionCheckpoint(ctx, sessionId, removal) {
  const storageDomain = ctx.get('storageDomain')
  if (typeof storageDomain?.get !== 'function') {
    removal.warnings.push('storageDomain is not mounted; the projection checkpoint was left untouched')
    return false
  }
  try {
    const domain = storageDomain.get('session_projcache')
    const table = typeof domain?.table === 'function' ? domain.table('sessions') : undefined
    if (typeof table?.delete !== 'function') return false
    return (await table.delete(sessionId)) === true
  } catch (error) {
    removal.warnings.push(`projection-cache cleanup failed: ${messageOf(error)}`)
    return false
  }
}

/**
 * Describe a caught value without leaking its stack into a log line.
 * @param {unknown} error - the caught value.
 * @returns {string} the message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
