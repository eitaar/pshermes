/**
 * pshermes Harness selector: proof-of-concept host half.
 *
 * Plain JavaScript on purpose: the installed dsh is a built install, and a
 * TypeScript plugin entry only loads where the launcher transpiles (source
 * launch), so a `.ts` entry here would fail on `dsh --profile <name>`.
 *
 * What this step tests, on the pinned dsh build:
 *   1. a session can be created with no Agent behind it;
 *   2. it can be attached to a workspace, which is what puts it in the sidebar;
 *   3. it survives a host restart when the plugin also owns its persistence
 *      handle (the JSONL provider adopts the handle and routes by session id).
 *
 * It does not replace the composer or the conversation view yet.
 */

import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const name = 'pshermes-harness-selector'

/** Services that must exist before this plugin activates. */
export const inject = ['sessions', 'sessionPersistence', 'workspaceRegistry']

const marker = join(tmpdir(), 'pshermes-poc-mount.log')
const SESSION_ID = 'session-pshermes-poc'

function record(line) {
  try {
    appendFileSync(marker, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // A missing mount record must not take the host down.
  }
}

/**
 * Mount the plugin and publish one persisted, agentless session into the
 * workspace for its directory.
 * @param ctx - the Cordis context handed to this plugin.
 * @param config - the profile row's config; `cwd` overrides the work directory.
 */
export async function apply(ctx, config = {}) {
  const cwd = config.cwd ?? process.env.PSHERMES_POC_CWD ?? process.cwd()
  const log = ctx.logger ? ctx.logger('pshermes') : undefined
  const fail = (error, where) => {
    record(`FAILED ${where} ${error?.name}: ${error?.message}`)
    log?.error?.(`pshermes harness selector: ${where} failed`, error)
  }
  record(`mounted pid=${process.pid} target=${cwd}`)

  ctx.effect(() => {
    record('effect ready')
    return () => record('effect teardown')
  }, 'pshermes.harnessSelector.lifecycle')

  /** Disposer for the publication effect; released if attachment fails. */
  let disposePublish

  try {
    const registry = ctx.workspaceRegistry
    const workspace =
      (await registry.resolveByPath(cwd)) ?? (await registry.create(cwd))
    record(`workspace id=${workspace.id} path=${workspace.path}`)

    let session = ctx.sessions.get(SESSION_ID)
    if (session === undefined) {
      let handle
      try {
        if (await ctx.sessionPersistence.stat(SESSION_ID)) {
          handle = await ctx.sessionPersistence.open(SESSION_ID, 'write')
          const restored = await handle.read()
          session = ctx.sessions.prepare(SESSION_ID, {
            seed: restored.events,
            meta: structuredClone(handle.header),
            inheritedEventCount: handle.inheritedEventCount,
            eventState: restored.eventState,
          })
          record(`reopened/adopted persisted session ${session.id}`)
        } else {
          session = ctx.sessions.prepare(SESSION_ID, { meta: { cwd } })
          handle = await ctx.sessionPersistence.create(session.header)
          record(`persistence handle opened for ${SESSION_ID}`)
        }
        await handle.flush()
        // Registration can fail if the host stops during the awaited setup.
        disposePublish = ctx.effect(function* publish() {
          yield () => handle.close()
          yield ctx.sessions.enter(session)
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
      record(`session already live: ${session.id}`)
    }

    try {
      await workspace.attachSession(session.id)
      // attachSession can resolve while membership is filtered out later, so
      // confirm the sidebar-visible list actually carries the id.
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

    record(`attached ${session.id}; sessionIds=[${workspace.sessionIds.join(',')}]`)
  } catch (error) {
    fail(error, 'activation')
    throw error
  }
}
