import assert from 'node:assert/strict'
import { test } from 'node:test'
import { askPiQuestion } from '../src/pi-questions.js'

test('Pi selection uses the native question service with the exact owner and returns the offered value', async () => {
  const agent = { id: 'pi-view' }
  const signal = new AbortController().signal
  let request
  const response = await askPiQuestion({ async ask(value) {
    request = value
    return { answers: [{ id: 'q1', selected: ['Block'] }] }
  } }, agent, { id: 'q1', method: 'select', title: 'Permission', options: ['Allow', 'Block'] }, signal)
  assert.equal(request.agent, agent)
  assert.equal(request.signal, signal)
  assert.deepEqual(request.questions, [{ id: 'q1', question: 'Permission', options: [{ label: 'Allow' }, { label: 'Block' }] }])
  assert.deepEqual(response, { cancelled: false, value: 'Block' })
})

test('native text, explicit No, cancellation and service failures retain their meaning', async () => {
  const answer = value => ({ ask: async () => ({ answers: [value] }) })
  const dialog = { id: 'q', method: 'input', title: 'Your answer' }
  assert.deepEqual(await askPiQuestion(answer({ id: 'q', selected: [], custom: 'typed text' }), {}, dialog),
    { cancelled: false, value: 'typed text' })
  assert.deepEqual(await askPiQuestion(answer({ id: 'q', selected: ['No'] }), {}, { ...dialog, method: 'confirm' }),
    { cancelled: false, confirmed: false })
  const rejected = code => ({ ask: async () => { throw Object.assign(new Error(code), { code }) } })
  assert.deepEqual(await askPiQuestion(rejected('ASK_CANCELLED'), {}, dialog), { cancelled: true })
  await assert.rejects(askPiQuestion(rejected('NO_PROVIDER'), {}, dialog), /NO_PROVIDER/)
  for (const invalid of [{ id: 'other', selected: ['Allow'] }, { id: 'q', selected: ['invented'] }, { id: 'q', selected: ['Allow', 'Block'] }]) {
    await assert.rejects(askPiQuestion(answer(invalid), {}, { ...dialog, method: 'select', options: ['Allow', 'Block'] }), /Invalid|offered/)
  }
})

test('the native composer can type a custom selection or skip without inventing an option', async () => {
  const service = custom => ({ ask: async () => ({ answers: [{ id: 'q', selected: [], ...custom }] }) })
  const dialog = { id: 'q', method: 'select', title: 'Choose', options: ['First', 'Second'] }
  assert.deepEqual(await askPiQuestion(service({ custom: 'My own answer' }), {}, dialog), { cancelled: false, value: 'My own answer' })
  assert.deepEqual(await askPiQuestion(service({}), {}, dialog), { cancelled: true })
  assert.deepEqual(await askPiQuestion(service({ custom: 'Yes please' }), {}, { ...dialog, method: 'confirm' }), { cancelled: true })
})

test('editor prefills remain visible as detail, never become an unchosen answer', async () => {
  let request
  const result = await askPiQuestion({ ask: async value => {
    request = value
    return { answers: [{ id: 'edit', selected: [], custom: 'revised' }] }
  } }, {}, { id: 'edit', method: 'editor', title: 'Edit', prefill: 'original text' })
  assert.equal(request.questions[0].detail, 'original text')
  assert.deepEqual(result, { cancelled: false, value: 'revised' })
})
