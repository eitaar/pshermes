/**
 * Answer Hermes server→client requests through dsh's scoped question composer.
 *
 * Hermes asks with structured payloads (`clarify`, `approval`), not the flattened text dialogs
 * Pi's extensions emit, so this module shares only the composer call with `pi-questions.js`.
 * The encodings below are Hermes' own: a multi-select answer is a JSON array string, a skipped
 * question is null, and a cancelled approval is not a refusal.
 */

/** A dsh answer for one question, or undefined when the composer gave none. */
const answerFor = (answers, id) => answers.find(answer => answer.id === id)

/** Cancellation is the composer giving up, which Hermes distinguishes from an answer. */
const cancelled = (error, signal) => signal?.aborted || error?.code === 'ASK_CANCELLED' || error?.code === 'ASK_ABORTED'

/** Every answer must name a question this request asked, exactly once. */
function verify(answerSet, ids) {
  if (!Array.isArray(answerSet)) throw new Error('Invalid dsh question answer')
  const seen = new Set(answerSet.map(answer => answer?.id))
  if (answerSet.length !== ids.length || seen.size !== ids.length) {
    throw new Error('Invalid dsh question answer: wrong question set')
  }
  for (const answer of answerSet) {
    if (!ids.includes(answer.id)) throw new Error('Invalid dsh question answer: wrong question id')
  }
}

/** Refuse a selection Hermes never offered; a fabricated label would answer a different question. */
function verifySelection(selected, choices, id) {
  if (!Array.isArray(selected)) throw new Error('Invalid dsh question answer')
  for (const label of selected) {
    if (!choices.includes(label)) throw new Error(`Invalid answer for ${id}: choose one of the offered options`)
  }
}

/** One Hermes clarify question as a dsh composer item; no options means "type an answer". */
function clarifyItem({ qid, question, choices, multi_select: multi }) {
  const item = { id: qid, question }
  if (!Array.isArray(choices) || !choices.length) return item
  item.options = choices.map(label => ({ label }))
  if (multi) item.multiSelect = true
  return item
}

/**
 * One Hermes `clarify` request through the composer.
 * @returns {{answers: Record<string, string|null>}} or `{}` when the user cancelled. Cancellation
 * must be the result WITHOUT an `answers` key: Hermes treats a present key as a submitted batch and
 * only an absent one as `outcome: "cancelled"` (`H/tui_gateway/server_requests.py:291-300`).
 */
export async function askHermesClarify(service, agent, params, signal) {
  const questions = params.questions ?? []
  const items = questions.map(clarifyItem)
  let result
  try { result = await service.ask({ agent, questions: items, signal }) }
  catch (error) {
    if (cancelled(error, signal)) return {}
    throw error
  }
  const answerSet = result?.answers
  verify(answerSet, questions.map(question => question.qid))
  const answers = {}
  for (const question of questions) {
    const answer = answerFor(answerSet, question.qid)
    const choices = Array.isArray(question.choices) && question.choices.length ? question.choices : null
    const selected = answer?.selected ?? []
    const custom = typeof answer?.custom === 'string' && answer.custom.trim() ? answer.custom : undefined
    if (choices) verifySelection(selected, choices, question.qid)
    if (!choices) { answers[question.qid] = custom || selected[0] || null; continue }
    if (question.multi_select) {
      const picked = [...selected, ...(custom ? [custom] : [])]
      answers[question.qid] = picked.length ? JSON.stringify(picked) : null
    } else answers[question.qid] = custom || selected[0] || null
  }
  return { answers }
}

/**
 * The approval intent dsh accepts for this choice set, or undefined when it accepts none.
 *
 * dsh builds `[approve, reject]` (plus an optional `always`) and then requires the question's
 * options to be exactly those labels, with no others (`D/dsh-user-questions/src/index.ts:303-336`,
 * `BAD_INTENT`). Three consequences:
 * - a set with no `deny` has no reject action and cannot carry an intent;
 * - Hermes' `session` grant has no dsh slot, so any set containing it cannot carry one;
 * - an intent also requires `detail`, so a request with no command detail cannot carry one.
 *
 * Dropping the intent only changes presentation, never the options offered: the card still returns
 * the exact chosen word.
 */
function approvalIntent(choices, detail) {
  if (typeof detail !== 'string' || detail === '') return undefined
  if (choices.length === 3 && choices.includes('once') && choices.includes('always') && choices.includes('deny')) {
    return { kind: 'approval', approve: 'once', reject: 'deny', always: 'always' }
  }
  if (choices.length === 2 && choices.includes('once') && choices.includes('deny')) {
    return { kind: 'approval', approve: 'once', reject: 'deny' }
  }
  return undefined
}

/**
 * A command shown literally. The composer renders `detail` as Markdown, so a bare shell command
 * loses its backticks and asterisks and the approver reads something other than what will run.
 * The fence must outrun every backtick run inside the command, or a command that writes a fenced
 * document closes the block early and the rest of it renders as Markdown. Hermes has already
 * redacted the text; this only stops Markdown from eating the characters.
 */
function literal(text) {
  const body = String(text).replaceAll('\r\n', '\n')
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map(run => run[0].length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  // A body ending in a newline would put the closing fence on its own blank line.
  return [fence, body.replace(/\n+$/, ''), fence].join('\n')
}

/** How many times one approval may be re-asked before the composer is treated as unusable. */
const MAX_APPROVAL_PROMPTS = 3

/**
 * One Hermes `approval` request through the composer.
 *
 * The card omits the session grant but otherwise preserves Hermes' choices and order:
 * `allow_session` and `smart_denied` trim that list upstream, so offering a choice Hermes withheld
 * would grant a permission nobody asked for.
 *
 * @returns {{choice: string}|undefined} undefined means cancelled — write no response frame, because
 * a cancel is a withdrawal (`request.cancel`) and a `deny` would report a refusal nobody made.
 */
export async function askHermesApproval(service, agent, params, signal) {
  const choices = Array.isArray(params.choices) ? params.choices.filter(label => label !== 'session') : []
  // An approval needs a decision to make; presenting a card with nothing to pick cannot be answered.
  if (!choices.length) throw new Error('Hermes approval offered no choices; nothing to present')
  const detail = typeof params.command === 'string' && params.command !== '' ? literal(params.command) : undefined
  const intent = approvalIntent(choices, detail)
  const question = {
    id: `pshermes-approval:${params.request_id}`,
    question: params.description || params.command || 'A command awaits your decision',
    ...(detail === undefined ? {} : { detail }),
    options: choices.map(label => ({ label })),
    ...(intent === undefined ? {} : { intent }),
  }
  // The composer always offers a free-text row and a skip, so weak input is expected rather than
  // exceptional: re-ask while the request is still live instead of failing it, which would make
  // Hermes withdraw the approval. The bound matters: an answer this loop can never accept would
  // otherwise spin forever.
  for (let attempt = 0; attempt < MAX_APPROVAL_PROMPTS; attempt += 1) {
    let result
    try { result = await service.ask({ agent, questions: [question], signal }) }
    catch (error) {
      // A native withdrawal (`request.cancel` aborted our signal) already retired the request, so
      // answering would fabricate a decision. A LOCAL dismissal (the composer's own dismiss control)
      // withdrew nothing natively: its queue stays blocked until its deadline unless we answer, and
      // an error frame makes Hermes withdraw it as cancelled-not-denied. So only the aborted signal
      // means silence here.
      if (signal?.aborted) return undefined
      throw error
    }
    const answerSet = result?.answers
    if (!Array.isArray(answerSet) || answerSet.length !== 1 || answerSet[0]?.id !== question.id) {
      throw new Error('Invalid dsh question answer: wrong question id')
    }
    const answer = answerSet[0]
    const selected = answer.selected ?? []
    // Free text and a skip are input the card really offers but an approval cannot accept. Re-ask
    // rather than fail the request: a failure tells Hermes this client cannot answer at all, and
    // returning silently would leave its queue blocked until the native deadline.
    if (answer.custom || selected.length === 0) continue
    // A selection naming no offered label cannot come from the composer, so it is a broken caller
    // rather than recoverable user input: fail validation instead of asking again.
    if (selected.length !== 1 || !choices.includes(selected[0])) {
      throw new Error('Invalid approval answer: choose one of the offered options')
    }
    return { choice: selected[0] }
  }
  // Retries exhausted with nothing acceptable: answer nothing rather than invent a decision.
  return undefined
}
