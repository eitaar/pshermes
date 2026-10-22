import { randomUUID } from 'node:crypto'
import timers from 'node:timers/promises'

export const name = 'pshermes-dummy-stream'
export const inject = ['sessions', 'sessionQuery', 'agents']
export const sessionId = 'session-pshermes-stream-probe'
export const parts = ['Dummy stream (no LLM): ', 'one ', 'two ', 'three ', 'four ', 'done.']

// Opt-in diagnostic only: the event contract requires an Agent. This fixture
// supplies only the Session identity its current Web followers read, not a driver.
// shortcut: synthetic Agent event subject, replace with a supported session-stream API before production use.
export function apply(ctx) {
  const lifecycle = new AbortController()
  ctx.effect(() => () => lifecycle.abort(), 'pshermes-dummy-stream.stop')
  let running = false
  let revision = 0

  ctx.on('pshermes/prompt', async attempt => {
    if (attempt.sessionId !== sessionId) return
    if (running) throw new Error('dummy stream is already running')
    if (ctx.agents.get(sessionId)) throw new Error('dummy stream target has a native Agent')
    const session = ctx.sessions.get(sessionId)
    if (!session) throw new Error('dummy stream session is not live')
    const text = (attempt.request.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('')
    if (!text.trim()) throw new Error('dummy stream requires non-whitespace text')

    running = true
    const signal = AbortSignal.any([lifecycle.signal, ...(attempt.signal ? [attempt.signal] : [])])
    const subject = { id: sessionId, session }
    const attemptId = randomUUID()
    const stream = []
    let index = 0
    let turn
    let started = false
    let settled = false
    const emit = frame => ctx.emit(subject, 'agent/assistant-stream', {
      agent: subject, frame: { ...frame, attemptId, revision: ++revision },
    })
    const push = chunk => {
      const time = Date.now()
      stream.push({ type: 'chunk', time, chunk })
      emit({ type: 'chunk', index: index++, time, chunk })
    }
    try {
      signal.throwIfAborted()
      const { events } = await ctx.sessionQuery.readSession(sessionId)
      turn = events.reduce((last, event) => event.type === 'turn/start' ? Math.max(last, event.data.turn) : last, 0) + 1
      session.append('turn/start', { turn })
      started = true
      session.append('user/message', {
        id: randomUUID(), role: 'user', source: { kind: 'user', rpcId: attempt.request.requestId },
        content: [{ type: 'text', text }],
      }, { surfaceOp: 'append' })
      session.append('step/start', { turn, step: 1 })
      await ctx.sessions.flush(session)
      emit({ type: 'start', turn, step: 1 })
      push({ type: 'block-start', index: 0, blockType: 'text' })
      for (const text of parts) {
        signal.throwIfAborted()
        push({ type: 'text-delta', index: 0, text })
        await timers.setTimeout(700, undefined, { signal })
      }
      const content = [{ type: 'text', text: parts.join('') }]
      push({ type: 'block-end', index: 0, block: content[0] })
      push({ type: 'finish', reason: { kind: 'stop' } })
      const event = session.append('assistant/message', {
        turn, step: 1, stream,
        message: {
          id: randomUUID(), role: 'assistant',
          source: { kind: 'model', provider: 'pshermes-poc', model: 'dummy-stream-no-llm' }, content,
        },
      }, { surfaceOp: 'append' })
      settled = true
      emit({ type: 'end', index, outcome: { kind: 'committed', eventType: 'assistant/message', seq: event.seq } })
      session.append('step/end', { turn, step: 1 })
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
      await ctx.sessions.flush(session)
      attempt.handled = true
      attempt.result = { accepted: true }
    } catch (error) {
      if (!settled && started) {
        const event = session.append('assistant/attempt', { turn, step: 1, stream })
        emit({ type: 'end', index, outcome: { kind: 'committed', eventType: 'assistant/attempt', seq: event.seq } })
        session.append('step/end', { turn, step: 1 })
        session.append('turn/end', {
          turn, reason: { kind: 'error', error: { code: 'UNKNOWN', message: String(error?.message ?? error) } },
        })
        await ctx.sessions.flush(session)
      }
      throw error
    } finally {
      running = false
    }
  })
}
