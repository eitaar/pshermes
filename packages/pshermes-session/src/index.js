/**
 * pshermes Harness selector: publishes a pshermes-owned conversation.
 *
 * Plain JavaScript on purpose: the installed dsh is a built install, and a
 * TypeScript plugin entry only loads where the launcher transpiles (source
 * launch), so a `.ts` entry here would fail on `dsh --profile <name>`.
 *
 * The service creates a session with no Agent behind it, attaches it to the
 * workspace for its directory, and keeps its persistence handle so the
 * conversation survives a host restart. Its caller decides which conversations
 * are published; nothing is created unless a session id is supplied.
 */

import { resolve } from 'node:path'
import { realpath } from 'node:fs/promises'

export const name = 'pshermes-harness-selector'

/** Services that must exist before this plugin activates. */
export const inject = ['sessions', 'sessionPersistence', 'sessionQuery', 'workspaceRegistry']

/**
 * Mount the plugin and publish the configured persisted session into the
 * workspace for its directory. It owns no composer and no transport: the
 * standard dsh input stays in place.
 * @param ctx - the Cordis context handed to this plugin.
 * @param config - the profile row's config; `cwd` overrides the work directory.
 */
const canonicalPath = async path => realpath(path).catch(() => resolve(path))

export async function publishSession(ctx, config = {}) {
  const cwd = config.cwd ?? process.cwd()
  const SESSION_ID = config.sessionId
  if (typeof SESSION_ID !== 'string' || SESSION_ID === '') {
    throw new Error('pshermes-session: config.sessionId is required')
  }
  const log = ctx.logger ? ctx.logger('pshermes') : undefined
  const fail = (error, where) => {
    log?.error?.(`pshermes harness selector: ${where} failed`, error)
  }

  ctx.effect(() => () => log?.debug?.('pshermes harness selector: teardown'), 'pshermes.harnessSelector.lifecycle')

  /** Disposer for the publication effect; released if attachment fails. */
  let disposePublish

  try {
    const registry = ctx.workspaceRegistry
    const workspace =
      (await registry.resolveByPath(cwd)) ?? (await registry.create(cwd))

    let session = ctx.sessions.get(SESSION_ID)
    if (session === undefined) {
      let handle
      let storedCount = 0
      try {
        if (await ctx.sessionPersistence.stat(SESSION_ID)) {
          handle = await ctx.sessionPersistence.open(SESSION_ID, 'write')
          const restored = await handle.read()
          // dsh attaches a session to the workspace of the cwd it was created in, so a moved
          // working directory is unrecoverable here. Say which session and directory to remove.
          // dsh compares canonical paths, so a symlinked or case-different spelling of the same
          // directory must not be refused here.
          if (handle.header?.cwd !== undefined && await canonicalPath(handle.header.cwd) !== await canonicalPath(cwd)) {
            throw new Error(`pshermes-session: the persisted session ${SESSION_ID} was created in ${handle.header.cwd} `
              + `and cannot be attached to ${cwd}; remove that session directory (or restore the working directory)`)
          }
          storedCount = restored.events.length
          session = ctx.sessions.prepare(SESSION_ID, {
            seed: restored.events,
            meta: structuredClone(handle.header),
            inheritedEventCount: handle.inheritedEventCount,
            eventState: restored.eventState,
          })
        } else {
          session = ctx.sessions.prepare(SESSION_ID, { meta: {
            cwd, ...(config.agentPreset ? { agentPreset: config.agentPreset } : {}),
          } })
          handle = await ctx.sessionPersistence.create(session.header)
        }
        // Enter before the public live-log read, but announce only after saving
        // constructor events: they never re-emit through session/event.
        disposePublish = await ctx.effect(async function* publish() {
          yield () => handle.close()
          yield ctx.sessions.enter(session)
          const { events } = await ctx.sessionQuery.readSession(session.id)
          const suffix = events.slice(storedCount)
          if (suffix.length > 0) await handle.append(suffix)
          await handle.flush()
          ctx.sessions.announce(session)
        }, 'pshermes.harnessSelector.publish')
      } catch (error) {
        try {
          await handle?.close()
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Session setup and cleanup failed')
        }
        throw error
      }
    } else {
    }

    try {
      await workspace.attachSession(session.id)
      // attachSession skips its path check for an id the record already lists,
      // so a recreated session can stay filtered out. Detach and re-attach once
      // to force the validating path.
      if (!workspace.sessionIds.includes(session.id)) {
        await workspace.detachSession(session.id)
        await workspace.attachSession(session.id)
      }
      if (!workspace.sessionIds.includes(session.id)) {
        throw new Error(`session ${session.id} is attached but filtered from sessionIds`)
      }
    } catch (error) {
      try {
        await disposePublish?.()
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Session attachment and cleanup failed')
      }
      throw error
    }

    return { session, dispose: disposePublish }
  } catch (error) {
    fail(error, 'activation')
    throw error
  }
}

export async function apply(ctx, config = {}) {
  ctx.provide('pshermesSessions', { publish: publishSession })
  // Nothing is published at startup: a conversation appears in the sidebar only when a
  // caller names one, so no fixed session id and no working directory is pinned here.
  if (config.sessionId !== undefined) await publishSession(ctx, config)
}
