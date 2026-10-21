/**
 * pshermes fixed-echo handler: answers one routed session without a model.
 *
 * The router emits `pshermes/prompt` for every submission. This handler claims
 * only its configured session and writes standard user/assistant events, so the
 * existing Chat view renders the reply. It never creates or resumes an Agent.
 */

import { randomUUID } from 'node:crypto'

export const name = 'pshermes-poc-echo'

/** Services needed to write the agentless session's log. */
export const inject = ['sessions', 'sessionQuery', 'agents']

/**
 * Mount the echo handler.
 * @param ctx - Host Cordis context.
 * @param config - `sessionId` this handler claims.
 */
export function apply(ctx, config = {}) {
  const sessionId = config.sessionId
  if (typeof sessionId !== 'string' || sessionId === '') {
    throw new Error('pshermes-poc-echo: config.sessionId is required')
  }

  ctx.on('pshermes/prompt', async attempt => {
    if (attempt.sessionId !== sessionId) return
    if (ctx.agents.get(sessionId)) {
      throw new Error(`pshermes-poc-echo: session ${sessionId} unexpectedly has a native Agent`)
    }
    const text = (attempt.request.content ?? [])
      .filter(part => part.type === 'text')
      .map(part => part.text)
      .join('')
    if (text.trim() === '') throw new Error('prompt content must include non-whitespace text')
    const session = ctx.sessions.get(sessionId)
    if (session === undefined) throw new Error(`pshermes-poc-echo: session ${sessionId} is not live`)

    const { events } = await ctx.sessionQuery.readSession(sessionId)
    const turn = events.reduce(
      (last, event) => event.type === 'turn/start' ? Math.max(last, event.data.turn) : last,
      0,
    ) + 1
    const reply = `PoC echo (no LLM): ${text}`

    session.append('turn/start', { turn })
    session.append('user/message', {
      id: randomUUID(),
      role: 'user',
      source: { kind: 'user', rpcId: attempt.request.requestId },
      content: [{ type: 'text', text }],
    }, { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    // Synthetic provider identity: this reply is not a model or Hermes answer.
    session.append('assistant/message', {
      turn,
      step: 1,
      stream: [],
      message: {
        id: randomUUID(),
        role: 'assistant',
        source: { kind: 'model', provider: 'pshermes-poc', model: 'fixed-echo-no-llm' },
        content: [{ type: 'text', text: reply }],
      },
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
    await ctx.sessions.flush(session)

    attempt.handled = true
    attempt.result = { accepted: true }
  })
}
