// Mirror the Host domain's queue: committed reads remain old until durability completes.
export function queuedMappings(store, beforeCommit = async () => {}, onQueued = () => {}) {
  let tail = Promise.resolve()
  const enqueue = operation => {
    onQueued()
    const run = tail.then(operation)
    tail = run.catch(() => {})
    return run
  }
  const put = store.put?.bind(store)
  const rememberView = store.rememberView?.bind(store)
  const missing = () => { throw Object.assign(new Error('Missing mapping'), { code: 'missing-key' }) }
  if (put) {
    store.put = (id, value) => enqueue(async () => { await beforeCommit(value); await put(id, value) })
    store.update = (id, fn) => enqueue(async () => {
      const current = store.get(id) ?? missing()
      const value = fn(current)
      await beforeCommit(value)
      await put(id, value)
      return value
    })
  }
  if (rememberView) {
    store.rememberView = (id, value) => enqueue(async () => { await beforeCommit(value); await rememberView(id, value) })
    store.updateView = (id, fn) => enqueue(async () => {
      const current = store.views().find(([key]) => key === id)?.[1] ?? missing()
      const value = fn(current)
      await beforeCommit(value)
      await rememberView(id, value)
      return value
    })
  }
  return store
}
