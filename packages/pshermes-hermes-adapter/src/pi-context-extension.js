// Runs inside a pshermes-owned Pi child. It reports the context Pi actually
// builds for a model step, which the RPC surface does not expose: `get_state`
// carries the model and thinking level but not the system prompt, and no
// command returns it. Trajectory therefore had to describe Pi's request as an
// approximation while Hermes could be measured.
//
// This observer only reads. It never mutates the prompt, never decides whether
// a tool may run, and adds no model-facing text of its own. A conflicting
// extension can prevent loading; a missing report is reported as unavailable
// rather than invented.
//
// `before_agent_start` is the documented point where the rendered system prompt
// is available, so it is the only place context is captured.

/** UTF-8 byte cap for one reported prompt; the RPC channel is not display-capped. */
const PROMPT_CAP = 400_000
/** Cap for the tool-name list; a loadout is a short array of identifiers. */
const TOOL_CAP = 500

export default function (pi) {
  let reported = false
  pi.on('before_agent_start', (event, ctx) => {
    if (reported) return
    reported = true
    const prompt = typeof event?.systemPrompt === 'string' ? event.systemPrompt : ''
    const truncated = Buffer.byteLength(prompt, 'utf8') > PROMPT_CAP
    // Slice by code point so a multi-byte character is never split in half.
    const kept = truncated ? [...prompt].reduce((text, character) => {
      if (Buffer.byteLength(text + character, 'utf8') > PROMPT_CAP) return text
      return text + character
    }, '') : prompt
    let tools
    try { tools = ctx?.getActiveToolNames?.() } catch { tools = undefined }
    process.send?.({
      type: 'pshermes/pi-context',
      pid: process.pid,
      capturedAt: Date.now(),
      systemPrompt: kept,
      truncated,
      ...(Array.isArray(tools) ? { toolNames: tools.filter(name => typeof name === 'string').slice(0, TOOL_CAP) } : {}),
    })
  })
  // A new run renders a new prompt (skills, compaction, project instructions can all change it).
  pi.on('agent_settled', () => { reported = false })
}
