/** Present Pi's existing RPC dialogs through dsh's scoped question composer. */

// Pi's RPC walker flattens a question into one dialog: numbered option lines and,
// for multi-select, this fixed placeholder. shortcut: pinned to
// @juicesharp/rpiv-ask-user-question's walker text; unmatched shapes stay plain text.
const MULTI_PLACEHOLDER = '1,3; custom answer'
const NUMBERED = /^(\d+)\. (.+)$/

/** Split numbered option lines, or undefined when they are not a numbered list. */
function numbered(list) {
  const options = []
  for (const line of list) {
    const match = NUMBERED.exec(line)
    if (!match || Number(match[1]) !== options.length + 1) return undefined
    options.push({ line, label: match[2] })
  }
  return options.length ? options : undefined
}

/** Recover a flattened question: its text, its options and whether it was multi-select. */
function walker(dialog) {
  const split = text => {
    const match = /^\[([^\]]+)\]\s*([\s\S]*)$/.exec(text ?? '')
    return match ? { header: match[1], question: match[2] } : { question: text }
  }
  // Previews are appended as `--- N. Label preview ---` blocks of the title.
  const withPreviews = text => {
    const [head, ...blocks] = (text ?? '').split('\n\n--- ')
    const previews = new Map()
    const leftover = []
    for (const block of blocks) {
      const match = /^(\d+)\. .*? preview ---\n([\s\S]*)$/.exec(block)
      if (match) previews.set(Number(match[1]), match[2])
      else leftover.push(block)
    }
    return { text: [head, ...leftover].join('\n\n--- '), previews }
  }
  if (dialog.method === 'select') {
    const options = numbered(dialog.options ?? [])
    if (!options || options.length < 2) return undefined
    // The walker appends a bare free-text row; dsh's composer already offers one.
    const kept = options.at(-1).label.includes(' — ') ? options : options.slice(0, -1)
    const { text, previews } = withPreviews(dialog.title)
    return { options: kept.map((option, index) => ({
      ...option, ...(previews.has(index + 1) ? { description: previews.get(index + 1) } : {}) })), ...split(text) }
  }
  if (dialog.method !== 'input' || dialog.placeholder !== MULTI_PLACEHOLDER) return undefined
  const blocks = (dialog.title ?? '').split('\n\n')
  const options = numbered((blocks.at(-2) ?? '').split('\n'))
  if (!options) return undefined
  return { multiSelect: true, options, ...split(blocks.slice(0, -2).join('\n\n')) }
}

/** Pi's walker reads 1-based option numbers, with an optional `; free text` suffix. */
function encodeSelection(options, answer) {
  const picked = answer.selected.map(label => options.findIndex(option => option.label === label) + 1).filter(index => index > 0)
  const custom = typeof answer.custom === 'string' ? answer.custom.trim() : ''
  if (!picked.length) return custom
  return custom ? `${picked.join(',')}; ${custom}` : picked.join(',')
}

export async function askPiQuestion(service, agent, dialog, signal) {
  const flattened = walker(dialog)
  const values = new Map()
  const question = { id: dialog.id, question: dialog.title || 'Pi' }
  if (dialog.method === 'confirm') {
    for (const [label, confirmed] of [['Yes', true], ['No', false]]) values.set(label, { confirmed })
    question.options = [...values.keys()].map(label => ({ label }))
  } else if (flattened) {
    for (const option of flattened.options) values.set(option.label, flattened.multiSelect ? undefined : { value: option.line })
    if (flattened.question) question.question = flattened.question
    if (flattened.header) question.header = flattened.header
    if (flattened.multiSelect) question.multiSelect = true
    question.options = flattened.options.map(({ label, description }) => ({ label, ...(description ? { description } : {}) }))
  } else if (dialog.options) {
    for (const option of dialog.options) values.set(option, { value: option })
    question.options = dialog.options.map(label => ({ label }))
  }
  // The stock composer has no prefill API; keep the original text visible, never submit it automatically.
  const detail = flattened ? undefined : [dialog.message, dialog.placeholder, dialog.prefill].filter(value => typeof value === 'string' && value.length).join('\n\n')
  if (detail) question.detail = detail
  let result
  try { result = await service.ask({ agent, questions: [question], signal }) }
  catch (error) {
    if (signal?.aborted || error.code === 'ASK_CANCELLED' || error.code === 'ASK_ABORTED') return { cancelled: true }
    throw error
  }
  const answer = result?.answers?.[0]
  if (result?.answers?.length !== 1 || answer?.id !== dialog.id || !Array.isArray(answer.selected)) throw new Error('Invalid dsh question answer')
  if (!answer.selected.length && !answer.custom) return { cancelled: true }
  if (flattened?.multiSelect) {
    if (answer.selected.some(label => !values.has(label))) throw new Error('Choose one of the offered Pi options')
    return { cancelled: false, value: encodeSelection(flattened.options, answer) }
  }
  if (dialog.method === 'select' && !answer.selected.length) return { cancelled: false, value: answer.custom }
  if (dialog.method === 'confirm') {
    const chosen = values.get(answer.selected[0])
    return chosen && !answer.custom ? { cancelled: false, ...chosen } : { cancelled: true }
  }
  if (values.size) {
    if (answer.selected.length !== 1 || !values.has(answer.selected[0]) || answer.custom) throw new Error('Choose one of the offered Pi options')
    return { cancelled: false, ...values.get(answer.selected[0]) }
  }
  if (answer.selected.length || typeof answer.custom !== 'string') throw new Error('Pi needs a text answer')
  return { cancelled: false, value: answer.custom }
}
