import { existsSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { createProjection } from './projection.js'
import { historyFingerprint } from './mapping.js'
import { closeUnfinishedTurn } from './session-close.js'
import { hermesCommands } from './runtime-commands.js'
import { appendSkillInvocations } from './skill-invocation.js'
import { appendReferences, omittedNotice } from './session-reference.js'
import { askHermesClarify, askHermesApproval } from './hermes-questions.js'
import { prepareContent } from './attachments.js'
import { turnUsageDelta } from './diagnostics.js'
import { canonicalModelId } from '@pshermes/provider/model-id'

/**
 * Request methods Hermes lets a non-owning client decline with 4404 without settling anything:
 * a decline only counts once every answering client declines, and the result is a refusal the tool
 * already knows how to report. Credential prompts are deliberately absent.
 */
const WINDOW_OWNED = new Set(['preview.read', 'preview.act', 'terminal.read', 'window.read', 'tour', 'theme.apply'])

/**
 * Answer one Hermes server->client request through the dsh question composer.
 *
 * A request addressed to another session belongs to that session's view and must never be answered
 * here. Composer asks are serialised: the stock UI shows one question at a time, and Hermes can hold
 * a clarify and an approval open at once. Cancelling an approval writes no frame, because a
 * withdrawal is not a refusal.
 *
 * Cancellation is recorded when the request arrives, not when its ask starts: a request waiting
 * behind another one must be withdrawable, or an expired card opens later and blocks the composer.
 *
 * @param options.client - gateway client with respond/respondError.
 * @param options.sessionId - returns the current native session id, or undefined before one exists.
 * @param options.askClarify - (params, signal) => answers, or {} when the user cancelled.
 * @param options.askApproval - (params, signal) => {choice} or undefined when cancelled.
 * @returns the handler, with `.cancel(id)` withdrawing one request and `.close()` withdrawing all.
 */
export function createServerRequestHandler({ client, sessionId, askClarify, askApproval, log }) {
  const active = new Map()
  let queue = Promise.resolve()
  let closed = false
  const handle = request => {
    if (closed) return queue
    const params = request?.params ?? {}
    if (params.session_id === undefined || params.session_id !== sessionId()) return queue
    if (request.method !== 'clarify' && request.method !== 'approval') {
      // Hermes broadcasts window-owned requests (preview/terminal/tour) to every attached client and
      // settles the shared request on an error response. 4404 declines without settling, so the
      // Desktop window that actually shows the session can still answer; -32601 would veto it.
      if (WINDOW_OWNED.has(request.method)) {
        client.respondError(request.id, 4404, 'not shown here')
        return queue
      }
      // Everything else is left unanswered on purpose. A unanimous 4404 makes Hermes answer with
      // {value: "<error json>"} — a NONEMPTY string its secret/sudo callbacks treat as the user's
      // input and save to .env, and `_ask()` cannot tell it from a real answer. Silence is chosen
      // over the other credential-safe shapes ({value: ""} included) because those settle the shared
      // request at once and would cancel a real prompt another attached Desktop is showing.
      log?.warn?.('pshermes cannot answer Hermes request %s; leaving it to its native deadline', request.method)
      return queue
    }
    const cancellation = new AbortController()
    active.set(request.id, cancellation)
    const ask = async () => {
      try {
        // A request withdrawn while it waited never opens a card and never answers.
        if (cancellation.signal.aborted) return
        if (request.method === 'clarify') {
          const answer = await askClarify(params, cancellation.signal)
          // A withdrawn clarify writes nothing: Hermes withdraws the request itself.
          if (!cancellation.signal.aborted) client.respond(request.id, answer)
        } else {
          const answer = await askApproval(params, cancellation.signal)
          // A cancelled approval has no choice to report; the queue withdraws the request itself.
          if (answer !== undefined && !cancellation.signal.aborted) client.respond(request.id, answer)
        }
      } catch (error) {
        if (!cancellation.signal.aborted) client.respondError(request.id, -32000, String(error?.message ?? error))
      } finally { active.delete(request.id) }
    }
    queue = queue.then(ask, ask)
    return queue
  }
  handle.cancel = id => { active.get(id)?.abort() }
  // Connection loss, replacement and disposal all withdraw whatever is still on screen.
  handle.close = () => {
    closed = true
    for (const cancellation of [...active.values()]) cancellation.abort()
    active.clear()
  }
  return handle
}

/** A missing question service must refuse loudly: a fabricated answer would report a decision nobody made. */
const unavailableQuestions = () => ({ ask() { throw new Error('dsh question service is unavailable') } })

/** One serialized Hermes conversation; native history, not the view, drives resume. */
export function createRuntime(ctx, config, deps, emit) {
  const sessionId = config.sessionId
  const session = ctx.sessions.get(sessionId)
  if (!session) throw new Error(`Hermes session ${sessionId} is not live`)
  const log = ctx.logger('pshermes')
  // The packaged path is a convenience only: a redirected LOCALAPPDATA (test home,
  // container, second profile) points at nothing and the gateway never starts, while
  // `hermes` on PATH is the normal installation.
  const packaged = `${process.env.LOCALAPPDATA ?? ''}\\hermes\\bin\\hermes.exe`
  const binary = config.hermesBinary ?? process.env.PSHERMES_HERMES_BIN
    ?? (existsSync(packaged) ? packaged : 'hermes')
  const token = randomBytes(24).toString('hex')
  const mappings = deps.mappings
  let backend
  let client
  let connecting
  let nativeSessionId
  let nativeStoredId
  let nativePreparing
  let lastTurn
  let revision = 0
  let running = false
  let disposed = false
  let cancelCause
  let rejectActive
  let submitted = false
  // Hermes reports session-cumulative token counts, so a turn's own cost is the difference
  // against this baseline. dsh sums whatever it is given, so forwarding the cumulative value
  // would stack the whole session again on every turn.
  let meterPreviouslyAvailable = false
  let usageBaseline
  // A resumed session already spent tokens before this process existed, so its first cumulative
  // count is not this turn's cost.
  let resumedSession = false
  let monitor
  let retryMs = 500
  let outage = false
  let settings
  const clearWindow = () => {
    if (!meterPreviouslyAvailable) return
    session.append('request/context', { provider: settings?.provider ?? 'hermes', model: settings?.model ?? 'unknown' })
    meterPreviouslyAvailable = false
  }
  let stopInfo
  let stopQuestions
  let askHandler
  const rememberSettings = info => {
    if (!info || typeof info !== 'object') return
    const word = value => typeof value === 'string' && value.length <= 256 ? value : null
    settings = { status: 'ready', model: word(info.model), provider: word(info.provider),
      reasoningEffort: word(info.reasoning_effort), approvalMode: word(info.approval_mode),
      yolo: typeof info.yolo === 'boolean' ? info.yolo : null, observedAt: Date.now() }
  }

  // A refusal that happens before the native hand-off leaves the prompt undelivered and replayable.
  const refuse = message => Object.assign(new Error(message), { notDispatched: true })
  const prepareInput = async request => {
    try { return await prepareContent(ctx, request) } catch (error) { error.notDispatched = true; throw error }
  }

  const start = async signal => {
    if (disposed) throw new Error('Hermes adapter disposed')
    // A caller arriving mid-startup must wait for the whole start, including the capability
    // advertisement, or it could prepare a session before the request handler is installed.
    if (connecting) return connecting
    if (client && !client.closed && !backend?.exited?.()) {
      const warm = client
      if (warm === client && !warm.closed && !backend?.exited?.()) return warm
      return start(signal)
    }
    connecting = (async () => {
      if (backend && !backend.owned && client?.closed && deps.discoverBackend) {
        const attached = await deps.discoverBackend()
        if (!attached) throw new Error('Externally owned Hermes backend is unavailable; waiting for its owner')
        backend = attached
      } else if (!backend || backend.exited?.()) {
        backend = await deps.startBackend(binary, token, log)
      }
      if (disposed) { backend.stop(); throw new Error('Hermes adapter disposed') }
      client = await deps.connectGateway({ host: backend.host, port: backend.port, token: backend.token ?? token })
      if (disposed) { client.close(); backend.stop(); throw new Error('Hermes adapter disposed') }
      // Hermes silently sends no questions at all to a client that never advertised, so this must
      // land before a session can ask. An older gateway that refuses simply never asks one.
      await client.advertiseServerRequests().catch(error => {
        log?.warn?.('Hermes did not accept the server-request capability: %s', error?.message ?? error)
      })
      // Disposal or socket loss during the advertisement await leaves nothing to attach to.
      if (disposed || client.closed) { client.close(); backend.stop(); throw new Error('Hermes adapter disposed') }
      nativeSessionId = undefined
      nativeStoredId = undefined
      nativePreparing = undefined
      settings = undefined
      stopInfo?.()
      stopQuestions?.()
      askHandler?.close()
      stopInfo = client.onEvent((type, payload, sid) => {
        if (type === 'session.info' && nativeSessionId !== undefined && sid === nativeSessionId) rememberSettings(payload)
        if (type === 'request.cancel') askHandler?.cancel(payload.id)
        // Only a transport failure makes cards unanswerable. Hermes also emits session-level
        // application errors (a failed compression, say) on a healthy socket, and closing the
        // handler there would silently ignore every later question for the rest of the connection.
        if (type === 'error' && client?.closed) askHandler?.close()
      })
      askHandler = createServerRequestHandler({ client, sessionId: () => nativeSessionId, log,
        askClarify: (params, cancellation) => askHermesClarify(
          deps.askQuestions?.() ?? unavailableQuestions(), deps.askAgent?.(), params, cancellation),
        askApproval: (params, cancellation) => askHermesApproval(
          deps.askQuestions?.() ?? unavailableQuestions(), deps.askAgent?.(), params, cancellation) })
      stopQuestions = client.onServerRequest(askHandler)
      return client
    })().finally(() => { connecting = undefined })
    return connecting
  }
  const verifyModel = info => {
    const route = config.modelRoute
    // A conversation created before model ids were stable still spells the registration inside its
    // native route. That is the same model, so the check compares identities: refusing here would
    // make every existing conversation unusable, and the native route adopts the canonical spelling
    // at the next explicit selection.
    if (route && (canonicalModelId(info?.model) !== canonicalModelId(route.model)
      || (info.provider && info.provider !== route.provider))) {
      throw new Error('Hermes did not preserve the selected model route; no prompt was sent')
    }
  }
  const applyReasoning = async (gateway, effort, restore = false) => {
    const params = { key: 'reasoning', session_id: nativeSessionId }
    if (restore) await gateway.request('config.set', { ...params, value: effort, scope: 'session' })
    const actual = await gateway.request('config.get', params)
    if (actual?.value !== effort) throw new Error('Hermes did not preserve the selected reasoning effort; no prompt was sent')
    if (settings) settings.reasoningEffort = actual.value
  }
  /**
   * Let Hermes expand each `/name` gesture into its own skill message.
   *
   * Hermes owns that rendering (command.dispatch builds the block, the resource paths and the
   * remaining instruction as one message), so pshermes must not reproduce it. Each gesture is
   * dispatched on its own because Hermes only reads a leading `/name` from the argument: passing
   * a second gesture as that argument expands it only when the first name happened to resolve.
   * A name Hermes does not know contributes nothing, and the owner's words are sent unchanged.
   */
  const dispatchSkillText = async (gateway, text, gestures) => {
    const names = gestures.filter(name => typeof name === 'string' && name)
    if (names.length === 0) return undefined
    // Skill names are `[a-z0-9]+(-[a-z0-9]+)*` (see SKILL_GESTURE), so they carry no regex
    // metacharacter and the instruction is simply what followed the gestures.
    const remaining = names.reduce((carry, name) => carry.replace(new RegExp(`(^|\\s)/${name}(?=\\s|$)`), ' '), text).trim()
    const expansions = []
    let instructionCarried = false
    for (const name of names) {
      try {
        // The instruction rides on the first dispatch that succeeds, so an unknown leading name
        // cannot cost it, and no second "the user has provided…" block is embedded.
        const arg = instructionCarried ? '' : remaining
        const reply = await gateway.request('command.dispatch', { session_id: nativeSessionId, name, arg })
        if (reply?.type !== 'skill' || typeof reply.message !== 'string' || !reply.message) continue
        // Paired with its name: a skipped gesture must not shift the chips of the ones after it.
        expansions.push({ name, message: reply.message })
        if (arg) instructionCarried = true
      } catch {
        // A dispatch that fails must not cost the owner their message or the other skills.
      }
    }
    // An instruction no expansion carried still has to reach Hermes.
    if (expansions.length === 0) return undefined
    const bodies = expansions.map(entry => entry.message)
    if (!instructionCarried && remaining) bodies.push(remaining)
    return { text: bodies.join('\n\n'), expansions }
  }
  const history = async gateway => {
    const params = { session_id: nativeSessionId }
    // `count` is the number of stored history rows and `messages` is the projection of those rows,
    // so a smaller `messages` is the projection doing its job (merging, hiding), not truncation.
    // The fingerprint therefore covers the projection itself, and nothing is fetched to pad it.
    return gateway.request('session.history', params)
  }
  const prepare = async gateway => {
    nativePreparing ??= (async () => {
      const { events } = await ctx.sessionQuery.readSession(sessionId)
      meterPreviouslyAvailable = Boolean(events.findLast(event => event.type === 'request/context')?.data.contextWindow)
      const saved = mappings?.get(sessionId)
      if (saved?.pending) throw new Error('Previous Hermes turn outcome is unknown; recovery required, no resend')
      if (saved) {
        const resumed = await gateway.request('session.resume', { session_id: saved.storedId, lazy: true, inline_images: false })
        const storedId = resumed.stored_session_id ?? resumed.session_key ?? resumed.info?.stored_session_id
        if (storedId !== saved.storedId || typeof resumed.session_id !== 'string'
          || resumed.running || resumed.inflight?.streaming || resumed.auto_continue || resumed.queued) {
          throw new Error('Hermes resume identity or idle state was not verified; recovery required')
        }
        nativeSessionId = resumed.session_id
        nativeStoredId = storedId
        resumedSession = true
        rememberSettings(resumed.info)
        verifyModel(resumed.info)
        if (historyFingerprint(await history(gateway)) !== saved.fingerprint) {
          throw new Error('Hermes canonical history changed; view reconciliation required before sending')
        }
      } else {
        if (mappings && events.some(event => event.type === 'user/message')) {
          throw new Error('This view has no verified Hermes mapping; explicit recovery required')
        }
        const route = config.modelRoute
        const created = await gateway.request('session.create', { cwd: session.header?.cwd,
          ...(route ? { model: route.model, provider: route.provider } : {}),
          ...(route?.reasoningEffort === undefined ? {} : { reasoning_effort: route.reasoningEffort }),
        })
        nativeSessionId = created?.session_id
        nativeStoredId = created?.stored_session_id
        if (typeof nativeSessionId !== 'string') throw new Error('Hermes returned no native session id')
        rememberSettings(created.info)
        verifyModel(created.info)
        if (mappings) {
          if (typeof created.stored_session_id !== 'string' || !created.stored_session_id) {
            throw new Error('Hermes returned no durable session id')
          }
          await mappings.put(sessionId, { storedId: created.stored_session_id,
            fingerprint: historyFingerprint(await history(gateway)), pending: false })
        }
      }
      if (config.modelRoute?.reasoningEffort !== undefined) {
        await applyReasoning(gateway, config.modelRoute.reasoningEffort, Boolean(saved))
      }
    })().catch(error => { nativePreparing = undefined; throw error })
    await nativePreparing
  }
  const checkpoint = async gateway => {
    if (!mappings) return
    const fingerprint = historyFingerprint(await history(gateway))
    await mappings.update(sessionId, current => ({ ...current, fingerprint, pending: false }))
  }
  const cancel = (cause = { kind: 'user' }) => {    if (!running || cancelCause) return
    cancelCause = cause
    if (!submitted) return
    void client.request('session.interrupt', { session_id: nativeSessionId }).catch(error => {
      rejectActive?.(error)
      client.close()
    })
  }
  const submit = async request => {
    if (request.signal?.aborted) return
    // An apply restarts the backend, which would kill this turn and leave its outcome unknown, so a
    // message admitted while one is publishing is refused instead of lost.
    if (deps.applyEngine?.isApplying?.()) throw refuse('Configuration apply is running; the message was not sent')
    if (running) throw refuse('Hermes turn is already running')
    const prepared = await prepareInput({ sessionId, content: request.content ?? [], signal: request.signal })
    const text = prepared.text
    // A citation normalized to `@label` only for the model; the owner's text is what is stored.
    const durableText = request.original === undefined ? text
      : (request.original ?? []).filter(part => part?.type === 'text' && typeof part.text === 'string')
        .map(part => part.text).join('\n') || text
    // Hermes resolves a leading `/name` itself, so the gesture stays in the text pshermes sends:
    // stripping it here would leave the name unresolvable and swallow the owner's command.
    const kept = text
    // No preamble of pshermes's own: the owner's words reach Hermes as they were written, and a
    // leading `/name` is expanded by Hermes itself rather than by a pshermes-rendered block.
    let prompt
    if (!text.trim()) throw refuse('prompt content must include non-whitespace text')
    running = true
    // The baseline survives between turns: it is the session total as of the last turn's end.
    cancelCause = request.signal?.aborted ? request.signal.reason ?? { kind: 'user' } : undefined
    submitted = false
    const onAbort = () => cancel(request.signal.reason ?? { kind: 'user' })
    request.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const gateway = await start(request.signal)
      await prepare(gateway)
      // Built here because expansion is Hermes's own call and needs the live session.
      const dispatched = await dispatchSkillText(gateway, text, request.gestures ?? [])
      const spoken = dispatched?.text ?? kept
      // A cited conversation follows the human message, exactly where dsh puts its snapshot.
      prompt = [...(request.instructions ?? []), spoken, ...(request.references ?? []),
        omittedNotice(request.notices)].filter(Boolean).join('\n\n')
      verifyModel(settings)
      if (config.modelRoute?.reasoningEffort !== undefined) await applyReasoning(gateway, config.modelRoute.reasoningEffort)
      if (cancelCause) return
      const saved = mappings?.get(sessionId)
      if (saved && (saved.pending || historyFingerprint(await history(gateway)) !== saved.fingerprint)) {
        throw new Error('Hermes history is unverified or changed; reconciliation required before sending')
      }
      if (lastTurn === undefined) {
        const { events } = await ctx.sessionQuery.readSession(sessionId)
        lastTurn = events.reduce((last, event) => event.type === 'turn/start' ? Math.max(last, event.data.turn) : last, 0)
      }
      const turn = lastTurn + 1
      let started = false
      let closed = false
      const startTurn = () => {
        if (started) return
        session.append('turn/start', { turn })
        started = true
        lastTurn = turn
        clearWindow()
        session.append('user/message', { id: randomUUID(), role: 'user',
          source: { kind: 'user', rpcId: request.requestId },
          // dsh renders admitted attachments from these parts; text alone hides them.
          // The durable message keeps the owner's original text, including citation URIs.
          content: [{ type: 'text', text: durableText },
            ...(request.content ?? []).filter(part => part.attachment && (part.type === 'image' || part.type === 'file'))],
        }, { surfaceOp: 'append' })
        // Hermes' own expansion is what sits behind the skill chip on this harness.
        appendSkillInvocations(session, request, dispatched?.expansions)
        appendReferences(session, request)
      }
      const publish = frame => emit({ ...frame, revision: ++revision })
      const frames = []
      let cursor = usageBaseline ?? (resumedSession ? null : { calls: 0, input: 0, output: 0 })
      const matchesRequest = (u, delta) => cursor && Number.isSafeInteger(cursor.calls) && u?.calls === cursor.calls + 1
        && delta?.input > 0 && u.context_used === delta.input && u.context_source === 'provider_usage'
        && u.context_estimated !== true && Number.isSafeInteger(u.context_max) && u.context_max > 0
        && typeof u.model === 'string' && u.model.length > 0 && u.input === u.prompt && !u.cache_hit_pct
      const projection = createProjection({ session, turn, nativeSessionId, startTurn, emit: frame => frames.push(frame) })
      const project = async action => {
        action()
        if (mappings) {
          const snapshot = projection.snapshot()
          // Persist before publishing: an observed prefix must survive Host death.
          if (snapshot) await mappings.update(sessionId, current => ({ ...current, checkpoint: snapshot }))
          else if (frames.some(frame => frame.type === 'end' && frame.outcome.kind === 'committed')) {
            await ctx.sessions.flush(session)
            await mappings.update(sessionId, current => {
              const { checkpoint: _checkpoint, ...settled } = current
              return settled
            })
          }
        }
        const committed = new Set(frames.filter(frame => frame.type === 'end' && frame.outcome.kind === 'committed').map(frame => frame.attemptId))
        for (const frame of frames.splice(0)) {
          // Settlement already published the durable message; never append its live chunks afterward.
          if (frame.type === 'end' || !committed.has(frame.attemptId)) publish(frame)
        }
      }
      const closeTurn = async reason => {
        if (!started || closed) return
        projection.closeStep()
        session.append('turn/end', { turn, usageAccounting: projection.accounting(), reason })
        closed = true
        await ctx.sessions.flush(session)
      }
      let sampledTool = false
      let scopedFinal = false
      let stopEvents
      let eventQueue = Promise.resolve()
      try {
        const reply = await new Promise((resolve, reject) => {
          let terminal = false
          const fail = error => { if (!terminal) { terminal = true; reject(error) } }
          rejectActive = fail
          stopEvents = gateway.onEvent((type, payload, sid) => {
            if (terminal || (sid !== undefined && sid !== nativeSessionId)) return
            let reading
            if (mappings && !sampledTool && sid === nativeSessionId && type === 'tool.start'
              && typeof payload.tool_id === 'string' && payload.tool_id && typeof payload.name === 'string' && payload.name && cursor) {
              sampledTool = true
              // A delayed status RPC is optional telemetry, never a reason to fail or indefinitely stall the turn.
              reading = gateway.request('session.usage', { session_id: sid }, 500).catch(() => undefined)
            }
            const handle = async () => {
              if (terminal) return
              if (type === 'message.complete') {
                scopedFinal = sid === nativeSessionId
                if (payload.status === 'interrupted') {
                  terminal = true
                  resolve({ ...payload, interrupted: true })
                } else if (payload.status === 'error') fail(new Error(payload.error ?? payload.failure_reason ?? 'hermes turn error'))
                else { terminal = true; resolve(payload) }
              } else if (type === 'error') fail(new Error(payload.message ?? 'hermes reported an error'))
              else {
                const u = reading && await reading
                if (terminal) return
                const delta = u && turnUsageDelta(u, cursor)
                const matched = u && matchesRequest(u, delta)
                await project(() => projection.accept(type, payload, matched ? delta : undefined))
                if (matched) cursor = u
              }
            }
            if (mappings) eventQueue = eventQueue.then(handle).catch(fail)
            else void handle().catch(fail)
          })
          void (async () => {
            if (mappings) await mappings.update(sessionId, current => ({ ...current, pending: true }))
            if (terminal || disposed) return
            if (cancelCause) { terminal = true; resolve({ interrupted: true }); return }
            submitted = true
            for (const image of prepared.images) {
              await gateway.request('image.attach_bytes', { session_id: nativeSessionId, content_base64: image.data })
            }
            await gateway.request('prompt.submit', { session_id: nativeSessionId, text: prompt })
          })().catch(fail)
        })
        if (reply.interrupted) {
          if (submitted) {
            startTurn()
            usageBaseline = undefined
            resumedSession = true
          }
          await project(() => projection.abort(cancelCause ?? { kind: 'user' }))
          await closeTurn({ kind: 'aborted', reason: cancelCause ?? { kind: 'user' } })
        } else {
          // Hermes reports session-cumulative usage on message.complete (agent.session_input_tokens
          // and friends). Only the difference belongs on this attempt, and it is labelled a
          // difference because it is not the provider's own per-attempt figure.
          // Without a baseline the cumulative count belongs to the whole session, so a resumed
          // turn reports no figure instead of claiming the session's history as its own.
          const delta = cursor ? turnUsageDelta(reply.usage, cursor) : undefined
          // The cumulative count at the end of this turn is the baseline for the next one, so a
          // resumed runtime compares against what Hermes had already spent.
          usageBaseline = undefined
          resumedSession = true // No future turn may restart accounting at zero after a missing reading.
          if (typeof reply.usage?.input === 'number' && typeof reply.usage?.output === 'number') {
            usageBaseline = { input: reply.usage.input, output: reply.usage.output, calls: reply.usage.calls,
              ...(delta?.cumulativeCacheRead === undefined ? {} : { cacheRead: delta.cumulativeCacheRead }) }
          }
          if (scopedFinal && !reply.response_reused && matchesRequest(reply.usage, delta)) {
            startTurn()
            session.append('request/context', { provider: settings?.provider ?? 'hermes', model: reply.usage.model, contextWindow: reply.usage.context_max })
            meterPreviouslyAvailable = true
          }
          await project(() => projection.complete({ ...reply, usage: delta, usageSource: 'delta' }))
          await closeTurn({ kind: 'completed' })
        }
        await checkpoint(gateway)
      } catch (error) {
        try {
          await eventQueue
          if (submitted) { usageBaseline = undefined; resumedSession = true }
          try { await project(() => projection.fail(error)) }
          finally { await closeTurn({ kind: 'error', error: { code: 'UNKNOWN', message: String(error?.message ?? error) } }) }
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Hermes turn and settlement both failed', { cause: error })
        }
        throw error
      } finally {
        stopEvents?.()
        rejectActive = undefined
      }
    } catch (error) {
      // A refusal before the native hand-off left the prompt undelivered, so the caller may keep it.
      if (!submitted) error.notDispatched = true
      throw error
    } finally {
      request.signal?.removeEventListener('abort', onAbort)
      running = false
      const dispatched = submitted
      submitted = false
      if (!dispatched) await prepared.cleanup().catch(() => {})
    }
  }
  const supervise = async () => {
    if (disposed) return
    // A turn waiting on a lost backend would otherwise keep the session busy forever.
    if (rejectActive && (!client || client.closed || backend?.exited?.())) {
      rejectActive(new Error('Hermes backend exited during the turn; outcome is unknown, no retry'))
    }
    try {
      if (!client || client.closed || backend?.exited?.()) await start()
      retryMs = 500
      outage = false
    } catch (error) {
      if (!outage) deps.onError?.(error)
      outage = true
      retryMs = Math.min(retryMs * 2, 30_000)
    }
    if (!disposed) {
      monitor = setTimeout(supervise, outage ? retryMs : 2000)
      monitor.unref?.()
    }
  }
  monitor = setTimeout(supervise, 2000)
  monitor.unref?.()
  return { start, submit, cancel,
    /** Hermes steers only when its own busy-input mode says steer; pshermes never rewrites that setting. */
    async steer() {
      throw new Error('Hermes steering requires display.busy_input_mode=steer; queued follow-ups are supported instead')
    },
    /**
     * Ask Hermes to compress the conversation.
     *
     * As with Pi, compaction rewrites native history, so the fingerprint is taken from a
     * verified read afterwards. A refusal keeps the view needing reconciliation.
     */
    async compact() {
      const saved = mappings?.get(sessionId)
      if (saved?.pending) throw new Error('Hermes has an unknown-outcome turn; recovery required before compaction')
      if (disposed || running) throw new Error('Hermes is disposed or busy running a turn')
      running = true
      try {
        // start() only connects the gateway; prepare() is what resumes or creates the native
        // conversation and verifies its identity and fingerprint, so compression needs both.
        const connected = await start()
        await prepare(connected)
        if (mappings?.get(sessionId)?.pending) throw new Error('Hermes has an unknown-outcome turn; recovery required before compaction')
        // prepare() is memoised, so an already-prepared view skips its verification. Compaction
        // rewrites history, so the current native identity is compared here too: an unrelated
        // change must be reconciled rather than absorbed by the post-compaction fingerprint.
        if (historyFingerprint(await history(connected)) !== mappings?.get(sessionId)?.fingerprint) {
          throw new Error('Hermes canonical history changed; view reconciliation required before compaction')
        }
        // Compression rewrites native history. A Host that dies between the rewrite and the saved
        // fingerprint would leave a view that can neither send nor be discarded, so the
        // unknown-outcome marker is set first and cleared only by a committed fingerprint.
        await mappings.update(sessionId, current => ({ ...current, pending: true }))
        const commit = async () => {
          // Written after prepare(), so a mapping it created is not overwritten by the pre-start one.
          const fingerprint = historyFingerprint(await history(connected))
          await mappings.update(sessionId, current => ({ ...current, fingerprint, pending: false }))
        }
        try {
          const result = await connected.request('session.compress', { session_id: nativeSessionId })
          clearWindow()
          await commit()
          return { compacted: true, ...(result ?? {}) }
        } catch (error) {
          // Whether or not the rewrite landed, the fingerprint has to follow what is on disk; when
          // even that cannot be read the marker stays and the owner has the discard route.
          try { await commit() } catch { /* recovery is the owner's decision, not an assumption */ }
          throw error
        }
      } finally { running = false }
    },
    /** Owner-declared abandonment: never native proof that the prompt was undelivered. */
    discard: () => (async () => {
      const saved = mappings?.get(sessionId)
      if (!saved?.pending) throw new Error('No unknown-outcome Hermes turn to discard')
      if (disposed || running) throw new Error('Hermes is disposed or busy running a turn')
      running = true
      try {
        const gateway = await start()
        const resumed = await gateway.request('session.resume', { session_id: saved.storedId, lazy: true, inline_images: false })
        const storedId = resumed.stored_session_id ?? resumed.session_key ?? resumed.info?.stored_session_id
        if (storedId !== saved.storedId || typeof resumed.session_id !== 'string'
          || resumed.running || resumed.inflight?.streaming || resumed.auto_continue || resumed.queued) {
          throw new Error('Hermes native session identity changed or is not idle; cannot discard')
        }
        nativeSessionId = resumed.session_id
        nativeStoredId = storedId
        resumedSession = true
        rememberSettings(resumed.info)
        await closeUnfinishedTurn(ctx, session, sessionId)
        // Adopt the current native history as the baseline so this view can continue; any
        // unobserved divergence stays an acknowledged gap (ADR-0130), never a settled turn.
        const fingerprint = historyFingerprint(await history(gateway))
        const at = Date.now()
        await mappings.update(sessionId, current => {
          const { checkpoint: prefix, ...rest } = current
          return { ...rest, fingerprint, pending: false,
            abandoned: { at, reason: 'abandoned by user', ...(prefix ? { checkpoint: prefix } : {}) } }
        })
        deps.inheritedPending?.delete(sessionId)
        return { discarded: true }
      } finally { running = false }
    })(),
    /** Owner-chosen model change inside the same native session; verified before the view follows it. */
    async setModel(selection) {
      if (disposed || running) throw new Error('Hermes is disposed or busy running a turn')
      const model = selection?.model
      const provider = selection?.provider
      if (typeof model !== 'string' || !model || typeof provider !== 'string' || !provider) throw new Error('Choose a model and its provider')
      if (mappings?.get(sessionId)?.pending) throw new Error('Hermes turn outcome is unknown; reconciliation required before changing model')
      // The target model's levels, not the ones the model being replaced declared.
      const allowed = selection.efforts ?? config.efforts ?? ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
      const effort = selection.reasoningEffort
      if (effort !== undefined && !allowed.includes(effort)) throw new Error('Unsupported reasoning effort')
      running = true
      try {
        const gateway = await start()
        await prepare(gateway)
        // Compare raw rows across the switch: its hidden marker can change the display/export representation.
        const snapshot = async () => {
          const current = await history(gateway)
          const fingerprint = historyFingerprint(current)
          if (historyFingerprint(await history(gateway)) !== fingerprint) {
            throw new Error('Hermes history changed during model selection; reconciliation required')
          }
          return { fingerprint, messages: current.messages }
        }
        const before = await snapshot()
        const saved = mappings?.get(sessionId)
        if (saved && (saved.pending || saved.fingerprint !== before.fingerprint)) {
          throw new Error('Hermes history is unverified or changed; reconciliation required before changing model')
        }
        // The provider travels in the value: Hermes reads it from there, and keeps the change session-scoped.
        // Snapshot the model this session runs BEFORE the switch: a session.info arriving during the
        // config.set await would otherwise rewrite `settings` and become the baseline the readback compares.
        const previousModel = typeof settings?.model === 'string' && settings.model ? settings.model : undefined
        // The switch appends a native model-switch marker. A Host lost between it and the saved
        // fingerprint would leave a view that can neither send nor be discarded, so the switch is
        // marked unknown-outcome first and cleared by the verified fingerprint.
        if (saved) await mappings.update(sessionId, current => ({ ...current, pending: true }))
        const reply = await gateway.request('config.set', { key: 'model', session_id: nativeSessionId,
          value: `${model} --provider ${provider} --session`,
          confirm_expensive_model: selection.confirmExpensive === true })
        // An expensive pick is not applied until the owner confirms it.
        if (reply?.confirm_required === true) {
          const error = new Error(reply.confirm_message || 'This model needs an explicit confirmation')
          error.code = 'pshermes/model-confirm'
          throw error
        }
        // A running session would only stash the pick for the next turn.
        if (reply?.deferred === true) throw new Error('Hermes deferred the model change; no change was made')
        // Read the live session back: the acknowledgement is not the effective model.
        // No matching live row, or one that names another model, is not evidence of the switch.
        //
        // Except on a never-prompted session: it has no persisted sessions row yet, so Hermes's own
        // marker write FK-fails (a harmless upstream WARNING) and active_list keeps naming the
        // creation model until the first prompt seals the session. A row that still names the model
        // this session was running BEFORE the switch is that in-place switch -- the one Hermes logged
        // as 'Model switched in-place' -- and not evidence of a failed one; the acknowledgement above
        // plus that log semantics is what confirms it. `previousModel` is that pre-switch model, snapshotted
        // before any await, so a mid-flight session.info cannot rewrite what this guard compares; an
        // unestablished (absent, null or empty) previous model disables the exception entirely.
        // Every other gate still applies, and no row at all or a row naming a third model stays a refusal.
        const live = await gateway.request('session.active_list', {})
        const row = (live?.sessions ?? []).find(item => item?.id === nativeSessionId || item?.session_key === nativeStoredId)
        const unsealedSwitch = before.messages.length === 0 && previousModel !== undefined && row?.model === previousModel
        if (row?.model !== model && !unsealedSwitch) throw new Error('Hermes model change was not confirmed')
        const view = mappings?.views().find(([id]) => id === sessionId)?.[1]
        if (!view) throw new Error('Hermes view is unavailable')
        // Hermes already runs this model: the view follows it before the fallible reasoning step,
        // and later reasoning selections must offer the new model's levels.
        if (settings) settings = { ...settings, model, provider }
        clearWindow()
        config.efforts = allowed
        const target = effort ?? (allowed.includes(config.modelRoute?.reasoningEffort) ? config.modelRoute.reasoningEffort : allowed[0])
        const settleRoute = async reasoningEffort => {
          const modelRoute = { model, provider, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }
          config.modelRoute = modelRoute
          if (settings) settings.reasoningEffort = reasoningEffort
          await mappings.updateView(sessionId, current => ({ ...current, modelRoute }))
        }
        await settleRoute(target)
        if (target !== undefined) {
          try { await applyReasoning(gateway, target, true) } catch {
            // The model switch stands; the effort did not. Record the effort Hermes actually runs,
            // or the next prompt would be refused by its own effort check.
            let observed
            try { observed = (await gateway.request('config.get', { key: 'reasoning', session_id: nativeSessionId }))?.value } catch {}
            await settleRoute(typeof observed === 'string' && allowed.includes(observed) ? observed : undefined)
          }
        }
        const after = await snapshot()
        if (JSON.stringify(before.messages) !== JSON.stringify(after.messages)) {
          const marker = after.messages.at(-1)
          const prefix = '[System: The active model for this chat has changed to '
          const previous = before.messages.filter(row => !(row.role === 'user' && row.display_kind === 'model_switch'
            && typeof row.content === 'string' && row.content.startsWith(prefix)))
          if (marker?.role !== 'user' || marker.display_kind !== 'model_switch'
            || marker.content !== `${prefix}${model} via provider ${provider}. From this point forward, use this runtime metadata when answering questions about what model/provider is active.]`
            || JSON.stringify(previous) !== JSON.stringify(after.messages.slice(0, -1))) {
            throw new Error('Hermes history changed beyond the model-switch marker; reconciliation required')
          }
        }
        if (saved) await mappings.update(sessionId, current => ({ ...current, fingerprint: after.fingerprint, pending: false }))
        return { ...config.modelRoute }
      } catch (error) {
        // An in-process failure leaves nothing unknown: the Host is here to report it, and the view
        // keeps the model it actually ran. The marker therefore survives only when the process dies
        // between the native switch and the saved fingerprint -- the case discard exists for.
        if (mappings?.get(sessionId)?.pending) {
          try { await mappings.update(sessionId, current => ({ ...current, pending: false })) } catch { /* the marker stays */ }
        }
        throw error
      } finally { running = false }
    },
    async setReasoning(effort, levels) {
      if (!config.modelRoute) throw new Error('Unsupported reasoning effort')
      if (disposed || running) throw new Error('Hermes is disposed or busy running a turn')
      running = true
      try {
        const level = effort ?? (await (await start()).request('config.get', { key: 'reasoning' })).value
        // A live catalog can supersede the entry used when this view was mounted.
        const allowed = levels ?? config.efforts ?? ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
        if (!allowed.includes(level)) throw new Error('Unsupported reasoning effort')
        if (nativeSessionId || mappings?.get(sessionId)) {
          const gateway = await start()
          await prepare(gateway)
          await applyReasoning(gateway, level, true)
        }
        const view = mappings?.views().find(([id]) => id === sessionId)?.[1]
        if (!view) throw new Error('Hermes view is unavailable')
        const modelRoute = { ...config.modelRoute, reasoningEffort: effort }
        await mappings.updateView(sessionId, current => ({ ...current, modelRoute }))
        config.modelRoute = modelRoute
        return { reasoningEffort: effort }
      } finally { running = false }
    },
    /** The Hermes slash catalog for this conversation, minus its skill commands. */
    async listCommands() {
      if (disposed) return []
      const gateway = await start()
      await prepare(gateway)
      return hermesCommands(await gateway.request('commands.catalog', { session_id: nativeSessionId }))
    },
    /** Run one Hermes slash command on this conversation and return its text output. */
    runCommand: (name, rawInput, signal) => (async () => {
      if (disposed || running) throw new Error('Hermes is busy or disposed')
      running = true
      try {
        const gateway = await start()
        await prepare(gateway)
        const saved = mappings?.get(sessionId)
        if (saved && (saved.pending || historyFingerprint(await history(gateway)) !== saved.fingerprint)) {
          throw new Error('Hermes history or outcome is unknown; reconciliation required before commands')
        }
        signal?.throwIfAborted()
        const command = `/${name}${rawInput ?? ''}`
        const reply = await gateway.request('slash.exec', { session_id: nativeSessionId, command })
        if (typeof reply?.output === 'string') return reply.output
        if (typeof reply === 'string') return reply
        throw new Error('Hermes returned no text; this command may require its native UI')
      } finally { running = false }
    })(),
    async readSettings() {
      const saved = mappings?.get(sessionId)
      const discarded = saved?.abandoned ? { discarded: saved.abandoned } : {}
      if (!disposed && !running && saved?.pending) return { status: 'unavailable', recoveryRequired: true, ...discarded,
        ...(saved.checkpoint ? { checkpoint: saved.checkpoint } : {}),
      }
      if (disposed || (client && client.closed) || backend?.exited?.()) return { status: 'unavailable', ...discarded }
      if (!nativeSessionId && !mappings?.get(sessionId)) return { status: 'not-started',
        ...(config.modelRoute ? { selectedModel: config.modelRoute.model } : {}),
        ...(config.modelRoute?.reasoningEffort === undefined ? {} : { selectedReasoningEffort: config.modelRoute.reasoningEffort }),
      }
      const gateway = await start()
      await prepare(gateway)
      if (config.modelRoute && settings && !settings.reasoningEffort) {
        const actual = await gateway.request('config.get', { key: 'reasoning', session_id: nativeSessionId })
        if (typeof actual?.value === 'string' && actual.value.length <= 256) settings.reasoningEffort = actual.value
      }
      return settings ? { ...settings, ...discarded } : { status: 'unavailable', ...discarded }
    },
    dispose() {
      disposed = true
      clearTimeout(monitor)
      rejectActive?.(new Error('hermes adapter disposed'))
      askHandler?.close()
      stopQuestions?.()
      stopInfo?.()
      client?.close()
      backend?.stop()
    },
  }
}
