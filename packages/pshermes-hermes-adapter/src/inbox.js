/**
 * The next-turn queue as dsh's own inbox projection sees it.
 *
 * Reads fold the registered `inbox` projection; writes append one
 * `agent/inbox/spliced` event, so the WebUI queue dock renders and mutates the
 * same items a remounted Agent restores.
 */
const TARGET = 'next-turn'

export function createInbox({ session, read, label }) {
  const pending = () => read() ?? []
  const only = target => {
    if (target !== TARGET) throw new Error(`${label} Agent has no ${target} inbox`)
  }
  const locate = messageId => pending().findIndex(message => message.id === messageId)
  // Without the cancel outcome a removed item reads as dispatched, not as a user cancellation.
  const mutate = (target, start, deleteCount, inserted, cancelled) => {
    only(target)
    const list = pending()
    const offset = Math.trunc(start) || 0
    const actualStart = offset < 0 ? Math.max(list.length + offset, 0) : Math.min(offset, list.length)
    const actualDeleteCount = Math.min(Math.max(Math.trunc(deleteCount) || 0, 0), list.length - actualStart)
    if (actualDeleteCount === 0 && inserted.length === 0) return []
    const candidate = list.toSpliced(actualStart, actualDeleteCount, ...inserted)
    const ids = new Set()
    for (const message of candidate) {
      if (ids.has(message.id)) throw new Error(`message "${message.id}" is already pending`)
      ids.add(message.id)
    }
    const splice = { target, start: actualStart, inserted }
    if (actualDeleteCount > 0) splice.removedCount = actualDeleteCount
    if (cancelled && actualDeleteCount > 0) splice.outcome = 'canceled'
    session.append('agent/inbox/spliced', splice)
    return list.slice(actualStart, actualStart + actualDeleteCount)
  }
  const require = messageId => {
    const index = locate(messageId)
    if (index < 0) throw new Error(`${label} Agent has no queued message ${messageId}`)
    return index
  }
  return {
    get nextTurn() { return pending() },
    get nextStep() { return [] },
    append(target, message) { mutate(target, pending().length, 0, [message], false) },
    prepend(target, message) { mutate(target, 0, 0, [message], false) },
    // The Inbox contract returns whether the item was still pending; throwing instead keeps a
    // race between an edit and a dispatch visible to the caller rather than silently dropped.
    replace(messageId, message) { mutate(TARGET, require(messageId), 1, [message], false) },
    remove(messageId) { mutate(TARGET, require(messageId), 1, [], true) },
    splice(target, start, deleteCount, inserted) { return mutate(target, start, deleteCount, inserted, true) },
    clear() { mutate(TARGET, 0, pending().length, [], true) },
    /** Hand the head to the native runtime: durably gone before it can be replayed. */
    claim() { return mutate(TARGET, 0, 1, [], false)[0] },
  }
}
