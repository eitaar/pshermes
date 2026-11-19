import { AsyncLocalStorage } from 'node:async_hooks'
import { hostModule } from './host-modules.js'
import { authError } from './central-auth-store.js'
import { conversationAdmission, verifyAccountIdentity } from './native-auth.js'
import { observeSiwcQuotaErrors, siwcQuotaCode, siwcTransportCode } from './siwc-response-observer.js'

export const dshAccessReference = 'PSHERMES_CHATGPT_ACCESS'
const endpoint = 'https://api.openai.com/v1/responses'

/** Read native projections before activation; never resume a session to inspect its model. */
export function guardDshAdmission(ctx, authority, mappings, loadHostModule = hostModule) {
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
          const identity = mappings?.views().find(([sessionId]) => sessionId === id)?.[1]?.accountIdentity
          try {
            const scoped = mappings ? (await conversationAdmission(authority, identity)).authority : authority
            await scoped.preflight({ signal })
          } catch (error) {
            if (kind !== 'create' || error?.code !== 'auth/login-required') throw error
            // The Host gateway preserves RemoteError; ordinary exceptions become gateway/internal.
            const { RemoteError } = await loadHostModule('@deepseek-ai/dsh-typert-protocol')
            throw new RemoteError(error.code, 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。', {})
          }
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
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (!response.body || (mediaType && mediaType !== 'text/event-stream')) {
    request.failureStage = response.body ? 'response-media-type' : 'response-body'
    if (response.body && mediaType === 'text/html') request.failureStage = 'response-html'
    if (response.body && mediaType === 'application/json') request.failureStage = 'response-json'
    await response.body?.cancel()
    throw authError('response-invalid')
  }
  const decoder = new TextDecoder()
  let buffered = ''
  let afterCR = false
  const consume = text => {
    if (!text) return
    // Normalize only the observation copy; CRLF may straddle decoded chunks.
    const skipLF = afterCR && text.startsWith('\n')
    afterCR = text.endsWith('\r')
    buffered += (skipLF ? text.slice(1) : text).replace(/\r\n?/g, '\n')
    if (buffered.length > 16 * 1024 * 1024) {
      request.failureStage = 'sse-frame-size'
      throw authError('response-invalid')
    }
    let boundary
    while ((boundary = buffered.indexOf('\n\n')) !== -1) {
      const block = buffered.slice(0, boundary)
      buffered = buffered.slice(boundary + 2)
      const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
      if (!data || data === '[DONE]') continue
      let event
      try { event = JSON.parse(data) } catch {
        request.failureStage = 'sse-json'
        throw authError('response-invalid')
      }
      request.lastEventType = ['response.created', 'response.in_progress', 'response.completed', 'response.failed', 'response.incomplete', 'error']
        .includes(event?.type) ? event.type : 'other'
      if (['completed', 'failed', 'incomplete'].some(status => event.type === 'response.' + status && event.response?.status === status)) request.terminal = true
      const code = siwcQuotaCode(event.response?.error?.code)
      if (code) request.providerCode = code
    }
  }
  return new Response(response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) { consume(decoder.decode(chunk, { stream: true })); controller.enqueue(chunk) },
    flush() {
      consume(decoder.decode())
      if (!request.terminal) {
        request.failureStage = 'sse-terminal'
        throw authError('request-uncertain')
      }
    },
  })), { status: response.status, statusText: response.statusText, headers: response.headers })
}

/**
 * Hold refusal for a dsh that needs no managed credential: an API-key-only install has no
 * authority to mount, but a pending hold must still refuse every turn.
 */
export function installDshHoldGate(ctx, holdGate, applyEngine) {
  if (typeof holdGate !== 'function') throw authError('arguments-invalid')
  const stop = ctx.on('llm/stream', async function* (options, next) {
    const release = holdApplyWork(applyEngine)
    try {
      const hold = await holdGate('dsh')
      if (hold) throw Object.assign(authError('pending-hold'), { message: hold.message })
      yield* next()
    } finally { release?.() }
  })
  ctx.effect(() => () => stop(), 'pshermes-dsh.hold-gate')
}

/**
 * A stream is work the apply lease excludes: an apply either refuses it at admission or waits for
 * its whole duration, so nothing publishes under a stream reading the slice being replaced. Taken
 * synchronously, before the first await, so the stream's own decision and this registration cannot
 * be split by an apply starting between them.
 *
 * Fail closed while the engine is missing. These listeners mount before the engine is constructed,
 * and a stream admitted in that window outlives the mount: it never registers with the engine that
 * arrives, so an apply would publish under it. A Host that supplies no getter at all is the legacy
 * unleased mount and keeps its behavior.
 */
function holdApplyWork(applyEngine) {
  if (applyEngine === undefined) return undefined
  const engine = applyEngine()
  if (engine === undefined) throw authError('admission-required')
  try { return engine.holdWork() } catch (error) {
    // The same refusal a hold gives its callers, in the engine's own words.
    throw Object.assign(authError('pending-hold'), { message: error.message })
  }
}

/**
 * A pshermes-managed reference answers from the active projection, exactly as the launcher's
 * injected child environment did. Only a projected name is ours, and never the SIWC reference:
 * everything else keeps the runtime's own resolution untouched.
 */
const projectedAnswer = (projected, reference) => reference !== dshAccessReference
  && typeof reference === 'string' && Object.hasOwn(projected ?? {}, reference)
  ? { value: projected[reference], source: 'pshermes-central' } : undefined

/**
 * Whether the native chain holds this reference as an explicitly stored value. Read per resolution
 * because stored values keep arriving while the Host runs; a mount-time snapshot would go stale.
 * A provider without `describe` (a fixture, or an older shim) cannot claim a stored value.
 */
async function hasStoredValue(describe, provider, reference) {
  if (typeof describe !== 'function') return false
  const info = await describe.call(provider, reference)
  return info?.configured === true && info.source === 'file'
}

/**
 * The launcher used to scrub managed keys from the ambient environment and merge the projected map
 * into the dsh child. A directly started dsh keeps its own environment instead, so a key that lives
 * only in the central `.env` would never reach the provider. Resolving at admission time answers
 * from the ACTIVE projection -- the same map the launcher injected -- and because it is read per
 * resolution rather than fixed at spawn, it follows an apply that swaps the snapshot.
 */
export function installDshManagedKeys(ctx, { environments }) {
  if (typeof environments !== 'function') throw authError('arguments-invalid')
  const credentials = ctx.get('credentials')
  if (!credentials || typeof credentials.resolve !== 'function') throw authError('credentials-unavailable')
  // `describe` is metadata-only and never returns the value; a stored file record outranks the
  // projection exactly as it outranked the launcher's injected environment variable.
  const originalDescribe = credentials.describe
  const originalResolve = credentials.resolve
  const descriptor = Object.getOwnPropertyDescriptor(credentials, 'resolve')
  let disposed = false
  const resolve = async function (reference, ...args) {
    // A wrapper installed after us can keep delegating here; answer nothing once we are disposed.
    if (disposed) return originalResolve.call(this, reference, ...args)
    const answer = projectedAnswer(environments(), reference)
    // A value the owner stored natively after mount is the current authority, not something to
    // shadow. Adopt the delegation only while the stored record still backs it: an unset landing
    // between the describe and the delegate would otherwise answer from an ambient fallback.
    if (answer !== undefined && await hasStoredValue(originalDescribe, credentials, reference)) {
      const stored = await originalResolve.call(this, reference, ...args)
      if (stored?.source === 'file') return stored
    }
    return answer ?? originalResolve.call(this, reference, ...args)
  }
  credentials.resolve = resolve
  ctx.effect(() => () => {
    disposed = true
    if (Object.getOwnPropertyDescriptor(credentials, 'resolve')?.value !== resolve) return
    if (descriptor) Object.defineProperty(credentials, 'resolve', descriptor)
    else delete credentials.resolve
  }, 'pshermes-dsh.managed-keys')
}

/** Private Host integration. Native dsh resolves credentials inside its stream waterfall. */
export function installDshAuthentication(ctx, { authority, models, isAgentLoopRequest, holdGate, mappings, environments,
  applyEngine }) {
  if (typeof isAgentLoopRequest !== 'function' || (holdGate !== undefined && !mappings)) throw authError('arguments-invalid')
  const logger = ctx.logger?.('pshermes')
  const credentials = ctx.get('credentials')
  if (!credentials || typeof credentials.resolve !== 'function') throw authError('credentials-unavailable')
  // Serialize first-view creation; update() alone cannot insert an absent key.
  const pinWrites = new Map()
  const pin = sessionId => {
    const run = (pinWrites.get(sessionId) ?? Promise.resolve()).then(async () => {
      const { authority: scoped, accountIdentity } = await conversationAdmission(authority)
      try {
        await mappings.updateView(sessionId, current => {
          verifyAccountIdentity(accountIdentity, current.accountIdentity)
          return { ...current, accountIdentity }
        })
      } catch (error) {
        if (error.code !== 'missing-key') throw error
        const cwd = ctx.get('sessions')?.get(sessionId)?.header.cwd
        if (typeof cwd !== 'string' || !cwd) throw authError('admission-required')
        await mappings.rememberView(sessionId, { cwd, accountIdentity })
      }
      return scoped
    })
    const tail = run.catch(() => {})
    pinWrites.set(sessionId, tail)
    tail.then(() => { if (pinWrites.get(sessionId) === tail) pinWrites.delete(sessionId) })
    return run
  }
  const active = new AsyncLocalStorage()
  const transport = globalThis.fetch
  const originalResolve = credentials.resolve
  const originalDescribe = credentials.describe
  const descriptor = Object.getOwnPropertyDescriptor(credentials, 'resolve')
  let closed = false
  const resolve = async function (reference, ...args) {
    if (reference !== dshAccessReference) {
      // A later wrapper can keep delegating into us after dispose; native resolution resumes.
      if (closed) return originalResolve.call(this, reference, ...args)
      // A managed API key has no native source when it exists only in the central .env, unless the
      // owner has since stored one natively -- that stored value is the current authority. Adopt
      // the delegation only while the stored record still backs it (see installDshManagedKeys).
      const answer = projectedAnswer(environments?.(), reference)
      if (answer !== undefined && await hasStoredValue(originalDescribe, credentials, reference)) {
        const stored = await originalResolve.call(this, reference, ...args)
        if (stored?.source === 'file') return stored
      }
      return answer ?? originalResolve.call(this, reference, ...args)
    }
    if (closed) throw authError('admission-required')
    const request = active.getStore()
    if (request?.managed) return { value: request.credential.accessToken, source: 'pshermes-central' }
    return await authority.isConfigured() ? { value: 'pshermes-central-siwc', source: 'pshermes-central' } : undefined
  }
  async function managedFetch(url, options = {}) {
    const request = active.getStore()
    if (!request?.managed) {
      if (!request && String(url) === endpoint) throw authError('admission-required')
      return transport(url, options)
    }
    if (closed || request.dispatched || String(url) !== endpoint || options.method !== 'POST') throw authError('route-invalid')
    const headers = new Headers(options.headers)
    for (const key of ['x-api-key', 'api-key', 'chatgpt-account-id', 'openai-organization', 'openai-project']) headers.delete(key)
    headers.set('authorization', `Bearer ${request.credential.accessToken}`)
    request.dispatched = true
    request.phase = 'transport'
    let response
    try { response = await transport(url, { ...options, headers, redirect: 'error' }) }
    catch (error) { request.transportCode = siwcTransportCode(error?.code ?? error?.cause?.code); throw error }
    request.httpStatus = response.status
    request.phase = response.ok ? 'stream' : 'http'
    return observeResponse(observeSiwcQuotaErrors(response, code => { request.providerCode = code }), request)
  }
  globalThis.fetch = managedFetch
  if (globalThis.fetch !== managedFetch) throw authError('transport-unavailable')
  credentials.resolve = resolve
  // A getter is read per stream, so a live-applied generation gates without a remount; an install
  // may still hand over a fixed list, which keeps its original meaning.
  const admittedModels = typeof models === 'function' ? models : () => models
  const admissionStream = async function* (options, next) {
    if (closed || globalThis.fetch !== managedFetch || ctx.get('credentials') === undefined) throw authError('admission-required')
    const managed = options.provider === 'openai'
    if (managed && (isAgentLoopRequest(options) !== true || !options.sessionId
      || ctx.get('agents')?.get(options.sessionId)?.status !== 'running')) throw authError('admission-required')
    const hold = await holdGate?.('dsh')
    if (hold) throw Object.assign(authError('pending-hold'), { message: hold.message })
    // The model list is a property of the active slice, so it is read inside the lease: an apply
    // cannot flip the slice between this read and the admission decision it belongs to.
    if (managed && !admittedModels().includes(options.model)) throw authError('admission-required')
    const scoped = managed && mappings ? await pin(options.sessionId) : authority
    const credential = managed ? await scoped.admit({ signal: options.signal }) : undefined
    const request = { managed, credential, dispatched: false, terminal: false, phase: 'setup' }
    let reported = false
    const report = () => {
      if (!managed || reported) return
      reported = true
      const details = { sessionId: options.sessionId, phase: request.phase, terminalSeen: request.terminal,
        ...(request.httpStatus === undefined ? {} : { httpStatus: request.httpStatus }),
        ...(request.failureStage ? { failureStage: request.failureStage } : {}), ...(request.lastEventType ? { lastEventType: request.lastEventType } : {}),
        ...(request.transportCode ? { transportCode: request.transportCode } : {}), ...(request.providerCode ? { providerCode: request.providerCode } : {}) }
      // Native failure snapshots strip extra fields; log only allowlisted facts, never raw provider errors.
      try { logger?.warn?.('Managed ChatGPT request failed: %o', details) } catch { /* Diagnostics cannot change settlement. */ }
    }
    let iterator
    try {
      iterator = active.run(request, () => next()[Symbol.asyncIterator]())
      for (;;) {
        const item = await active.run(request, () => iterator.next())
        if (item.done) break
        if (managed && item.value.type === 'finish') {
          if (!request.terminal) throw authError('request-uncertain')
          if (item.value.reason?.failure) {
            report()
            yield { type: 'finish', reason: { kind: item.value.reason.kind,
              failure: { code: item.value.reason.kind === 'aborted' ? 'ABORTED' : 'UNKNOWN', message: 'Managed ChatGPT request failed' } } }
            continue
          }
        }
        yield item.value
      }
    } catch (error) {
      if (managed) { report(); throw authError('request-failed') }
      throw error
    } finally {
      try { await active.run(request, () => iterator?.return?.()) }
      finally { if (request.dispatched && !request.terminal) report() }
    }
  }
  const stop = ctx.on('llm/stream', async function* (options, next) {
    const release = holdApplyWork(applyEngine)
    try { yield* admissionStream(options, next) } finally { release?.() }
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
