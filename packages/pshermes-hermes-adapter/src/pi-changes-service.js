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
      const predicted = (session.snapshotEvents?.() ?? session.events ?? []).reduce((last, event) => Math.max(last, event.seq), 0) + 1
      try {
        await store.putTurn(session.id, predicted, changes)
      } catch (error) {
        log(`could not retain Pi change evidence: ${error?.message ?? error}`)
        return false
      }
      let event
      try {
        event = session.append('workspace/changes', { turn })
      } catch (error) {
        await store.forget?.(session.id).catch?.(() => {})
        log(`could not announce Pi changes: ${error?.message ?? error}`)
        return false
      }
      // shortcut: the turn's own runtime is the only appender here; a foreign
      // append in the same window would leave one unservable summary.
      if (event.seq !== predicted) log('Pi change evidence sequence moved')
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
