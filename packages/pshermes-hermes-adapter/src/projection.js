import { randomUUID } from 'node:crypto'
import { appendSkillInvocations } from './skill-invocation.js'
import { classifyFailure } from './diagnostics.js'

/**
 * One attempt's provider-reported usage, as dsh's declared TokenUsage.
 *
 * dsh requires `inputTokens` and derives its own buckets from it, so the derived bucket
 * names must not be emitted here. Only what the provider reports is kept: a provider that
 * omits cache traffic does not have zeros invented for it.
 *
 * @param usage - native usage sample, or `undefined` when the runtime cannot attribute one.
 * @returns a TokenUsage, or `undefined` when nothing was reported.
 */
export function usageBuckets(usage) {
  if (usage === null || typeof usage !== 'object') return undefined
  const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
  const input = number(usage.input)
  const output = number(usage.output)
  const cacheRead = number(usage.cacheRead)
  const cacheWrite = number(usage.cacheWrite)
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) return undefined
  return {
    ...(input === undefined ? {} : { inputTokens: input }),
    ...(output === undefined ? {} : { outputTokens: output }),
    ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
  }
}

/** Translate one Hermes turn into dsh presentation, never execute its tools. */
export function createProjection({ session, turn, nativeSessionId, startTurn, emit, harness = 'hermes' }) {
  let active
  let step = 0
  let stepOpen = false
  // Retries within this turn, as dsh's LlmRetryStartedEventData numbers them.
  let retries = 0
  // Whether every attempt in this turn could be attributed usage, so a turn total is never
  // presented as complete when an attempt was silently left out of it.
  let attributed = 0
  let unattributed = 0
  // Diagnostics a runtime reported for the attempt in flight, kept until that attempt settles.
  // Pi reports usage on every assistant message, including tool-only and failing ones, so
  // forwarding it only through the non-empty-text path would drop it.
  let pending
  // True once a runtime reports native attempts itself. Counting then happens per report, since
  // one native message can settle more than once (its text, then the tools it asked for) and
  // those settlements are one attempt, not an attempt plus a gap.
  let nativeAttempts = false
  let reasoningSeen = false
  const tools = new Map()

  const closeStep = () => {
    if (!stepOpen) return
    session.append('step/end', { turn, step })
    stepOpen = false
  }
  const open = () => {
    if (active) return active
    startTurn()
    session.append('step/start', { turn, step: ++step })
    stepOpen = true
    active = { attemptId: randomUUID(), stream: [], blocks: [], tools: [], index: 0 }
    pending = undefined
    emit({ type: 'start', attemptId: active.attemptId, turn, step })
    return active
  }
  const push = chunk => {
    const state = open()
    const time = Date.now()
    state.stream.push({ type: 'chunk', time, chunk })
    emit({ type: 'chunk', attemptId: state.attemptId, index: state.index++, time, chunk })
  }
  const block = type => {
    const state = open()
    let entry = state.blocks.find(entry => entry.content.type === type)
    if (!entry) {
      entry = { index: state.blocks.length, content: { type, text: '' } }
      state.blocks.push(entry)
      push({ type: 'block-start', index: entry.index, blockType: type })
    }
    return entry
  }
  const recordTool = tool => {
    const call = session.append('tool/call', {
      turn, step, callId: tool.callId, name: tool.name, arguments: tool.args,
    })
    const payload = tool.result
    const value = payload?.result
    const unknown = payload === undefined
    const isError = unknown || !!(value && typeof value === 'object'
      && (value.error || value.is_error === true || value.success === false
        || (typeof value.exit_code === 'number' && value.exit_code !== 0)))
    let text = payload?.summary ?? ''
    if (value !== undefined) text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
    if (typeof payload?.result_text === 'string' && payload.result_text) text = payload.result_text
    if (unknown) text = `Tool outcome unknown: ${harness} did not deliver a completion. No retry was attempted.`
    const skillRead = harness === 'hermes' && tool.name === 'skill_view' && payload?.name === tool.name
      && tool.mainSkill && !isError && value?.success === true && !value.file_path && !value.file
      && value.status !== 'unchanged' && value.content_returned !== false && !value.dedup
      && typeof value.name === 'string' && value.name.trim() && typeof value.content === 'string' && value.content.trim().length > 0
    if (skillRead) {
      // The instructions live in the native context row; keep the tool receipt without counting its body twice.
      const { content, ...receipt } = value
      text = JSON.stringify(receipt)
    }
    session.append('tool/result', {
      turn, step,
      message: {
        id: randomUUID(), role: 'tool', toolCallId: tool.callId,
        source: { kind: 'tool', callId: tool.callId },
        content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}),
      },
      ...(unknown ? { error: { name: 'ToolOutcomeUnknownError', code: 'TOOL_OUTCOME_UNKNOWN' } } : {}),
      ...(skillRead ? { meta: { ...tool.meta, pshermesSkillRead: true } } : tool.meta && { meta: tool.meta }),
    }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    tool.done = true
    if (skillRead) return { name: value.name, message: value.content }
  }
  const settle = (reason, interrupted = false, usage = pending?.usage, durationMs = pending?.durationMs, source = pending?.source) => {
    if (!active) return
    const state = active
    // Final argument mapping must match the advertised call and its saved stream.
    for (const tool of state.tools) {
      state.blocks.find(entry => entry.content.id === tool.callId).content.arguments = tool.args
      const delta = state.stream.find(({chunk}) => chunk.type === 'tool-call-delta' && chunk.id === tool.callId)
      delta.chunk.argumentsDelta = tool.args
    }
    for (const entry of state.blocks) push({ type: 'block-end', index: entry.index, block: { ...entry.content } })
    if (!state.blocks.length && harness === 'hermes' && usageBuckets(usage)) push({ type: 'usage', usage: usageBuckets(usage) })
    push({ type: 'finish', reason })
    const content = state.blocks.map(entry => ({ ...entry.content }))
    const eventType = content.length ? 'assistant/message' : 'assistant/attempt'
    const data = { turn, step, stream: state.stream }
    // The attempt's own usage, in the buckets dsh's tokenUsage projection folds. An attempt
    // that cannot attribute usage omits the field; the panel must never read a zero instead of
    // "unknown", which is why nothing is synthesised here.
    const buckets = usageBuckets(usage)
    if (buckets !== undefined) {
      data.usage = buckets
      // A runtime that can only report a rate keeps it beside the counts rather than folded into
      // them; dsh has no rate field, so this rides as an extra observation.
      if (typeof usage.cacheHitPct === 'number') data.usage.cacheHitPct = usage.cacheHitPct
      // The runtime's own bookkeeping for the next turn, never a claim about this one.
      delete data.usage.cumulativeCacheRead
      // A difference is not the provider's own per-attempt figure, so it says so rather than
      // passing itself off as native.
      if (source !== undefined) data.usageSource = source
    }
    // The runtime's own measurement of the model call. A runtime that reports none leaves the
    // field off; substituting a pshermes receipt time here would present transport as inference.
    if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
      data.timing = { durationMs, durationSource: 'native' }
    }
    if (content.length) {
      data.message = {
        id: randomUUID(), role: 'assistant',
        source: { kind: 'model', provider: harness, model: nativeSessionId }, content,
      }
      if (interrupted) data.interrupted = true
      // A failed attempt keeps its category on the durable record; an owner diagnosing a turn
      // needs to tell a quota refusal from a timeout after the fact.
      if (reason.kind === 'error' && reason.failure !== undefined) data.failure = reason.failure
    }
    let event
    try {
      event = session.append(eventType, data, content.length ? { surfaceOp: 'append' } : undefined)
    } catch (error) {
      emit({ type: 'end', attemptId: state.attemptId, index: state.index, outcome: { kind: 'abandoned' } })
      throw error
    } finally { active = undefined }
    // Counted only now, and only for a runtime that does not report its own attempts: a
    // settlement the log refused stores nothing for dsh to fold, so claiming it would report a
    // total that does not exist.
    if (!nativeAttempts) {
      if (buckets === undefined) unattributed += 1
      else attributed += 1
    }
    emit({ type: 'end', attemptId: state.attemptId, index: state.index,
      outcome: { kind: 'committed', eventType, seq: event.seq } })
    // Batch parallel calls into one step: Chat keeps only its last assistant
    // settlement. Live tool-call chunks remain visible while their results wait.
    const skills = state.tools.map(recordTool).filter(Boolean)
    closeStep()
    if (skills.length) appendSkillInvocations(session, {}, skills)
  }
  const beforeAssistant = () => {
    if (active?.tools.length) settle({ kind: 'tool-calls' })
  }
  const delta = (type, text) => {
    if (typeof text !== 'string' || !text) return
    beforeAssistant()
    const entry = block(type)
    entry.content.text += text
    push({ type: type === 'text' ? 'text-delta' : 'reasoning-delta', index: entry.index, text })
    if (type === 'reasoning') reasoningSeen = true
  }
  const setText = text => {
    if (typeof text === 'string' && text) block('text').content.text = text
  }
  const startTool = payload => {
    if (typeof payload.tool_id !== 'string' || !payload.tool_id
      || typeof payload.name !== 'string' || !payload.name) return
    if (tools.has(payload.tool_id)) return tools.get(payload.tool_id)
    let args = '{}'
    if (payload.args != null) args = JSON.stringify(payload.args)
    else if (typeof payload.args_text === 'string') args = payload.args_text
    // A tool the stock UI understands is recorded with its native argument names.
    if (payload.nativeArgs != null) args = JSON.stringify(payload.nativeArgs)
    const tool = { callId: `${harness}:${turn}:${payload.tool_id}`, name: payload.name, args, done: false }
    tool.mainSkill = typeof payload.args?.name === 'string' && !payload.args.file_path
    tools.set(payload.tool_id, tool)
    const state = open()
    state.tools.push(tool)
    const entry = { index: state.blocks.length,
      content: { type: 'tool-call', id: tool.callId, name: tool.name, arguments: args } }
    state.blocks.push(entry)
    push({ type: 'block-start', index: entry.index, blockType: 'tool-call' })
    push({ type: 'tool-call-delta', index: entry.index, id: tool.callId, name: tool.name, argumentsDelta: args })
    return tool
  }

  return {
    closeStep,
    snapshot() {
      const text = active?.blocks.filter(entry => entry.content.type === 'text').map(entry => entry.content.text).join('')
      if (!text) return
      const notice = '\n\n[Cached preview truncated; this is not the complete answer.]'
      return { turn, text: text.length > 1_000_000 ? text.slice(0, 1_000_000 - notice.length) + notice : text }
    },
    /**
     * Open the turn's first step.
     *
     * dsh's v4 decoder refuses a durable message that does not match an open turn and step, so a
     * caller that must record a message before any model output has to open the step first.
     */
    openStep() {
      return open()
    },
    /**
     * Record diagnostics the runtime reported for the attempt in flight.
     *
     * Kept separately from `complete` because a tool-only or failing attempt settles through a
     * path that carries no payload of its own.
     */
    observe(diagnostics) {
      // A tool-only attempt never writes text, so this is what opens its step. Diagnostics are
      // applied after open(), which clears the slot, or they would be dropped with it.
      open()
      pending = { ...pending, ...diagnostics }
      nativeAttempts = true
      if (usageBuckets(diagnostics?.usage) === undefined) unattributed += 1
      else attributed += 1
    },
    accept(type, payload, toolUsage) {
      if (type === 'message.delta') delta('text', payload.text)
      else if (type === 'reasoning.delta') delta('reasoning', payload.text)
      else if (type === 'reasoning.available') {
        if (!active?.blocks.some(b => b.content.type === 'reasoning')) delta('reasoning', payload.text)
      } else if (type === 'message.interim' && typeof payload.text === 'string' && payload.text) {
        beforeAssistant()
        setText(payload.text)
        settle({ kind: 'stop' }, false, payload.usage, payload.durationMs, payload.usageSource)
      } else if (type === 'tool.start') {
        if (startTool(payload) && toolUsage) pending = { usage: toolUsage, source: 'delta' }
      }
      else if (type === 'tool.complete') {
        const tool = tools.get(payload.tool_id) ?? startTool(payload)
        if (!tool || tool.done || tool.result) return
        tool.result = payload
        if (payload.nativeArgs != null) tool.args = JSON.stringify(payload.nativeArgs)
        if (payload.meta) tool.meta = payload.meta
        if (active?.tools.every(call => call.result)) settle({ kind: 'tool-calls' })
      }
      // thinking.delta includes spinners/diagnostics, not provider reasoning.
    },
    replaceContent(content) {
      const state = open()
      for (const entry of state.blocks) if ('text' in entry.content) entry.content.text = ''
      for (const part of content) {
        if (part.type === 'text' || part.type === 'reasoning') block(part.type).content.text += part.text
      }
    },
    complete(payload) {
      beforeAssistant()
      if (!reasoningSeen) delta('reasoning', payload.reasoning)
      if (payload.response_reused !== true) {
        open()
        setText(payload.text)
      }
      settle({ kind: 'stop' }, false, payload.usage, payload.durationMs, payload.usageSource)
    },
    fail(error) {
      settle({ kind: 'error', failure: classifyFailure(error) }, true)
    },
    /**
     * Announce that the runtime is retrying the attempt in flight.
     *
     * dsh's tokenUsage projection closes its slot on this event so the retried attempt adds
     * to the total rather than replacing the attempt it retried. pshermes never retries
     * anything itself; this only reports a decision the native runtime already made.
     */
    retrying() {
      // The slot to close belongs to the attempt being retried, which is the step in flight or
      // the last settled one; either way it is the counter's current value.
      session.append('llm/retry-started', { retryId: randomUUID(), turn, step, retry: ++retries })
    },
    abort() {
      settle({ kind: 'aborted', failure: { code: 'ABORTED', message: 'Stopped by request' } }, true)
    },
    /**
     * What this turn could actually account for.
     *
     * dsh's own totals are sums over the attempts that reported usage, so a turn with a mix
     * would silently understate. The caller attaches this to `turn/end`; `complete: false`
     * means the total is a lower bound rather than the turn's cost.
     */
    accounting() {
      return { attributed, unattributed, complete: unattributed === 0 }
    },
  }
}
