/** Conversations share one backend; only the plugin lifetime may stop its child. */
export function shareBackend(startBackend, discoverBackend) {
  let backend
  let pending
  let args
  let disposed = false
  const start = (...input) => {
    if (disposed) return Promise.reject(new Error('Hermes backend owner disposed'))
    if (input.length) args ??= input
    pending ??= (async () => {
      if (backend && !backend.owned) {
        const attached = await discoverBackend()
        if (!attached) throw new Error('Externally owned Hermes backend is unavailable')
        backend = attached
      } else if (!backend || backend.exited?.()) {
        backend = await startBackend(...args)
      }
      if (disposed) { backend.stop(); throw new Error('Hermes backend owner disposed') }
      return { ...backend, owned: false, stop() {} }
    })().finally(() => { pending = undefined })
    return pending
  }
  return { start, dispose() { disposed = true; backend?.stop() } }
}
