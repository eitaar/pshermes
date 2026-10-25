import { turnChanges } from './pi-change-evidence.js'

/**
 * Pi-owned turn evidence: retained under the sequence its announcement will use,
 * and served to the stock changed-file routes while delegating every other
 * session to the native observer.
 */
export function createPiChanges({ store, native, log = () => {} }) {
  return {
    async recordTurn({ session, turn, records }) {
      const changes = turnChanges(records ?? [], { turn, cwd: session.header?.cwd ?? '' })
      if (changes.summary.total === 0) return false
      const live = session.snapshotEvents?.() ?? session.events
      const predicted = Array.isArray(live) ? live.reduce((last, event) => Math.max(last, event.seq), 0) + 1 : undefined
      if (predicted !== undefined) {
        try {
          await store.putTurn(session.id, predicted, changes)
        } catch (error) {
          log(`could not retain Pi change evidence: ${error?.message ?? error}`)
          return false
        }
      }
      let event
      try {
        event = session.append('workspace/changes', { turn })
      } catch (error) {
        log(`could not announce Pi changes: ${error?.message ?? error}`)
        return false
      }
      // The Session does not always expose its next sequence; move the evidence to the real one.
      if (predicted !== event.seq) {
        try {
          await store.putTurn(session.id, event.seq, changes)
          if (predicted !== undefined) await store.forgetTurn?.(session.id, predicted)
        } catch (error) { log(`could not re-key Pi change evidence: ${error?.message ?? error}`) }
      }
      return true
    },
    summary(sessionId, seq) {
      return store.readTurn(sessionId, seq)?.summary ?? native.summary(sessionId, seq)
    },
    async diff(sessionId, seq, index, signal) {
      signal?.throwIfAborted()
      const retained = store.readTurn(sessionId, seq)
      if (retained) return retained.diffs[index]
      return native.diff(sessionId, seq, index, signal)
    },
  }
}
