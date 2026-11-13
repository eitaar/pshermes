import { hostModule } from './host-modules.js'
import { createRuntime } from './runtime.js'
import { mountSkillCatalog } from './skill-catalog.js'
import { mountRuntimeCommands } from './runtime-commands.js'
import { skillInstructions } from './skill-invocation.js'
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
  let idle = Promise.resolve()
  let disposed = false
  let cancellation
  let refreshCommands
  let commandCatalog
  let askUI
  const unsupported = () => { throw new Error(`${label} Agent supports text followup and Stop; this operation is unsupported`) }
  const agent = {
    id: session.id, session, options: {},
    // dsh validates image modality against the session's model before admission.
    model: { current: () => config.modelRoute ? { provider: config.modelRoute.provider, model: config.modelRoute.model } : undefined },
    get status() { return status },
    inbox: {
      get nextTurn() { return pending ? [pending] : [] }, get nextStep() { return [] },
      clear: unsupported, append: unsupported, prepend: unsupported, replace: unsupported, remove: unsupported, splice: unsupported,
    },
    followup(message) {
      if (disposed) throw new Error(`${label} Agent disposed`)
      if (status !== 'idle') throw new Error(`${label} Agent is busy; queued turns are unsupported`)
      if (!message.content.length || message.content.some(part => !['text', 'image', 'file'].includes(part.type))
        || !message.content.some(part => part.type !== 'text' || part.text.trim())) unsupported()
      pending = message
      status = 'running'
      cancellation = new AbortController()
      const signal = cancellation.signal
      // A `/name` gesture must reach the external model as skill instructions;
      // the native pre-step hook that normally does this never runs here.
      idle = Promise.resolve()
        .then(async () => {
          const skillDeps = { cwd: session.header?.cwd }
          if (deps.skill) skillDeps.skill = deps.skill
          const asked = await skillInstructions(ctx, agent, message.content, signal, skillDeps)
          // Pi answers `handled` to a leading `/name`, so the prompt must not keep the gesture.
          return runtime.submit({ requestId: message.source.rpcId ?? message.id, content: message.content, signal,
            instructions: asked.instructions, gestures: asked.names })
        })
        .catch(error => { dispatch.emit('agent/error', { error }) })
        .finally(() => { pending = undefined; status = 'idle'; dispatch.emit('agent/status', { status })
          // A lazily started runtime only knows its command catalog once it ran.
          void refreshCommands?.() })
      dispatch.emit('agent/status', { status })
    },
    cancel: cause => { if (status === 'running') cancellation.abort(cause) },
    whenIdle: () => idle,
    send(message, target, wakeup) {
      if (target !== 'next-turn' || !wakeup) unsupported()
      agent.followup(message)
    },
    steer: unsupported, inject: unsupported, runMaintenance: unsupported,
  }
  const scope = createScope(ctx, agent)
  agent.ctx = scope.ctx
  const dispatch = agentEvents(ctx, agent)
  const runtime = (deps.createRuntime ?? createRuntime)(ctx, config, { ...deps,
    askUI: (request, signal) => {
      if (!askUI) throw new Error('dsh question service is unavailable')
      return askUI(request, signal)
    }, onError: error => dispatch.emit('agent/error', { error }) },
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
            dispatch.emit('agent/status', { status })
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
  }, setReasoning: runtime.setReasoning,
    discard: runtime.discard?.bind(runtime), respondUI: runtime.respondUI }
}
