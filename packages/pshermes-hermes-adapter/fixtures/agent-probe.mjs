import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { install, startBackend } from '../src/index.js'
import { connectGateway } from '../src/gateway.js'

export const name = 'pshermes-hermes-agent-probe'
export const inject = ['sessions', 'sessionQuery', 'agents']
export const sessionId = 'session-pshermes-agent-probe'

function assertProbeSession(id) {
  if (typeof id !== 'string' || (id !== sessionId && !id.startsWith(`${sessionId}-`))) {
    throw new Error('Agent probe refuses non-probe sessions')
  }
}

// Explicit experiment, not an ADR-0133 migration. Load the Host's own module
// instances: a second dsh-scope copy would mint incompatible scope symbols.
export async function apply(ctx, config = {}) {
  const targetId = config.sessionId ?? sessionId
  assertProbeSession(targetId)
  const require = createRequire(process.argv[1])
  const { createScope } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-scope')))
  const { agentEvents } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-agent')))
  const session = ctx.sessions.get(targetId) ?? await new Promise(resolve => {
    ctx.on('session/created', candidate => { if (candidate.id === targetId) resolve(candidate) })
  })
  const { events } = await ctx.sessionQuery.readSession(targetId)
  if (!events.some(event => event.type === 'turn/start')) {
    session.append('turn/start', { turn: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'blocked' } })
    await ctx.sessions.flush(session)
  }
  const handle = await mountProbe(ctx, session, { createScope, agentEvents, startBackend, connectGateway })
  console.log('PSHERMES_AGENT_PROBE', JSON.stringify({ sessionId: targetId, registered: ctx.agents.get(targetId) === handle.agent }))
}

export async function mountProbe(ctx, session, deps) {
  assertProbeSession(session.id)
  const sessionId = session.id
  if (ctx.agents.get(sessionId)) throw new Error('Agent probe target is already owned')
  const { events } = await ctx.sessionQuery.readSession(sessionId)
  // No persisted Hermes mapping yet: restored views must not start a new conversation.
  const historyOnly = events.some(event => event.type === 'user/message')
  let invoke
  let stopAdapter
  let gateway
  let nativeId
  let status = 'idle'
  let pending
  let idle = Promise.resolve()
  let disposed = false
  let cancelled = false
  const unsupported = () => { throw new Error('Agent probe supports single text followup and cancel only') }
  const agent = {
    id: sessionId, session, options: {},
    get status() { return status },
    inbox: {
      get nextTurn() { return pending ? [pending] : [] },
      get nextStep() { return [] },
      clear: unsupported, append: unsupported, prepend: unsupported,
      replace: unsupported, remove: unsupported, splice: unsupported,
    },
    followup(message) {
      if (disposed) throw new Error('Agent probe is disposed')
      if (historyOnly) throw new Error('Agent probe is history-only after restart; native Hermes resume is not implemented')
      if (status !== 'idle') throw new Error('Agent probe is busy; queued turns are not supported')
      if (!message.content.length || message.content.some(part => part.type !== 'text')
        || !message.content.some(part => part.text.trim())) unsupported()
      pending = message
      cancelled = false
      status = 'running'
      // Reserve synchronously; Remote.prompt returns acceptance, not completion.
      idle = Promise.resolve().then(() => invoke({
        sessionId,
        request: { requestId: message.source.rpcId ?? message.id, content: message.content },
      })).catch(error => {
        dispatch.emit('agent/error', { error })
      }).finally(() => {
        pending = undefined
        status = 'idle'
        dispatch.emit('agent/status', { status })
      })
      dispatch.emit('agent/status', { status })
    },
    cancel() {
      if (status === 'idle' || cancelled) return
      cancelled = true
      if (gateway && nativeId) {
        void gateway.request('session.interrupt', { session_id: nativeId }).catch(error => {
          dispatch.emit('agent/error', { error })
          gateway.close()
        })
      }
    },
    whenIdle: () => idle,
    send(message, target, wakeup) {
      if (target !== 'next-turn' || !wakeup) unsupported()
      agent.followup(message)
    },
    steer: unsupported, inject: unsupported, runMaintenance: unsupported,
  }
  const scope = deps.createScope(ctx, agent)
  agent.ctx = scope.ctx
  const dispatch = deps.agentEvents(ctx, agent)
  scope.ctx.on('session/event', (owner, event) => {
    if (owner === session && event.type === 'user/message'
      && event.data.source.rpcId === pending?.source.rpcId) pending = undefined
  })

  // Reuse the agentless transport without exposing a second prompt route. Hide
  // only this exact Agent from its old guard; publish through real scoped events.
  // shortcut: fixture-only transport facade, remove when the adapter has an Agent entry point.
  const transportContext = {
    logger: (...args) => ctx.logger(...args), sessions: ctx.sessions, sessionQuery: ctx.sessionQuery,
    agents: { get: id => {
      const current = ctx.agents.get(id)
      return current === agent ? undefined : current
    } },
    on(event, handler) {
      if (event !== 'pshermes/prompt') throw new Error('Unexpected adapter event')
      invoke = handler
    },
    effect(factory) { stopAdapter = factory() },
    emit(_subject, event, { frame }) { dispatch.emit(event, { frame }) },
  }
  install(transportContext, { sessionId }, {
    async startBackend(...args) {
      const backend = await deps.startBackend(...args)
      if (disposed) { backend.stop(); throw new Error('Agent probe disposed during startup') }
      return backend
    },
    async connectGateway(options) {
      gateway = await deps.connectGateway(options)
      if (disposed) { gateway.close(); throw new Error('Agent probe disposed during connection') }
      return {
        onEvent: listener => gateway.onEvent(listener),
        onServerRequest: handler => gateway.onServerRequest(handler),
        respond: (id, result) => gateway.respond(id, result),
        respondError: (id, code, message) => gateway.respondError(id, code, message),
        advertiseServerRequests: () => gateway.advertiseServerRequests(),
        close: () => gateway.close(),
        async request(method, params) {
          if (method === 'prompt.submit' && cancelled) throw new Error('Hermes submission cancelled')
          const result = await gateway.request(method, params)
          if (method === 'session.create') nativeId = result.session_id
          return result
        },
      }
    },
  })
  const dispose = await ctx.effect(async function* () {
    yield scope.rawDispose
    yield ctx.agents.enter(agent, undefined)
    yield async () => {
      disposed = true
      stopAdapter()
      await idle
    }
    await ctx.agents.announce(agent, 'startup')
  }, 'pshermes-agent-probe.lifecycle')
  return { agent, dispose }
}
