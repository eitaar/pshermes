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
 * @returns {{answers: Record<string, string|null>|null}} null answers means cancel-all.
 */
export async function askHermesClarify(service, agent, params, signal) {
  const questions = params.questions ?? []
  const items = questions.map(clarifyItem)
  let result
  try { result = await service.ask({ agent, questions: items, signal }) }
  catch (error) {
    if (cancelled(error, signal)) return { answers: null }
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
 * One Hermes `approval` request through the composer.
 *
 * The card offers exactly the choices the queue proposed: `allow_session` and `smart_denied` trim
 * that list upstream, so offering a choice Hermes withheld would grant a permission nobody asked for.
 * @returns {{choice: string}|undefined} undefined means cancelled — write no response frame, because
 * a cancel is a withdrawal (`request.cancel`) and a `deny` would report a refusal nobody made.
 */
export async function askHermesApproval(service, agent, params, signal) {
  const choices = Array.isArray(params.choices) ? params.choices : []
  const intent = { kind: 'approval' }
  if (choices.includes('once')) intent.approve = 'once'
  if (choices.includes('deny')) intent.reject = 'deny'
  if (choices.includes('always')) intent.always = 'always'
  const question = {
    id: params.request_id,
    question: params.description || params.command || 'A command awaits your decision',
    detail: params.command,
    options: choices.map(label => ({ label })),
    intent,
  }
  let result
  try { result = await service.ask({ agent, questions: [question], signal }) }
  catch (error) {
    if (cancelled(error, signal)) return undefined
    throw error
  }
  const answerSet = result?.answers
  if (!Array.isArray(answerSet) || answerSet.length !== 1 || answerSet[0]?.id !== params.request_id) {
    throw new Error('Invalid dsh question answer: wrong question id')
  }
  const choice = answerSet[0].selected?.[0]
  if (answerSet[0].custom || answerSet[0].selected?.length !== 1 || !choices.includes(choice)) {
    throw new Error('Invalid approval answer: choose one of the offered options')
  }
  return { choice }
}
