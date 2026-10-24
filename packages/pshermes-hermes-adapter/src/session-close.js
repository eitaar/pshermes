import { hostModule } from './host-modules.js'

/**
 * Close the local turn a crash left open, reusing the pinned SDK's own repair seam.
 * A tool call that was recorded as started gets TOOL_OUTCOME_UNKNOWN; a call that only an
 * assistant message advertised is refused, because a remote runtime cannot prove it never ran.
 */
export async function closeUnfinishedTurn(ctx, session, sessionId) {
  const { events } = await ctx.sessionQuery.readSession(sessionId)
  let openTurn
  let openStep
  for (const event of events) {
    if (event.type === 'turn/start') { openTurn = event.data.turn; openStep = undefined }
    else if (event.type === 'step/start') openStep = event.data.step
    else if (event.type === 'step/end') openStep = undefined
    else if (event.type === 'turn/end') openTurn = undefined
  }
  let repaired = 0
  if (events.some(event => event.type === 'tool/call'
    || (event.type === 'assistant/message' && event.data.message.content.some(part => part.type === 'tool-call')))) {
    const { ToolCallRecovery, TOOL_OUTCOME_UNKNOWN } = await hostModule('@deepseek-ai/dsh-session')
    const recovery = new ToolCallRecovery()
    for (const event of events) recovery.observe(event)
    const results = recovery.results()
    if (results.some(event => event.data.error.code !== TOOL_OUTCOME_UNKNOWN)) {
      throw new Error('A tool call was never recorded as started; its remote outcome requires reconciliation')
    }
    for (const event of results) session.append('tool/result', event.data, {
      surfaceOp: event.surfaceOp, sourceEventSeqs: event.sourceEventSeqs,
    })
    repaired = results.length
  }
  if (openTurn !== undefined) {
    if (openStep !== undefined) session.append('step/end', { turn: openTurn, step: openStep })
    session.append('turn/end', { turn: openTurn, reason: { kind: 'aborted', reason: { kind: 'abandoned' } } })
  }
  // A previous flush may have failed after appending this closure in memory.
  await ctx.sessions.flush(session)
  return { closed: openTurn !== undefined, repaired }
}
