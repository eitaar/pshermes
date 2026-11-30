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
  return { start, async restart(...input) {
    if (disposed) throw disposedError
    await pending
    if (disposed) throw disposedError
    if (backend && !backend.owned) throw new Error('Externally owned Hermes backend cannot be restarted by pshermes')
    if (input.length) args ??= input
    pending = (async () => {
      await stop(backend)
      backend = undefined
      if (disposed) throw disposedError
      backend = await startBackend(...args)
      if (disposed) { await stop(backend); throw disposedError }
      if (!backend.owned) throw new Error('Externally owned Hermes backend cannot verify the applied environment')
      return { ...backend, owned: false, stop() {}, async stopAndWait() {} }
    })().finally(() => { pending = undefined })
    return pending
  }, dispose() {
    if (disposed) return disposal
    disposed = true
    disposal = stop(backend)
    if (pending) disposal = Promise.all([disposal, pending.catch(error => { if (error !== disposedError) throw error })]).then(() => undefined)
    return disposal
  } }
}
