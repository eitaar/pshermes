/** Present Pi's existing RPC dialogs through dsh's scoped question composer. */
export async function askPiQuestion(service, agent, dialog, signal) {
  const options = dialog.method === 'confirm' ? ['Yes', 'No'] : dialog.options
  const question = { id: dialog.id, question: dialog.title || 'Pi' }
  if (options) question.options = options.map(label => ({ label }))
  // The standard composer has no prefill API; keep the original text visible, never submit it automatically.
  const detail = [dialog.message, dialog.placeholder, dialog.prefill].filter(value => typeof value === 'string' && value.length).join('\n\n')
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
  if (dialog.method === 'select' && !answer.selected.length && typeof answer.custom === 'string') return { cancelled: false, value: answer.custom }
  if (dialog.method === 'confirm' && !answer.selected.length) return { cancelled: true }
  if (options) {
    if (answer.selected.length !== 1 || !options.includes(answer.selected[0]) || answer.custom) throw new Error('Choose one of the offered Pi options')
    return dialog.method === 'confirm' ? { cancelled: false, confirmed: answer.selected[0] === 'Yes' }
      : { cancelled: false, value: answer.selected[0] }
  }
  if (answer.selected.length || typeof answer.custom !== 'string') throw new Error('Pi needs a text answer')
  return { cancelled: false, value: answer.custom }
}
