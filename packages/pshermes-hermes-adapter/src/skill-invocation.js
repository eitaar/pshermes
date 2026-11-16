/**
 * Explicit `/name` skill invocation for externally owned conversations.
 *
 * A native Agent gets this from dsh's model-facing skill tool: the pre-step
 * hook turns a `/name` gesture into a skill-instructions message. An external
 * runtime never reaches that hook, so the adapter renders the same block into
 * the prompt it sends, which keeps the gesture honest for Hermes and Pi.
 *
 * The durable human message keeps the typed text; a separate native context
 * record describes the instructions actually sent to the runtime.
 *
 * @module pshermes-hermes-adapter/skill-invocation
 */
import { randomUUID } from 'node:crypto'
import { hostModule } from './host-modules.js'

// Same gesture grammar as dsh's model-facing skill tool: a slash-prefixed
// kebab-case token delimited by whitespace, so paths and fractions never match.
const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g

/**
 * `/name` gestures in direct user input, deduplicated in first-seen order.
 * @param content - the submitted message parts.
 * @returns candidate skill names, unvalidated against the registry.
 */
export function invokedSkillNames(content) {
  const names = []
  for (const part of content ?? []) {
    if (part?.type !== 'text' || typeof part.text !== 'string') continue
    for (const match of part.text.matchAll(SKILL_GESTURE)) {
      const name = match[2]
      if (name !== undefined && !names.includes(name)) names.push(name)
    }
  }
  return names
}

/**
 * Render the user-invocable skills a message asks for.
 *
 * Unknown names and skills the user may not invoke are skipped, exactly as the
 * native pre-step hook skips them; nothing is invented for a missing skill.
 * A registry failure propagates: dropping a requested skill silently would
 * send the runtime a prompt that looks like a plain message.
 *
 * @param ctx - adapter context providing `skills`.
 * @param agent - the owning Agent, used as the skill scope.
 * @param content - the submitted message parts.
 * @param signal - cancellation for the lookups.
 * @param deps.skill - skill helpers override for tests.
 * @returns `instructions` (rendered `<skill_content>` blocks in request order) and
 *   `names` (the gestures that resolved, so the prompt can drop them).
 */
export async function skillInstructions(ctx, agent, content, signal, deps = {}) {
  const names = invokedSkillNames(content)
  if (names.length === 0) return { instructions: [], names: [] }
  const registry = typeof ctx.get === 'function' ? ctx.get('skills') : undefined
  if (registry === undefined) return { instructions: [], names: [] }
  // The adapter context does not inject workingDirectory (Cordis refuses the read),
  // so the caller passes the session cwd it already has.
  const cwd = deps.cwd ?? process.cwd()
  const { renderSkillContent, isUserInvocable } = deps.skill ?? await hostModule('@deepseek-ai/dsh-skill')
  const instructions = []
  const resolved = []
  for (const name of names) {
    // The Agent itself is the skill scope dsh uses for an owned session; its plain
    // `ctx` scope chain does not include the skills an owned view is given.
    const skill = await registry.get(name, { cwd, signal, scope: agent })
    signal?.throwIfAborted()
    if (skill === undefined || !isUserInvocable(skill)) continue
    instructions.push(renderSkillContent(skill))
    resolved.push(name)
  }
  return { instructions, names: resolved }
}

/** Record the actual injected blocks so native Chat can link the owner's skill tokens. */
export function appendSkillInvocations(session, request, nativeExpansions) {
  for (const [index, name] of (request.gestures ?? []).entries()) {
    // A runtime that expands the gesture itself (Hermes) has no pshermes-rendered instruction;
    // its own expansion is what the owner would see behind the chip. Without either, there is
    // nothing to link and writing undefined text would put non-JSON data in the durable log.
    // Each gesture keeps its own expansion: one message per skill, not the whole joined prompt.
    const text = request.instructions[index] ?? nativeExpansions?.[index]
    if (typeof text !== 'string') continue
    session.append('user/message', {
      id: randomUUID(), role: 'user', source: { kind: 'skill-invocation', name, form: 'instructions' },
      content: [{ type: 'text', text }],
    }, { surfaceOp: 'append' })
  }
}

/**
 * Remove resolved `/name` gestures from the prompt text.
 *
 * Pi resolves a leading `/name` as one of its own commands and answers
 * `handled` without running a model turn, so a prompt carrying the gesture never
 * reaches the model. The instruction block already says which skill applies.
 *
 * @param text - the owner's typed text.
 * @param names - skill names already rendered into instructions.
 * @returns the text without those gestures.
 */
export function withoutSkillGestures(text, names) {
  if (!names.length) return text
  return text.replace(SKILL_GESTURE, (match, lead, name) => names.includes(name) ? lead : match).trim()
}
