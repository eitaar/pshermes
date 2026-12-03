import { createHash, randomUUID } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import { startPi } from './pi-rpc.js'
import { createProjection } from './projection.js'
import { closeUnfinishedTurn } from './session-close.js'
import { piCommands } from './runtime-commands.js'
import { appendSkillInvocations, withoutSkillGestures } from './skill-invocation.js'
import { appendReferences, omittedNotice } from './session-reference.js'
import { prepareContent } from './attachments.js'

export function piHistoryFingerprint(history, includeIdlePlanState = false) {
  if (!Array.isArray(history?.entries) || !('leafId' in history)) throw new Error('Incomplete Pi history')
  const planStates = history.entries.filter(entry => entry.type === 'custom' && entry.customType === 'plan-mode-state')
  // shortcut: only untouched Plan Mode defaults are neutral; review other states before admitting them.
  const untouchedPlan = !includeIdlePlanState && planStates.every(entry => entry.data?.enabled === false && entry.data?.awaitingAction === false
    && Object.keys(entry.data).length === 2)
  // Observation records arrive after settlement; Plan Mode also writes its defaults on shutdown.
  const metadata = new Map(history.entries.filter(entry => entry.type === 'custom' && (entry.customType === 'om.observations.recorded'
    || (untouchedPlan && entry.customType === 'plan-mode-state')))
    .map(entry => [entry.id, entry.parentId]))
  const parent = start => {
    const seen = new Set()
    let cursor = start
    while (metadata.has(cursor)) {
      if (seen.has(cursor)) throw new Error('Incomplete Pi history: cyclic metadata')
      seen.add(cursor)
      cursor = metadata.get(cursor)
    }
    return cursor
  }
  const entries = history.entries.filter(entry => !metadata.has(entry.id)).map(entry => ({ ...entry, parentId: parent(entry.parentId) }))
  const leafId = parent(history.leafId)
  if (leafId !== null && !entries.some(entry => entry.id === leafId)) throw new Error('Incomplete Pi history: missing leaf')
  return createHash('sha256').update(JSON.stringify({ entries, leafId })).digest('hex')
}
const content = message => (Array.isArray(message.content) ? message.content : [])
  .filter(part => part.type === 'text' || part.type === 'thinking')
  .map(part => ({ type: part.type === 'thinking' ? 'reasoning' : 'text', text: part.text ?? part.thinking ?? '' }))

/** A startup-pending row is exempt only while no child of this Host is associated with it. */
export function isInheritedPiWorkOnly(id, row, inheritedPending, pendingChildren) {
  if (!row?.pending || !inheritedPending?.has(id) || pendingChildren.has(row.storedId)) return false
  try { return inheritedPending.get(id)() === false } catch { return false }
}

/** A warm child per Pi conversation. Unknown outcomes are never replayed. */
export function createPiRuntime(ctx, config, deps, emit) {
  const id = config.sessionId
  const session = ctx.sessions.get(id)
  const mappings = deps.mappings
  // Only this Host can attest to the process behind a pending native session, including on remount.
  const pendingChildren = deps.pendingChildren ?? new Map()
  // A refusal that happens before the native hand-off leaves the prompt undelivered and replayable.
  const refuse = message => Object.assign(new Error(message), { notDispatched: true })
  const prepareInput = async request => {
    try { return await prepareContent(ctx, request) } catch (error) { error.notDispatched = true; throw error }
  }
  // Bare `dsh web` has no projected environment; the auth extension only reads this variable.
  const registryDirectory = config.modelRegistryDir ?? process.env.PSHERMES_MODEL_CONFIG_DIR
  const dialogs = new Map()
  const removeDialog = id => {
    const dialog = dialogs.get(id)
    if (!dialog) return
    dialogs.delete(id)
    clearTimeout(dialog.timer)
    dialog.lifetime.abort()
  }
  const closeDialogs = () => { for (const id of dialogs.keys()) removeDialog(id) }
  let client
  // Mount may replace the live getter, never add an exemption not captured at startup.
  if (deps.inheritedPending?.has(id)) deps.inheritedPending.set(id, () => Boolean(client))
  let opening
  let unresolvedCleanup
  let status = 'not-started'
  let running = false
  // Steering is legal only while an admitted native prompt is actually live.
  let steerable = false
  // Accepted corrections wait for their native user-message boundary so durable order stays truthful.
  const acceptedSteers = []
  let disposed = false
  let state
  let rejectActive
  let onOutput
  let recoveryRequired = false
  // Only a failed admission leaves no working child, so only it can be repaired by route alone.
  let admissionFailed = false
  let startFailure
  // The last system prompt Pi reported rendering, and whether that is current.
  let observedContext
  const replyable = error => String(error?.code ?? error?.message ?? error)
    .slice(0, 400).replace(/(token|key|secret)=[^\s&]+/gi, '$1=redacted')
  let revision = 0
  const route = () => config.modelRoute
  let mayHaveWindow = false
  const clearWindow = () => {
    if (!mayHaveWindow) return
    session.append('request/context', { provider: route().provider, model: route().model })
    mayHaveWindow = false
  }
  // The mounted entry carries the levels this model accepts on this harness.
  const allowed = () => config.efforts ?? []
  const history = async savedFingerprint => {
    let entries = await client.request('get_entries')
    if (!Array.isArray(entries?.entries) || !('leafId' in entries)) throw new Error('Incomplete Pi history')
    const fingerprint = piHistoryFingerprint(entries)
    // Migrate only an exact legacy snapshot, allowing neutral metadata appended since it.
    while (savedFingerprint && fingerprint !== savedFingerprint) {
      if (piHistoryFingerprint(entries, true) === savedFingerprint) return savedFingerprint
      const tail = entries.entries.at(-1)
      if (!tail || entries.leafId !== tail.id) break
      const previous = { entries: entries.entries.slice(0, -1), leafId: tail.parentId }
      if (piHistoryFingerprint(previous) !== fingerprint) break
      entries = previous
    }
    return fingerprint
  }
  const verifyState = value => {
    if (value.sessionId !== mappings.get(id).storedId || value.isStreaming || value.isCompacting || value.pendingMessageCount
      || value.model?.id !== route().model || value.model?.provider !== route().provider) {
      throw new Error('Pi identity, selected model or idle state was not preserved; no prompt sent')
    }
  }
  const localModel = () => config.pi?.localModels && route()?.provider === 'pshermes'
  const declaredCapabilities = () => config.pi?.capabilities === undefined ? {} : { capabilities: config.pi.capabilities }
  const bindEffortModel = async effort => {
    // Catalog refresh replaces the descriptor, not the model held by the active Pi session.
    if (localModel() && effort !== 'off' && state.model.thinkingLevelMap?.[effort] == null) {
      await client.request('set_model', { provider: route().provider, modelId: route().model })
      state = await client.request('get_state')
      verifyState(state)
    }
  }
  const start = (recovering = false) => {
    if (disposed || mappings.deletion?.(id)) return Promise.reject(new Error('Pi adapter disposed or deletion is pending'))
    if (opening && (status === 'starting' || !unresolvedCleanup)) return opening
    const previous = opening
    if (previous && (steerable || mappings.get(id)?.pending || recoveryRequired)) {
      return Promise.reject(refuse('Pi configuration changed; recovery is required before restarting'))
    }
    status = 'starting'
    const open = async () => {
      // A failed spawn may still own a live child even though it never returned a client.
      if (unresolvedCleanup) {
        try { await unresolvedCleanup.confirmStopped() }
        catch { throw refuse('The previous Pi child could not be confirmed stopped; no prompt sent') }
        unresolvedCleanup = undefined
      }
      if (previous) await previous.catch(() => {})
      if (client) {
        // A closed RPC pipe is not proof that the old credential can no longer be used.
        try { await client.closeAndWait() }
        catch { throw refuse('Pi child exit could not be verified; no prompt sent') }
        client = undefined
        observedContext = undefined
        status = 'starting'
      }
      if (!route()) throw new Error('Choose a configured Pi model')
      let saved = mappings.get(id)
      if (saved?.pending && !recovering) throw new Error('Previous Pi outcome is unknown; recovery required, no resend')
      const pi = config.pi
      const environment = { ...pi?.environment }
      mayHaveWindow = Boolean(saved)
      if (!saved) {
        const view = await ctx.sessionQuery.readSession(id)
        if (view.events.some(event => event.type === 'user/message')) throw new Error('Pi view has no verified native mapping')
        saved = { storedId: randomUUID(), fingerprint: '', pending: false }
        await mappings.put(id, saved)
      }
      client = await (deps.startPi ?? startPi)({ cwd: session.header.cwd, sessionId: saved.storedId,
        modelRoute: route(), ...pi,
        environment: { ...environment,
          ...(registryDirectory ? { PSHERMES_MODEL_CONFIG_DIR: registryDirectory } : {}),
        },
        onUI: request => {
          if (!['select', 'confirm', 'input', 'editor'].includes(request.method)) {
            let text
            switch (request.method) {
              case 'notify': text = request.message; break
              case 'setWidget': text = request.widgetLines?.join('\n'); break
              case 'setStatus': text = request.statusText; break
              case 'set_editor_text': text = request.text; break
            }
            onOutput?.(text, request.notifyType === 'error')
            return
          }
          const lifetime = new AbortController()
          const dialog = { ...request, lifetime }
          dialogs.set(request.id, dialog)
          if (request.timeout) {
            dialog.timer = setTimeout(() => removeDialog(request.id), request.timeout)
            dialog.timer.unref?.()
          }
          if (deps.askUI) void Promise.resolve().then(() => deps.askUI(request, lifetime.signal))
            .then(response => lifetime.signal.aborted ? undefined : respondUI({ id: request.id, ...response }, true))
            .catch(async error => {
              if (lifetime.signal.aborted) return
              deps.onError?.(error)
              onOutput?.(`Pi question: ${error.message}`, true)
              try { await respondUI({ id: request.id, cancelled: true }) }
              catch (failure) { deps.onError?.(failure) }
            })
        },
        // A retiring child's exit must not invalidate the replacement's in-progress startup.
        onExit: error => { if (status !== 'starting') status = 'unavailable'; closeDialogs(); rejectActive?.(error) },
        // The observed system prompt is display evidence, never a gate on the turn.
        onContext: report => { observedContext = report },
      })
      if (recovering && saved.pending) pendingChildren.set(saved.storedId, client.closeAndWait?.bind(client))
      if (disposed) { client.close(); throw new Error('Pi adapter disposed') }
      state = await client.request('get_state')
      verifyState(state)
      if (saved.fingerprint && !recovering && await history(saved.fingerprint) !== saved.fingerprint) { recoveryRequired = true; throw new Error('Pi canonical history changed; reconciliation required') }
      // A live-only default has no mounted entry to carry its levels, so the live catalog is the
      // only source; a model without reasoning levels still accepts the one Pi always has.
      let rows
      const liveRows = async () => {
        // The declarations travel with every catalog read: the child keeps no plan of its own, so a
        // refresh without them rebuilds the bootstrap descriptor's generic limits.
        rows ??= await client.request('pshermes/pi-models', { refresh: true, ...declaredCapabilities() })
        return rows
      }
      const liveLevels = async () => (await liveRows())?.find(row => row.id === route().model)?.levels
      if (localModel() && allowed().length === 0) config.efforts = await liveLevels() ?? ['off']
      const effort = route().reasoningEffort ?? allowed()[0]
      if (localModel() && effort && effort !== 'off') {
        const levels = await liveLevels()
        if (levels) config.efforts = levels
      }
      if (!allowed().includes(effort)) throw new Error('Pi model requires an explicitly configured thinking level')
      // The child starts on the published row, which names one protocol for every model; the
      // refresh replaces the provider's descriptor, not the model this session already holds. So a
      // model that speaks another protocol keeps the wrong one until it is rebound here, whatever
      // its thinking level is.
      if (localModel()) {
        // The refresh is what replaces the descriptor; rebinding before it reselects the unchanged
        // bootstrap model, and a declared model with its ordinary effort never triggers the
        // branches above.
        await liveRows()
        await client.request('set_model', { provider: route().provider, modelId: route().model })
        state = await client.request('get_state')
        verifyState(state)
      }
      await client.request('set_thinking_level', { level: effort })
      state = await client.request('get_state')
      if (state.thinkingLevel !== effort) throw new Error('Pi did not preserve the thinking level')
      const fingerprint = await history()
      const sessionFile = state.sessionFile
      await mappings.update(id, current => ({ ...current, fingerprint,
        ...(typeof sessionFile === 'string' && sessionFile ? { sessionFile } : {}) }))
      status = 'ready'
      admissionFailed = false
      return client
    }
    // Track the cached attempt through failure cleanup, not the lifetime of its child.
    opening = open().catch(caught => {
      let error = caught
      if (error.code === 'pi/cleanup-unconfirmed') {
        unresolvedCleanup = { confirmStopped: error.confirmStopped }
        const saved = mappings.get(id)
        if (recovering && saved?.pending) pendingChildren.set(saved.storedId, error.confirmStopped)
        error = refuse('The previous Pi child could not be confirmed stopped; no prompt sent')
      }
      status = 'unavailable'
      startFailure = replyable(error)
      client?.close()
      throw error
    })
    return opening
  }
  // Settlement must keep the abandoned record; only the active checkpoint is retired.
  const settle = async () => {
    const fingerprint = await history()
    const storedId = state.sessionId
    await mappings.update(id, current => {
      const { checkpoint: _checkpoint, ...rest } = current
      return { ...rest, storedId, fingerprint, pending: false }
    })
  }
  // Only dsh's native composer may supply a typed alternative to a select; the legacy HTTP route stays strict.
  const respondUI = async (input, allowCustom = false) => {
    const request = dialogs.get(input.id)
    if (!request || typeof input.cancelled !== 'boolean'
      || (!input.cancelled && (request.method === 'confirm' ? typeof input.confirmed !== 'boolean'
        : typeof input.value !== 'string' || input.value.length > 100_000
          || (request.method === 'select' && !allowCustom && !request.options?.includes(input.value))))) throw new Error('Pi dialog is no longer available or response is invalid')
    removeDialog(request.id)
    let response = { value: input.value }
    if (input.cancelled) response = { cancelled: true }
    else if (request.method === 'confirm') response = { confirmed: input.confirmed }
    await client.respond({ id: request.id, ...response })
  }
  return {
    start: () => start(), respondUI,
    async readLocalModels(refresh) {
      // Inspect only the current child. Opening a picker must not start or recover a conversation.
      if (!config.pi?.localModels || status !== 'ready' || disposed || mappings.deletion?.(id)) return
      const child = client
      const request = 'pshermes/pi-models'
      const declared = declaredCapabilities()
      if (!refresh) return child.request(request, declared)
      return child.request(request, { ...declared, refresh: !running && !recoveryRequired && !mappings.get(id)?.pending })
    },
    async prepareDeletion() {
      if (running) throw new Error('Pi work must be inactive before deletion')
      disposed = true
      status = 'unavailable'
      closeDialogs()
      await opening?.catch(() => {})
      if (client) {
        if (!client.closed) verifyState(await client.request('get_state'))
        if (typeof client.closeAndWait !== 'function') throw new Error('Pi child exit cannot be verified')
        await client.closeAndWait()
      }
    },
    async readSettings() {
      if (mappings.deletion?.(id)) return { status: 'unavailable', deletionPending: true }
      const saved = mappings.get(id)
      const discarded = saved?.abandoned ? { discarded: saved.abandoned } : {}
      if ((saved?.pending || recoveryRequired) && !running) return { status: 'unavailable', recoveryRequired: true, ...discarded, checkpoint: saved?.checkpoint }
      if (!disposed && !running && (!opening || (status !== 'starting' && unresolvedCleanup))) void start().catch(() => {})
      return { status, model: state?.model?.id, provider: state?.model?.provider, reasoningEffort: state?.thinkingLevel,
        selectedModel: route()?.model, selectedReasoningEffort: route()?.reasoningEffort ?? allowed()[0],
        observedAt: Date.now(), ...discarded, ...(status === 'unavailable' && startFailure ? { startFailure } : {}),
        // Display evidence: Pi reports what it rendered, so this is observed, not inferred.
        ...(observedContext ? { nativeContext: { systemPrompt: observedContext.systemPrompt,
          toolNames: observedContext.toolNames, capturedAt: observedContext.capturedAt,
          truncated: observedContext.truncated === true } } : {}),
        dialogs: [...dialogs.values()].map(({ id, method, title, message, options, prefill, placeholder }) =>
          ({ id, method, title, message, options, prefill, placeholder })) }
    },
    /**
     * Ask Pi to compact the conversation.
     *
     * Compaction rewrites native history, so the fingerprint is re-established from a verified
     * read afterwards rather than assumed unchanged. A refusal leaves the view needing
     * reconciliation instead of being rebaselined blind.
     */
    async compact() {
      const saved = mappings.get(id)
      if (saved?.pending || recoveryRequired) throw new Error('Pi has an unknown-outcome turn; recovery required before compaction')
      if (running || disposed) throw new Error('Pi is busy or disposed')
      running = true
      try {
        // Awaiting start() also waits for an opening already in progress; skipping it would let
        // compaction run before startup verified the native identity and history.
        await start()
        // Compaction rewrites history, so an unrelated change must be reconciled first rather
        // than absorbed by the post-compaction fingerprint.
        const identity = await history()
        if (identity !== mappings.get(id).fingerprint) {
          recoveryRequired = true
          throw new Error('Pi history changed; reconciliation required before compaction')
        }
        const result = await client.request('compact')
        clearWindow()
        const fingerprint = await history()
        await mappings.update(id, current => ({ ...current, fingerprint }))
        return { compacted: true, ...(result ?? {}) }
      } finally { running = false }
    },
    /** Owner-declared abandonment; never proof that Pi did not run the turn. */
    discard: () => (async () => {
      const saved = mappings.get(id)
      if (!saved?.pending && !recoveryRequired) throw new Error('No unknown-outcome Pi turn to discard')
      if (running || disposed) throw new Error('Pi is busy or disposed')
      running = true
      try {
        // Explicit recovery must not reuse a failed startup or its closed child.
        await opening?.catch(() => {})
        // Only skip an unreachable predecessor. A failed recovery may already own a child of this Host.
        const inheritedOnly = isInheritedPiWorkOnly(id, saved, deps.inheritedPending, pendingChildren)
        if (!inheritedOnly && (saved?.pending || client)) {
          const retire = saved?.pending ? pendingChildren.get(saved.storedId) : client.closeAndWait?.bind(client)
          if (!retire) throw refuse('The previous Pi child exit cannot be verified; recovery is required')
          try { await retire() } catch { throw refuse('The previous Pi child exit could not be verified; retry recovery') }
        }
        client = undefined
        opening = undefined
        await start(true)
        await closeUnfinishedTurn(ctx, session, id)
        const fingerprint = await history()
        const at = Date.now()
        await mappings.update(id, current => {
          const { checkpoint, ...rest } = current
          return { ...rest, fingerprint, pending: false,
            abandoned: { at, reason: 'abandoned by user', ...(checkpoint ? { checkpoint } : {}) } }
        })
        deps.inheritedPending?.delete(id)
        pendingChildren.delete(saved.storedId)
        recoveryRequired = false
        return { discarded: true }
      } finally { running = false }
    })(),
    /** Owner-chosen model change inside the same native session; verified before the view follows it. */
    async setModel(selection) {
      // A route the previous attempt could not open must not be refused by that attempt's flag.
      const retrying = admissionFailed && !mappings.get(id)?.pending && selection?.provider !== undefined
      if (running || disposed || (recoveryRequired && !retrying) || mappings.get(id)?.pending) throw new Error('Pi is busy or recovery is required')
      const model = selection?.model
      const provider = selection?.provider
      if (typeof model !== 'string' || !model || typeof provider !== 'string' || !provider) throw new Error('Choose a model and its provider')
      const efforts = selection.efforts ?? allowed()
      const effort = selection.reasoningEffort ?? efforts[0]
      if (!efforts.includes(effort)) throw new Error('Unsupported Pi thinking level')
      if (retrying) {
        // The previous route could not be admitted, so its route, view and levels were already
        // persisted. Nothing was switched natively; restoring the route is the whole recovery.
        const modelRoute = { model, provider, reasoningEffort: effort }
        config.modelRoute = modelRoute
        await mappings.updateView(id, current => ({ ...current, modelRoute }))
        config.efforts = efforts
        recoveryRequired = false
        admissionFailed = false
        startFailure = undefined
        return { ...config.modelRoute }
      }
      const persist = async modelRoute => {
        config.modelRoute = modelRoute
        await mappings.updateView(id, current => ({ ...current, modelRoute }))
      }
      running = true
      try {
        await start()
        state = await client.request('get_state')
        verifyState(state)
        if (await history() !== mappings.get(id).fingerprint) {
          recoveryRequired = true
          throw new Error('Pi history changed; reconciliation required before changing model')
        }
        await client.request('set_model', { provider, modelId: model })
        state = await client.request('get_state')
        // A vendor that keeps its old model must not leave the view claiming the new one.
        if (state.model?.id !== model || state.model?.provider !== provider) {
          recoveryRequired = true
          throw new Error('Pi model change was not confirmed; reconciliation required')
        }
        // Native already runs this model: the view, the route and the target's levels follow it
        // before any remaining step can fail, and so the effort is target-valid ahead of a restart.
        config.efforts = efforts
        const modelRoute = { model, provider, reasoningEffort: effort }
        await persist(modelRoute)
        clearWindow()
        // set_model appends a native entry; checkpoint it before any restart, or start() compares
        // that new history with the pre-switch fingerprint and refuses the switch that caused it.
        {
          const fingerprint = await history()
          await mappings.update(id, current => ({ ...current, fingerprint }))
        }
        await client.request('set_thinking_level', { level: effort })
        state = await client.request('get_state')
        if (state.thinkingLevel !== effort) throw new Error('Pi thinking level was not confirmed')
        {
          const fingerprint = await history()
          await mappings.update(id, current => ({ ...current, fingerprint }))
        }
        return { ...modelRoute }
      } finally { running = false }
    },
    async setReasoning(effort, levels = allowed()) {
      if (running || disposed || recoveryRequired || mappings.get(id)?.pending) throw new Error('Pi is busy or recovery is required')
      const level = effort ?? levels[0]
      if (!levels.includes(level)) throw new Error('Unsupported Pi thinking level')
      running = true
      try {
        await start()
        state = await client.request('get_state')
        verifyState(state)
        if (await history() !== mappings.get(id).fingerprint) {
          recoveryRequired = true
          throw new Error('Pi history changed; reconciliation required before changing effort')
        }
        await bindEffortModel(level)
        await client.request('set_thinking_level', { level })
        state = await client.request('get_state')
        if (state.thinkingLevel !== level) throw new Error('Pi thinking level was not confirmed')
        const modelRoute = { ...route(), reasoningEffort: level }
        await mappings.updateView(id, current => ({ ...current, modelRoute }))
        config.modelRoute = modelRoute
        {
          const fingerprint = await history()
          await mappings.update(id, current => ({ ...current, fingerprint }))
        }
        return { reasoningEffort: level }
      } finally { running = false }
    },
    submit: request => (async () => {
      if (request.signal?.aborted) return
      if (running || disposed) throw refuse('Pi is busy or disposed')
      if (recoveryRequired || mappings.get(id)?.pending) throw refuse('Previous Pi history or outcome is unknown; recovery required, no resend')
      running = true
      let prepared
      try {
        prepared = await prepareInput({ sessionId: id, content: request.content, signal: request.signal })
        const text = prepared.text
        // A citation normalized to `@label` only for the model; the owner's text is what is stored.
        const durableText = request.original === undefined ? text
          : (request.original ?? []).filter(part => part?.type === 'text' && typeof part.text === 'string')
            .map(part => part.text).join('\n') || text
        // Skill instructions stay separate from the owner's unchanged human message.
        const kept = request.gestures?.length ? withoutSkillGestures(text, request.gestures) : text
        // Instructions lead, so no leading `/name` survives for Pi to re-parse as its own command.
        // A cited conversation follows the human message, exactly where dsh puts its snapshot.
        // A citation that could not be read is named, so the model never assumes it saw that context.
        const prompt = [request.instructions?.length ? request.instructions.join('\n\n') : undefined,
          request.instructions?.length ? (kept || 'Follow the skill instructions above.') : text,
          ...(request.references ?? []), omittedNotice(request.notices)].filter(part => part !== undefined && part !== '').join('\n\n')
        if (!text.trim()) throw refuse('Pi needs nonempty text')
        let stopEvents
        let queue = Promise.resolve()
        let projection
        let attemptId
        let index = 0
        let stopRequested = false
        let awaitingPrompt = false
        let dispatched = false
        let terminal = false
        // Usage of the attempt this turn settles, or undefined when Pi reported none.
        let lastDurationMs
        let lastUsage
        const output = []
        let outputSize = 0
        let outputError = false
        let outputTruncated = false
        const collectOutput = (text, isError = false) => {
          outputError ||= isError
          if (typeof text !== 'string' || !text.trim()) return
          const clean = stripVTControlCharacters(text)
          const part = clean.slice(0, 100_000 - outputSize)
          outputTruncated ||= part.length < clean.length
          if (part) output.push(part)
          outputSize += part.length
        }
        const abort = () => {
          stopRequested = true
          for (const id of dialogs.keys()) void respondUI({ id, cancelled: true }).catch(error => rejectActive?.(error))
          if (client && status === 'ready') void client.request('clear_queue').then(() => client.request('abort')).then(() => {
            // Native abort does not cancel an extension command's awaited handler.
            if (awaitingPrompt && !terminal) rejectActive?.(new Error('Pi input stopped before acknowledgement; outcome is unknown, recovery required, no resend'))
          }).catch(error => rejectActive?.(error))
        }
        request.signal?.addEventListener('abort', abort, { once: true })
        try {
          await start()
          if (disposed || request.signal?.aborted || stopRequested) return
          state = await client.request('get_state')
          verifyState(state)
          if (await history() !== mappings.get(id).fingerprint) { recoveryRequired = true; throw new Error('Pi history changed; no prompt sent') }
          const { events } = await ctx.sessionQuery.readSession(id)
          const turn = events.reduce((last, event) => event.type === 'turn/start' ? Math.max(last, event.data.turn) : last, 0) + 1
          let started = false
          const startTurn = () => {
            if (started) return
            started = true
            session.append('turn/start', { turn })
            clearWindow()
            // dsh's Trajectory reads the system prompt from this event; without it Pi's
            // request header and system nodes stay empty even though Pi rendered one.
            if (observedContext?.systemPrompt) {
              // The step must already be open: dsh's v4 decoder refuses a durable message that
              // does not match an open turn and step, which makes the whole log unreadable.
              projection.openStep()
              // dsh's v4 decoder requires a producer-owned source kind on every durable message and
              // refuses 'plugin'; 'system-prompt' is the kind dsh itself uses for the rendered prompt.
              session.append('system/message', { turn, step: 1, message: { id: randomUUID(), role: 'system',
                source: { kind: 'system-prompt' },
                content: [{ type: 'text', text: observedContext.systemPrompt }] } }, { surfaceOp: 'append' })
            }
            session.append('user/message', { id: randomUUID(), role: 'user', source: { kind: 'user', rpcId: request.requestId },
              // dsh renders admitted attachments from these parts; text alone hides them.
              // The durable message keeps the owner's original text, including citation URIs.
              content: [{ type: 'text', text: durableText },
                ...(request.content ?? []).filter(part => part.attachment && (part.type === 'image' || part.type === 'file'))] },
            { surfaceOp: 'append' })
            appendSkillInvocations(session, request)
            appendReferences(session, request)
          }
          const frames = []
          projection = createProjection({ session, turn, startTurn, nativeSessionId: state.sessionId, harness: 'pi', emit: frame => frames.push(frame) })
          const publish = async action => {
            action()
            const checkpoint = projection.snapshot()
            if (checkpoint) await mappings.update(id, current => ({ ...current, checkpoint }))
            else if (frames.some(frame => frame.type === 'end')) {
              await ctx.sessions.flush(session)
              await mappings.update(id, current => {
                const { checkpoint: _checkpoint, ...rest } = current
                return rest
              })
            }
            const committed = new Set(frames.filter(frame => frame.type === 'end' && frame.outcome.kind === 'committed').map(frame => frame.attemptId))
            for (const frame of frames.splice(0)) {
              // The durable message already contains these chunks; sending them late rewinds dsh's event cursor.
              if (frame.type !== 'end' && committed.has(frame.attemptId)) continue
              if (frame.type === 'start') { attemptId = frame.attemptId; index = 0 }
              if (frame.index !== undefined) index = frame.index
              emit({ ...frame, revision: ++revision })
              if (frame.type === 'end') attemptId = undefined
            }
          }
          let failure
          let aborted = false
          onOutput = collectOutput
          await new Promise((resolve, reject) => {
            rejectActive = reject
            stopEvents = client.onEvent(record => {
              queue = queue.then(async () => {
                if (terminal) return
                if (record.type === 'extension_error') collectOutput(record.error ?? 'Pi extension command failed', true)
                else if (record.type === 'message_end' && record.message.role === 'custom' && record.message.display !== false) {
                  collectOutput(typeof record.message.content === 'string' ? record.message.content
                    : record.message.content?.filter(part => part.type === 'text').map(part => part.text).join('\n'))
                }
                else if (record.type === 'message_start' && record.message.role === 'user') {
                  const steered = acceptedSteers.shift()
                  if (steered) session.append('user/message', { id: randomUUID(), role: 'user',
                    source: { kind: 'user', rpcId: steered.rpcId }, content: [{ type: 'text', text: steered.text }] }, { surfaceOp: 'append' })
                  else startTurn()
                }
                else if (record.type === 'message_update') {
                  const update = record.assistantMessageEvent
                  if (update.type === 'text_delta' || update.type === 'thinking_delta') await publish(() => projection.accept(
                    update.type === 'text_delta' ? 'message.delta' : 'reasoning.delta', { text: update.delta }))
                } else if (record.type === 'message_end' && record.message.role === 'assistant') {
                  const message = record.message
                  failure = message.stopReason === 'error' ? new Error(message.errorMessage ?? 'Pi provider error') : undefined
                  aborted = message.stopReason === 'aborted'
                  // A usage-less final attempt must not reuse the previous attempt's pressure.
                  lastUsage = message.usage
                  // Pi measures the model call itself, so this is native, not a receipt time.
                  if (typeof message.durationMs === 'number') lastDurationMs = message.durationMs
                  await publish(() => {
                    // Kept before any settle: a tool-only or failing attempt settles through a path
                    // that would otherwise drop the usage and duration this message reported.
                    projection.observe({ usage: message.usage, durationMs: message.durationMs })
                    projection.replaceContent(content(message))
                    if (aborted) projection.abort()
                    else if (failure) projection.fail(failure)
                    else projection.accept('message.interim', { text: content(message).filter(part => part.type === 'text').map(part => part.text).join(''), usage: message.usage, durationMs: message.durationMs })
                  })
                } else if (record.type === 'auto_retry_start') {
                  // Pi decided to retry; report it so dsh opens a new usage slot. pshermes adds no
                  // retry of its own, so this is observation only.
                  await publish(() => projection.retrying())
                } else if (record.type === 'tool_execution_start') await publish(() => projection.accept('tool.start', {
                  tool_id: record.toolCallId, name: record.toolName, args: record.args }))
                else if (record.type === 'tool_execution_end') {
                  const resultText = record.result?.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? ''
                  // dsh's stock workspace-changes observes this session's tool/result and turn events,
                  // so a changed-files summary needs no Pi-side evidence of its own.
                  await publish(() => projection.accept('tool.complete', {
                    tool_id: record.toolCallId, name: record.toolName,
                    result: { is_error: record.isError }, result_text: resultText,
                  }))
                }
                else if (record.type === 'agent_settled') {
                  steerable = false
                  // An auth extension aborts the loop after provider failure; that is not a user Stop.
                  aborted = !failure && (aborted || record.aborted)
                  await publish(() => {
                    if (aborted) projection.abort()
                    else if (failure) projection.fail(failure)
                    else projection.complete({ response_reused: true, usage: lastUsage, durationMs: lastDurationMs })
                  })
                  if (started) {
                    projection.closeStep()
                    if (!aborted && !failure && Number.isSafeInteger(lastUsage?.input)
                      && lastUsage.input + (lastUsage.cacheRead ?? 0) + (lastUsage.cacheWrite ?? 0) > 0) {
                      const stats = await client.request('get_session_stats').catch(() => undefined)
                      const usage = stats?.contextUsage
                      // Pi reports null tokens after compaction until another measured response.
                      if (stats?.sessionId === state.sessionId && Number.isFinite(usage?.tokens)
                        && Number.isSafeInteger(usage.contextWindow) && usage.contextWindow > 0) {
                        session.append('request/context', { provider: route().provider, model: route().model, contextWindow: usage.contextWindow })
                        mayHaveWindow = true
                      }
                    }
                    let reason = { kind: 'completed' }
                    if (aborted) reason = { kind: 'aborted', reason: { kind: 'user' } }
                    else if (failure) reason = { kind: 'error', error: { code: 'UNKNOWN', message: failure.message } }
                    session.append('turn/end', { turn, usageAccounting: projection.accounting(), reason })
                    await ctx.sessions.flush(session)
                  }
                  state = await client.request('get_state')
                  verifyState(state)
                  await settle()
                  terminal = true
                  resolve()
                }
              }).catch(reject)
            })
            void (async () => {
              await mappings.update(id, current => ({ ...current, pending: true }))
              pendingChildren.set(state.sessionId, client.closeAndWait?.bind(client))
              if (disposed || terminal) return
              if (request.signal?.aborted || stopRequested) {
                await mappings.update(id, current => ({ ...current, pending: false })); resolve(); return
              }
              awaitingPrompt = true
              dispatched = true
              const reply = await client.request('prompt', { message: prompt,
                ...(prepared.images.length ? { images: prepared.images } : {}) })
              awaitingPrompt = false
              steerable = reply?.disposition === 'started'
              if (terminal) return
              if (reply?.disposition === 'handled') {
                await queue
                // Extension commands may start independent work: require idle before clearing uncertainty.
                state = await client.request('get_state')
                verifyState(state)
                await settle()
                terminal = true
                resolve()
              } else if (reply?.disposition !== 'started') reject(new Error('Pi did not start this input; reconciliation required'))
            })().catch(reject)
          })
          if (failure) collectOutput(failure.message, true)
          return { kind: outputError ? 'error' : 'success',
            text: output.join('\n\n') + (outputTruncated ? '\n\n[Command output truncated after 100,000 characters.]' : '') }
        } catch (error) {
          terminal = true
          steerable = false
          acceptedSteers.length = 0
          await queue.catch(() => {})
          if (attemptId) emit({ type: 'end', attemptId, index, revision: ++revision, outcome: { kind: 'abandoned' } })
          // A refusal before the native hand-off left the prompt undelivered, so the caller may keep it.
          if (!dispatched) error.notDispatched = true
          // An exit/timeout is not native completion. Keep pending and its display checkpoint.
          if (mappings.get(id)?.pending) { status = 'unavailable'; client?.close() }
          throw error
        } finally {
          steerable = false
          acceptedSteers.length = 0
          closeDialogs()
          stopEvents?.()
          if (state && !mappings.get(id)?.pending) pendingChildren.delete(state.sessionId)
          rejectActive = undefined
          onOutput = undefined
          request.signal?.removeEventListener('abort', abort)
          if (!dispatched) await prepared.cleanup().catch(() => {})
          prepared = undefined
        }
      } finally {
        try { await prepared?.cleanup().catch(() => {}) }
        finally { running = false }
      }
    })(),
    /** A correction injected into the live turn instead of waiting for the next one. */
    steer: request => (async () => {
      if (!steerable || disposed) throw new Error('Pi has no admitted turn to steer')
      const content = request.content ?? []
      if (!content.length || content.some(part => part.type !== 'text')) throw new Error('Pi can only steer with text')
      const text = content.map(part => part.text).join('')
      if (!text.trim()) throw new Error('Pi needs nonempty steer text')
      if (request.signal?.aborted) return
      // Register first: Pi may emit the native boundary before the acknowledgement returns.
      const record = { text, rpcId: request.requestId }
      acceptedSteers.push(record)
      let reply
      try { reply = await client.request('prompt', { message: text, streamingBehavior: 'steer' }) } catch (error) {
        const index = acceptedSteers.indexOf(record)
        if (index >= 0) acceptedSteers.splice(index, 1)
        throw error
      }
      if (reply?.disposition !== 'started') {
        const index = acceptedSteers.indexOf(record)
        if (index >= 0) acceptedSteers.splice(index, 1)
        throw new Error('Pi did not accept the steering input')
      }
    })(),
    /** Pi's own slash commands for this conversation; its skills stay in the skill menu. */
    async listCommands() {
      if (disposed) return []
      await start()
      if (disposed || !client) return []
      return piCommands(await client.request('get_commands'))
    },
    /** Run one Pi slash command. Pi expands its own commands from the prompt text. */
    async runCommand(name, rawInput, signal) {
      if (disposed) throw new Error('Pi adapter disposed')
      const text = `/${name}${rawInput ?? ''}`
      const result = await this.submit({ requestId: randomUUID(), content: [{ type: 'text', text }], signal })
      if (!result) return { kind: 'error', text: 'Pi command cancelled before submission' }
      return { ...result, text: result.text || `/${name} completed; Pi returned no text (terminal-only UI is not available over RPC).` }
    },
    dispose() { disposed = true; status = 'unavailable'; rejectActive?.(new Error('Pi adapter disposed')); client?.close(); closeDialogs() },
  }
}
