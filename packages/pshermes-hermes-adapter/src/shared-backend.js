/** Conversations share one backend; only the plugin lifetime may stop its child. */
export function shareBackend(startBackend, discoverBackend) {
  let backend
  let pending
  let args
  let disposed = false
  let disposal
  const disposedError = new Error('Hermes backend owner disposed')
  const stop = backend => backend?.stopAndWait ? backend.stopAndWait() : backend?.stop()
  const start = (...input) => {
    if (disposed) return Promise.reject(disposedError)
    if (input.length) args ??= input
    pending ??= (async () => {
      if (backend && !backend.owned) {
        const attached = await discoverBackend()
        if (!attached) throw new Error('Externally owned Hermes backend is unavailable')
        backend = attached
      } else if (!backend || backend.exited?.()) {
        backend = await startBackend(...args)
      }
      if (disposed) { await stop(backend); throw disposedError }
      return { ...backend, owned: false, stop() {}, async stopAndWait() {} }
    })().finally(() => { pending = undefined })
    return pending
  }
  return { start, dispose() {
    if (disposed) return disposal
    disposed = true
    disposal = stop(backend)
    if (pending) disposal = Promise.all([disposal, pending.catch(error => { if (error !== disposedError) throw error })]).then(() => undefined)
    return disposal
  } }
}
