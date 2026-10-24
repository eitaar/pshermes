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

test('a flattened single-select shows clean native radios and answers with the exact offered line', async () => {
  let request
  const result = await askPiQuestion({ ask: async value => {
    request = value
    return { answers: [{ id: 'q', selected: ['Block — denies'] }] }
  } }, {}, { id: 'q', method: 'select', title: '[Perm] Allow?',
    options: ['1. Allow — permits', '2. Block — denies', '3. Type something.'] })
  assert.deepEqual(request.questions, [{ id: 'q', header: 'Perm', question: 'Allow?',
    options: [{ label: 'Allow — permits' }, { label: 'Block — denies' }] }])
  assert.deepEqual(result, { cancelled: false, value: '2. Block — denies' })
})

test('a flattened multi-select becomes a native checkbox question and encodes Pi option numbers', async () => {
  const ask = (selected, custom) => ({ ask: async value => {
    assert.deepEqual(value.questions, [{ id: 'm', question: 'Pick some', header: 'Extras', multiSelect: true,
      options: [{ label: 'Apple — fruit' }, { label: 'Carrot — root' }, { label: 'Cod — fish' }] }])
    return { answers: [{ id: 'm', selected, ...(custom === undefined ? {} : { custom }) }] }
  } })
  const dialog = { id: 'm', method: 'input', placeholder: '1,3; custom answer',
    title: '[Extras] Pick some\n\n1. Apple — fruit\n2. Carrot — root\n3. Cod — fish\n\nEnter the numbers' }
  assert.deepEqual(await askPiQuestion(ask(['Apple — fruit', 'Cod — fish']), {}, dialog), { cancelled: false, value: '1,3' })
  assert.deepEqual(await askPiQuestion(ask(['Carrot — root'], 'and salt'), {}, dialog), { cancelled: false, value: '2; and salt' })
  assert.deepEqual(await askPiQuestion(ask([], 'only text'), {}, dialog), { cancelled: false, value: 'only text' })
  assert.deepEqual(await askPiQuestion(ask([], ''), {}, dialog), { cancelled: true })
  await assert.rejects(askPiQuestion(ask(['invented']), {}, dialog), /offered/)
})

test('unrecognised flattened text stays an ordinary question instead of inventing options', async () => {
  let request
  const result = await askPiQuestion({ ask: async value => {
    request = value
    return { answers: [{ id: 't', selected: [], custom: 'as typed' }] }
  } }, {}, { id: 't', method: 'input', placeholder: 'say something', title: 'Just ask' })
  assert.deepEqual(request.questions, [{ id: 't', question: 'Just ask', detail: 'say something' }])
  assert.deepEqual(result, { cancelled: false, value: 'as typed' })
})

test('option previews move out of the question text and under their own option', async () => {
  let request
  await askPiQuestion({ ask: async value => {
    request = value
    return { answers: [{ id: 'q', selected: [] }] }
  } }, {}, { id: 'q', method: 'select', title: '[Test 1/3] Which layout variant does this preview show?\n\n--- 1. Simple list preview ---\n+---+\n| A |\n+---+\n\n--- 2. Split pane preview ---\n+--+--+\n| A| B|\n+--+--+',
  options: ['1. Simple list preview — one', '2. Split pane preview — two', '3. Type something.'] })
  assert.deepEqual(request.questions, [{ id: 'q', header: 'Test 1/3', question: 'Which layout variant does this preview show?',
    options: [{ label: 'Simple list preview — one', description: '+---+\n| A |\n+---+' },
      { label: 'Split pane preview — two', description: '+--+--+\n| A| B|\n+--+--+' }] }])
})

test('an unrecognised preview block stays in the question text instead of being dropped', async () => {
  let request
  await askPiQuestion({ ask: async value => {
    request = value
    return { answers: [{ id: 'q', selected: [] }] }
  } }, {}, { id: 'q', method: 'select', title: 'Pick\n\n--- loose block\nkept',
    options: ['1. A — a', '2. B — b', '3. Type something.'] })
  assert.equal(request.questions[0].question, 'Pick\n\n--- loose block\nkept')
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
