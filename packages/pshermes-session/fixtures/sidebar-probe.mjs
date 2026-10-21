export const name = 'pshermes-sidebar-probe'
export const inject = ['sessions', 'sessionQuery', 'agents']

// Opt-in display fixture: touches only the configured session, never delivers input.
export function apply(ctx, config = {}) {
  const sessionId = config.sessionId
  const seed = async session => {
    if (ctx.agents.get(session.id)) throw new Error('probe target unexpectedly has a native Agent')
    const { events } = await ctx.sessionQuery.readSession(session.id)
    if (!events.some(event => event.type === 'turn/start')) {
      session.append('turn/start', { turn: 1 })
      session.append('turn/end', { turn: 1, reason: { kind: 'blocked' } })
    }
    await ctx.sessions.flush(session)
    console.log('PSHERMES_SIDEBAR_PROBE', JSON.stringify({
      sessionId: session.id, seq: session.seq,
      agentAvailable: Boolean(ctx.agents.get(session.id)), flushed: true,
    }))
  }
  const schedule = session => {
    if (!session || session.id !== sessionId) return
    ctx.effect(() => {
      // Leave the synchronous session/created notification before flushing.
      const timer = setTimeout(() => {
        void seed(session).catch(error => console.error('PSHERMES_SIDEBAR_PROBE_FAILED', error.message))
      }, 0)
      return () => clearTimeout(timer)
    }, 'pshermes-sidebar-probe.seed')
  }
  ctx.on('session/created', schedule)
  schedule(ctx.sessions.get(sessionId))
}
