import { AsyncLocalStorage } from 'node:async_hooks'
import { authError } from './central-auth-store.js'

export const dshAccessReference = 'PSHERMES_CHATGPT_ACCESS'
const endpoint = 'https://api.openai.com/v1/responses'

/** Read native projections before activation; never resume a session to inspect its model. */
export function guardDshAdmission(ctx, authority) {
  const controller = ctx.get('sessionController')
  const pending = new Map()
  const descriptors = {}
  const wrappers = {}
  let closed = false
  const owned = preset => preset === 'pshermes-pi-owned' || preset === 'pshermes-hermes-owned'
  const selection = async (request, kind, signal) => {
    if (owned(request.agentPreset)) return { provider: null }
    if (request.sessionId) {
      let observation
      try {
        observation = await ctx.get('sessionQuery').observeSession(request.sessionId, { signal, projectionMode: 'all' })
        if (owned(observation.header.agentPreset) || owned(observation.projections?.values.agentPreset)) return { provider: null }
        const projected = observation.projections?.values.modelSelection
        if (!projected) throw authError('model-selection-unavailable')
        if (kind !== 'selectModel' && projected.next) return projected.next
      } catch (error) {
        if (error.code !== 'SESSION_QUERY_SESSION_NOT_FOUND') throw error
      } finally { observation?.[Symbol.dispose]() }
    }
    return kind === 'selectModel' ? request : ctx.get('agentDefaultModel').currentSelection()
  }
  for (const kind of ['create', 'prompt', 'selectModel']) {
    const original = controller[kind]
    descriptors[kind] = Object.getOwnPropertyDescriptor(controller, kind)
    const wrapper = async function (request, signal) {
      signal?.throwIfAborted()
      if (closed) throw authError('owner-closing')
      const id = request.sessionId ?? Symbol()
      const previous = pending.get(id)
      const gate = Promise.withResolvers()
      pending.set(id, gate.promise)
      try {
        await previous
        signal?.throwIfAborted()
        if (closed) throw authError('owner-closing')
        if ((await selection(request, kind, signal)).provider === 'openai') {
          if (ctx.get('agents')?.get(id)?.status === 'running') throw authError('admission-busy')
          await authority.preflight({ signal })
        }
        signal?.throwIfAborted()
        if (closed) throw authError('owner-closing')
        return await original.call(this, request, ...(kind === 'prompt' ? [signal] : []))
      } finally {
        gate.resolve()
        if (pending.get(id) === gate.promise) pending.delete(id)
      }
    }
    wrappers[kind] = wrapper
    controller[kind] = wrapper
  }
  return () => {
    closed = true
    for (const [name, wrapper] of Object.entries(wrappers)) {
      if (Object.getOwnPropertyDescriptor(controller, name)?.value !== wrapper) continue
      if (descriptors[name]) Object.defineProperty(controller, name, descriptors[name])
      else delete controller[name]
    }
  }
}

// Observe terminal SSE without replacing dsh's native conversion, replay state or agent loop.
async function observeResponse(response, request) {
  if (response.status >= 400 && response.status < 500) request.terminal = true
  if (!response.ok) {
    await response.body?.cancel()
    return new Response('Managed ChatGPT request failed', { status: response.status })
  }
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel()
    throw authError('response-invalid')
  }
  const decoder = new TextDecoder()
  let buffered = ''
  const consume = text => {
    buffered += text
    if (buffered.length > 16 * 1024 * 1024) throw authError('response-invalid')
    let boundary
    while ((boundary = /\r?\n\r?\n/.exec(buffered))) {
      const block = buffered.slice(0, boundary.index)
      buffered = buffered.slice(boundary.index + boundary[0].length)
      const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
      if (!data || data === '[DONE]') continue
      let event
      try { event = JSON.parse(data) } catch { throw authError('response-invalid') }
      if (['completed', 'failed', 'incomplete'].some(status => event.type === 'response.' + status && event.response?.status === status)) request.terminal = true
    }
  }
  return new Response(response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) { consume(decoder.decode(chunk, { stream: true })); controller.enqueue(chunk) },
    flush() {
      consume(decoder.decode())
      if (!request.terminal) throw authError('request-uncertain')
    },
  })), { status: response.status, statusText: response.statusText, headers: response.headers })
}

/** Private Host integration. Native dsh resolves credentials inside its stream waterfall. */
export function installDshAuthentication(ctx, { authority, models }) {
  const credentials = ctx.get('credentials')
  if (!credentials || typeof credentials.resolve !== 'function') throw authError('credentials-unavailable')
  const active = new AsyncLocalStorage()
  const transport = globalThis.fetch
  const originalResolve = credentials.resolve
  const descriptor = Object.getOwnPropertyDescriptor(credentials, 'resolve')
  let closed = false
  let blocked = false
  const resolve = async function (reference, ...args) {
    if (reference !== dshAccessReference) return originalResolve.call(this, reference, ...args)
    if (closed || blocked) throw authError('admission-required')
    const request = active.getStore()
    if (request?.managed) return { value: request.receipt.accessToken, source: 'pshermes-central' }
    return await authority.isConfigured() ? { value: 'pshermes-central-siwc', source: 'pshermes-central' } : undefined
  }
  async function managedFetch(url, options = {}) {
    const request = active.getStore()
    if (!request?.managed) {
      if (!request && String(url) === endpoint) throw authError('admission-required')
      return transport(url, options)
    }
    if (closed || blocked || request.dispatched || String(url) !== endpoint || options.method !== 'POST') throw authError('route-invalid')
    const headers = new Headers(options.headers)
    for (const key of ['x-api-key', 'api-key', 'chatgpt-account-id', 'openai-organization', 'openai-project']) headers.delete(key)
    headers.set('authorization', `Bearer ${request.receipt.accessToken}`)
    request.dispatched = true
    return observeResponse(await transport(url, { ...options, headers, redirect: 'error' }), request)
  }
  globalThis.fetch = managedFetch
  if (globalThis.fetch !== managedFetch) throw authError('transport-unavailable')
  credentials.resolve = resolve
  const stop = ctx.on('llm/stream', async function* (options, next) {
    if (closed || blocked || globalThis.fetch !== managedFetch || ctx.get('credentials') === undefined) throw authError('admission-required')
    const managed = options.provider === 'openai'
    if (managed && (!models.includes(options.model) || !options.sessionId || ctx.get('agents')?.get(options.sessionId)?.status !== 'running')) throw authError('admission-required')
    const receipt = managed ? await authority.begin({ signal: options.signal }) : undefined
    const request = { managed, receipt, dispatched: false, terminal: false }
    let settled = false
    const settle = async () => {
      if (!managed || settled) return
      settled = true
      try {
        if (request.terminal || !request.dispatched) await authority.finish(receipt.requestId)
        else await authority.uncertain(receipt.requestId)
      } catch { blocked = true; throw authError('request-uncertain') }
    }
    let iterator
    try {
      iterator = active.run(request, () => next()[Symbol.asyncIterator]())
      for (;;) {
        const item = await active.run(request, () => iterator.next())
        if (item.done) break
        if (managed && item.value.type === 'finish') {
          await settle()
          if (!request.terminal) throw authError('request-uncertain')
          if (item.value.reason?.failure) {
            yield { type: 'finish', reason: { kind: item.value.reason.kind,
              failure: { code: item.value.reason.kind === 'aborted' ? 'ABORTED' : 'UNKNOWN', message: 'Managed ChatGPT request failed' } } }
            continue
          }
        }
        yield item.value
      }
    } catch (error) {
      if (managed) throw authError('request-failed')
      throw error
    } finally {
      try { await active.run(request, () => iterator?.return?.()) }
      finally { await settle() }
    }
  })
  ctx.effect(() => () => {
    closed = true
    stop()
    if (globalThis.fetch === managedFetch) globalThis.fetch = transport
    if (Object.getOwnPropertyDescriptor(credentials, 'resolve')?.value === resolve) {
      if (descriptor) Object.defineProperty(credentials, 'resolve', descriptor)
      else delete credentials.resolve
    }
  }, 'pshermes-dsh.authentication')
}
