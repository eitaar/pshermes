import { hostModule } from './host-modules.js'
import { createInbox } from './inbox.js'
import { createRuntime } from './runtime.js'
import { mountSkillCatalog } from './skill-catalog.js'
import { mountRuntimeCommands } from './runtime-commands.js'
import { invokedSkillNames, skillInstructions } from './skill-invocation.js'
import { readMentions, referenceContext } from './session-reference.js'
import { askPiQuestion } from './pi-questions.js'

/** A narrow native-runtime handle, not a replacement dsh inference loop. */
export async function mountAgent(ctx, config, deps) {
  const label = deps.label ?? 'Hermes'
  const { createScope } = deps.scope ?? await hostModule('@deepseek-ai/dsh-scope')
  const { agentEvents } = deps.events ?? await hostModule('@deepseek-ai/dsh-agent')
  const session = ctx.sessions.get(config.sessionId) ?? await new Promise(resolve => {
    ctx.on('session/created', candidate => { if (candidate.id === config.sessionId) resolve(candidate) })
  })
  if (ctx.agents.get(session.id)) throw new Error(`${label} session ${session.id} is already owned`)
  let status = 'idle'
  let pending
  // The Host's inbox projection is the queue: the WebUI renders and mutates it, and a remount restores it.
  const inbox = createInbox({ session, label,
    read: () => ctx.sessionProjections.snapshot(session, ['inbox']).values.inbox?.['next-turn'] })
  let idle = Promise.resolve()
  // One native model switch at a time: a turn must not start while the route is still changing.
  let switching
  let disposed = false
  let wakeAfterMaintenance = false
  let cancellation
  let refreshCommands
  let commandCatalog
  let askUI
  let askService
  const unsupported = () => { throw new Error(`${label} Agent supports text followup and Stop; this operation is unsupported`) }
  const validate = message => {
    if (!message?.content?.length || message.content.some(part => !['text', 'image', 'file'].includes(part.type))
      || !message.content.some(part => part.type !== 'text' || part.text.trim())) unsupported()
  }
  const dispatchNext = () => {
    if (disposed || status !== 'idle' || !inbox.nextTurn.length) return
    // Claim durably first: a crash after this point must never replay the message.
    begin(inbox.claim(), true)
  }
  function begin(message, claimed = false) {
    pending = message
    status = 'running'
    let refused = false
    cancellation = new AbortController()
    const signal = cancellation.signal
    // A `/name` gesture must reach the external model as skill instructions;
    // the native pre-step hook that normally does this never runs here.
    idle = Promise.resolve()
      .then(async () => {
        // A selection that landed with this message has to finish switching before the turn starts;
        // both runtimes refuse a submit while they are changing route.
        // Re-read the chain after every settle: a selection queued while this waited owns the route now.
        for (let awaited = switching; awaited !== undefined; awaited = switching) {
          // A refused switch is a pre-dispatch refusal: the message must stay replayable, not vanish.
          await awaited.catch(cause => {
            const refusal = cause instanceof Error ? cause : new Error(String(cause))
            refusal.notDispatched = true
            throw refusal
          })
        }
        const skillDeps = { cwd: session.header?.cwd }
        if (deps.skill) skillDeps.skill = deps.skill
        // Pi needs pshermes to render the skill body; Hermes resolves a leading `/name` itself
        // through command.dispatch in the runtime. Hermes still needs the gesture name, so only
        // the rendered instructions are skipped here.
        const asked = deps.nativeSkillResolution
          ? { instructions: [], names: invokedSkillNames(message.content) }
          : await skillInstructions(ctx, agent, message.content, signal, skillDeps)
        // A cited conversation must reach the external model as its snapshot; the native
        // pre-step hook that normally does this never runs here.
        // The durable human message keeps the owner's original text and its citation URIs;
        // only the model-facing text is normalized to `@label`.
        let cited = { references: [], parts: message.content, original: message.content }
        if ((message.content ?? []).some(part => part?.type === 'text' && typeof part.text === 'string'
          && part.text.includes('dsh-session:'))) {
          try {
            cited = await readMentions(message.content, deps.reference ? { reference: deps.reference } : {})
          } catch (error) {
            // A malformed mention must not send a prompt that hides it.
            error.notDispatched = true
            throw error
          }
        }
        const quoted = cited.references.length
          ? await referenceContext(ctx, cited.references, signal, deps.reference ? { reference: deps.reference } : {})
          : { blocks: [], included: [], unavailable: [] }
        // A citation that could not be read must reach the model and the owner, not vanish.
        const notices = quoted.unavailable.map(entry => `${entry.label}: ${entry.reason}`)
        for (const notice of notices) deps.onError?.(new Error(`Cited conversation omitted: ${notice}`))
        // Pi answers `handled` to a leading `/name`, so the prompt must not keep the gesture.
        return runtime.submit({ requestId: message.source.rpcId ?? message.id, content: cited.parts, signal,
          original: cited.original, notices, instructions: asked.instructions, gestures: asked.names,
          references: quoted.blocks, included: quoted.included })
      })
      .catch(error => {
        // A refusal before the native hand-off means the message is still undelivered: keep it pending.
        if (error.notDispatched) {
          // Only a message already claimed out of the queue must go back; a fresh refusal leaves no trace.
          if (claimed) inbox.prepend('next-turn', message)
          refused = true
        }
        dispatch.emit('agent/error', { error })
      })
      .finally(() => { pending = undefined; status = 'idle'
        // A lazily started runtime only knows its command catalog once it ran.
        void refreshCommands?.()
        if (!disposed && !refused && inbox.nextTurn.length) { dispatchNext(); return }
        dispatch.emit('agent/status', { status }) })
    dispatch.emit('agent/status', { status })
  }
  // dsh keeps its picker selection in its own modelSelection projection and expects this Agent to
  // record it there; a selection dsh never recorded cannot be sent or shown.
  const recordedSelection = () => {
    let value
    try { value = ctx.sessionProjections.snapshot(session, ['modelSelection']).values.modelSelection } catch { return undefined }
    const choice = value?.next ?? value?.lastUsed
    return choice && typeof choice.provider === 'string' && typeof choice.model === 'string' ? choice : undefined
  }
  const sameSelection = (a, b) => a !== undefined && a.provider === b.provider && a.model === b.model
    && a.reasoningEffort === b.reasoningEffort
  // Recording without switching: a harness endpoint that already applied the change only needs dsh's
  // selection to stop naming the previous model.
  const recordSelection = selection => {
    if (!selection || typeof selection.provider !== 'string' || typeof selection.model !== 'string') return
    const next = { provider: selection.provider, model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }) }
    if (sameSelection(recordedSelection(), next)) return
    session.append('model/selection', next)
  }
  const agent = {
    id: session.id, session, options: {},
    // dsh validates image modality against the session's model before admission.
    model: {
      current: () => recordedSelection() ?? (config.modelRoute
        ? { provider: config.modelRoute.provider, model: config.modelRoute.model } : undefined),
      // dsh calls select synchronously and never awaits it, so the route change is started here and
      // a failure is reported as an Agent error instead of disappearing.
      select(selection) {
        if (!selection || typeof selection.provider !== 'string' || typeof selection.model !== 'string') return
        const next = { provider: selection.provider, model: selection.model,
          ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }) }
        if (sameSelection(recordedSelection(), next)) return
        recordSelection(next)
        if (!config.modelRoute?.provider) return
        // Consecutive selections queue behind the running switch: both runtimes refuse a second
        // setModel while the first is still changing route.
        const chained = (switching ?? Promise.resolve()).catch(() => {}).then(async () => {
          // Decided here, not at enqueue time: an earlier switch in this chain moves the route, and
          // only the route at execution time says whether this selection still changes anything.
          const route = config.modelRoute
          const effortChanged = next.reasoningEffort !== undefined && next.reasoningEffort !== route?.reasoningEffort
          if (next.model === route?.model && !effortChanged) return
          // Hermes speaks one protocol per provider row, so the target model - not the route being
          // replaced - decides which row the switch names. Its own levels decide what effort is
          // legal, or an effort from the replaced model would be accepted or refused by mistake.
          const provider = await deps.nativeProviderFor?.(next.model) ?? route?.provider
          const efforts = await deps.effortsFor?.(next.model)
          const confirmed = await runtime.setModel?.({ model: next.model, provider,
            ...(Array.isArray(efforts) && efforts.length ? { efforts } : {}),
            ...(next.reasoningEffort === undefined ? {} : { reasoningEffort: next.reasoningEffort }) })
          // A harness that confirmed a different effort than requested is the truth; recording the
          // request instead would leave dsh showing an effort the session never ran.
          const effort = confirmed?.reasoningEffort
          if (typeof effort === 'string' && effort !== next.reasoningEffort
            && sameSelection(recordedSelection(), next)) {
            recordSelection({ provider: next.provider, model: next.model, reasoningEffort: effort })
          }
          return confirmed
        })
        switching = chained
        void chained.catch(error => {
          // A later selection superseded this one, so its own outcome owns the recording now.
          if (!sameSelection(recordedSelection(), next)) return
          // The native route did not change, so the recording must not claim it did; a retry then
          // differs from the recorded route again instead of being deduplicated away.
          const confirmed = config.modelRoute
          session.append('model/selection', confirmed
            ? { provider: next.provider, model: confirmed.model, ...(confirmed.reasoningEffort === undefined ? {} : { reasoningEffort: confirmed.reasoningEffort }) }
            : next)
          dispatch.emit('agent/error', { error })
        }).finally(() => { if (switching === chained) switching = undefined })
      },
    },
    get status() { return status === 'maintenance' ? 'idle' : status },
    // dsh renders and mutates the same durable queue this Agent will dispatch.
    inbox,
    followup(message) {
      if (disposed) throw new Error(`${label} Agent disposed`)
      validate(message)
      if (status !== 'idle') {
        inbox.append('next-turn', message)
        if (status === 'maintenance') wakeAfterMaintenance = true
        return
      }
      // A restored queue drains first, so a fresh message cannot overtake it.
      if (inbox.nextTurn.length) { inbox.append('next-turn', message); dispatchNext(); return }
      // A refused admission must leave no durable pending state behind.
      begin(message)
    },
    cancel(cause, { keepInbox } = {}) {
      if (status === 'maintenance' && !keepInbox) {
        try { inbox.clear() } finally { wakeAfterMaintenance = false; cancellation.abort(cause) }
      } else if (status !== 'idle') cancellation.abort(cause)
    },
    async whenIdle() {
      let observed
      do {
        observed = idle
        await observed
        // A select that arrived with no turn behind it still owns the native route.
        await switching
      } while (observed !== idle)
    },
    send(message, target, wakeup) {
      if (target !== 'next-turn' || !wakeup) unsupported()
      agent.followup(message)
    },
    steer(message) {
      if (disposed) throw new Error(`${label} Agent disposed`)
      validate(message)
      if (status !== 'running') throw new Error(`${label} has no running turn to steer`)
      // dsh calls steer synchronously; a rejection must surface as an agent error, not an unhandled one.
      Promise.resolve(runtime.steer({ requestId: message.source?.rpcId ?? message.id, content: message.content }))
        .catch(error => dispatch.emit('agent/error', { error }))
    },
    inject: unsupported,
    runMaintenance(job) {
      if (disposed) throw new Error(`${label} Agent disposed`)
      if (status !== 'idle') throw new Error(`agent "${session.id}" already has active work`)
      const done = Promise.withResolvers()
      idle = done.promise
      status = 'maintenance'
      cancellation = new AbortController()
      const { signal } = cancellation
      wakeAfterMaintenance = false
      return (async () => {
        try { return await job(signal) }
        finally {
          status = 'idle'
          try { if (wakeAfterMaintenance && signal.reason?.kind !== 'disposed') dispatchNext() }
          finally { done.resolve() }
        }
      })()
    },
  }
  const scope = createScope(ctx, agent)
  agent.ctx = scope.ctx
  const dispatch = agentEvents(ctx, agent)
  const runtime = (deps.createRuntime ?? createRuntime)(ctx, config, { ...deps,
    askUI: (request, signal) => {
      if (!askUI) throw new Error('dsh question service is unavailable')
      return askUI(request, signal)
    },
    askQuestions: () => askService,
    askAgent: () => agent, onError: error => dispatch.emit('agent/error', { error }) },
    frame => dispatch.emit('agent/assistant-stream', { frame }))
  scope.ctx.on('session/event', (owner, event) => {
    if (owner === session && event.type === 'user/message' && event.data.source.rpcId === pending?.source.rpcId) pending = undefined
  })
  const dispose = await ctx.effect(async function* () {
    yield scope.rawDispose
    if (label === 'Pi') {
      const questions = agent.ctx.plugin({
        name: 'pshermes-pi-questions', inject: ['userQuestions'],
        apply(scoped) { askUI = (request, signal) => askPiQuestion(scoped.userQuestions, agent, request, signal) },
      })
      yield () => questions.dispose()
    } else {
      // Hermes asks through its own gateway contract, so the runtime needs the service itself
      // rather than Pi's flattened-dialog adapter. Same seam, same owned Agent.
      const questions = agent.ctx.plugin({
        name: 'pshermes-hermes-questions', inject: ['userQuestions'],
        apply(scoped) { askService = scoped.userQuestions },
      })
      yield () => questions.dispose()
    }
    if (deps.skillCatalog !== false) {
      const catalog = await mountSkillCatalog(ctx, agent.ctx, { harness: label.toLowerCase(), cwd: session.header?.cwd,
        customSkillDirs: deps.skillDirs, load: deps.skillProvider })
      if (catalog) yield catalog
    }
    if (deps.runtimeCommands !== false && typeof runtime.listCommands === 'function') {
      const commands = await mountRuntimeCommands(ctx, agent.ctx, {
        agent,
        label,
        log: message => ctx.logger?.('pshermes')?.warn?.('%s', message),
        list: () => runtime.listCommands(),
        run: async (name, rawInput, signal) => {
          if (disposed || status !== 'idle') throw new Error(`${label} Agent is busy or disposed`)
          status = 'running'
          cancellation = new AbortController()
          const abort = () => cancellation.abort(signal.reason)
          if (signal?.aborted) abort()
          signal?.addEventListener('abort', abort, { once: true })
          const run = Promise.resolve().then(() => runtime.runCommand(name, rawInput, cancellation.signal))
          idle = run.catch(() => {})
          dispatch.emit('agent/status', { status })
          try { return await run }
          finally {
            signal?.removeEventListener('abort', abort)
            status = 'idle'
            if (!disposed && inbox.nextTurn.length) dispatchNext()
            else dispatch.emit('agent/status', { status })
          }
        },
      })
      if (commands) {
        commandCatalog = commands
        refreshCommands = () => commands.refresh()
        yield commands.dispose
        if (!deps.lazyStart) await refreshCommands()
      }
    }
    yield ctx.agents.enter(agent, undefined)
    yield async () => { disposed = true; cancellation?.abort({ kind: 'disposed' }); runtime.dispose(); await idle }
    await ctx.agents.announce(agent, 'startup')
  }, `pshermes-${label.toLowerCase()}-agent.lifecycle`)
  // Backend readiness is independent of lazy native conversation reconnection.
  if (!deps.lazyStart) void runtime.start().catch(error => dispatch.emit('agent/error', { error }))
  return { agent, dispose,
    prepareDeletion: async () => {
      if (status !== 'idle') throw new Error(`${label} Agent is busy`)
      disposed = true
      if (typeof runtime.prepareDeletion !== 'function') throw new Error(`${label} deletion is unsupported`)
      await runtime.prepareDeletion()
    },
    readSettings: async () => {
    const value = await runtime.readSettings()
    // Opening the active view starts Pi; discovery need not wait for a paid model turn.
    if (value.status === 'ready' && commandCatalog && !commandCatalog.ready) await commandCatalog.refresh()
    return value
  }, recordSelection, readLocalModels: runtime.readLocalModels, setReasoning: runtime.setReasoning, setModel: runtime.setModel?.bind(runtime),
    discard: runtime.discard?.bind(runtime), compact: runtime.compact?.bind(runtime), respondUI: runtime.respondUI }
}
