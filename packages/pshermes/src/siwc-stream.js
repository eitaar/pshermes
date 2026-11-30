// Inspect complete SSE frames before forwarding them. An early [DONE] or ordinary EOF
// must not turn an interrupted, potentially billable turn into a successful answer.
export function verifySiwcStream(body) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const encoder = new TextEncoder()
  const limit = 16 * 1024 * 1024
  let pending = '', terminal = false
  const invalid = () => Error('Unverified SIWC response')
  function inspect(frame) {
    const lines = frame.split(/\r\n|[\r\n]/)
    const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
    if (!data) return
    if (data.trim() === '[DONE]' && terminal) return
    let event
    try { event = JSON.parse(data) } catch { throw invalid() }
    if (!event || typeof event.type !== 'string' || terminal || ['error', 'response.failed', 'response.incomplete'].includes(event.type)) throw invalid()
    if (event.type === 'response.completed') terminal = true
  }
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      const start = Math.max(0, pending.length - 3)
      pending += decoder.decode(chunk, { stream: true })
      const separator = /(?:\r\n|\r(?!\n)|\n)(?:\r\n|\r(?!\n)|\n)/g
      separator.lastIndex = start
      let offset = 0
      for (let match = separator.exec(pending); match !== null; match = separator.exec(pending)) {
        if (match.index - offset > limit) throw invalid()
        inspect(pending.slice(offset, match.index))
        controller.enqueue(encoder.encode(pending.slice(offset, separator.lastIndex)))
        offset = separator.lastIndex
      }
      pending = pending.slice(offset)
      if (pending.length > limit) throw invalid()
    },
    flush() {
      pending += decoder.decode()
      if (!terminal || pending.trim()) throw invalid()
    },
  }))
}
