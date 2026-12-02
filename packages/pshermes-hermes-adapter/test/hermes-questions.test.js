import assert from 'node:assert/strict'
import { test } from 'node:test'
import { askHermesClarify, askHermesApproval } from '../src/hermes-questions.js'

const signal = new AbortController().signal
const params = questions => ({ session_id: 'native', questions })

test('a choice question maps to one dsh question and answers with the selected label', async () => {
  const agent = { id: 'hermes-view' }
  let request
  const result = await askHermesClarify({ async ask(value) {
    request = value
    return { answers: [{ id: 'q0', selected: ['Block'] }] }
  } }, agent, params([{ qid: 'q0', question: 'Permission', choices: ['Allow', 'Block'], multi_select: false }]), signal)
  assert.equal(request.agent, agent)
  assert.equal(request.signal, signal)
  assert.deepEqual(request.questions, [{ id: 'q0', question: 'Permission', options: [{ label: 'Allow' }, { label: 'Block' }] }])
  assert.deepEqual(result, { answers: { q0: 'Block' } })
})

test('a question with no choices asks for free text and returns what was typed', async () => {
  let request
  const result = await askHermesClarify({ async ask(value) {
    request = value
    return { answers: [{ id: 'q0', selected: [], custom: 'a name' }] }
  } }, {}, params([{ qid: 'q0', question: 'Name?', choices: null, multi_select: false }]), signal)
  assert.deepEqual(request.questions, [{ id: 'q0', question: 'Name?' }])
  assert.deepEqual(result, { answers: { q0: 'a name' } })
})

test('a multi-select answer becomes the JSON array string Hermes decodes', async () => {
  const result = await askHermesClarify({ async ask() {
    return { answers: [{ id: 'q0', selected: ['staging', 'prod'] }] }
  } }, {}, params([{ qid: 'q0', question: 'Targets', choices: ['staging', 'prod', 'local'], multi_select: true }]), signal)
  assert.deepEqual(JSON.parse(result.answers.q0), ['staging', 'prod'])
})

test('multi-select keeps typed text alongside the selected labels', async () => {
  const result = await askHermesClarify({ async ask() {
    return { answers: [{ id: 'q0', selected: ['staging'], custom: 'canary' }] }
  } }, {}, params([{ qid: 'q0', question: 'Targets', choices: ['staging', 'prod'], multi_select: true }]), signal)
  assert.deepEqual(JSON.parse(result.answers.q0), ['staging', 'canary'])
})

test('a batch of questions is asked once and answered per question id', async () => {
  let count = 0
  let request
  const result = await askHermesClarify({ async ask(value) {
    count += 1
    request = value
    return { answers: [{ id: 'q0', selected: ['A'] }, { id: 'q1', selected: [], custom: 'typed' }] }
  } }, {}, params([
    { qid: 'q0', question: 'First', choices: ['A', 'B'], multi_select: false },
    { qid: 'q1', question: 'Second', choices: null, multi_select: false },
  ]), signal)
  assert.equal(count, 1)
  assert.equal(request.questions.length, 2)
  assert.deepEqual(result, { answers: { q0: 'A', q1: 'typed' } })
})

test('a skipped or unanswered question is null, not an invented label', async () => {
  const result = await askHermesClarify({ async ask() {
    return { answers: [{ id: 'q0', selected: [], custom: '' }] }
  } }, {}, params([{ qid: 'q0', question: 'Pick', choices: ['A'], multi_select: false }]), signal)
  assert.deepEqual(result, { answers: { q0: null } })
})

test('cancellation cancels the whole clarify instead of choosing an option', async () => {
  const cancelled = code => ({ ask: async () => { throw Object.assign(new Error(code), { code }) } })
  // Hermes reports "cancelled" only when the result carries no `answers` key at all; a null value
  // would be merged as an empty submitted batch and tell the model the user answered.
  assert.deepEqual(await askHermesClarify(cancelled('ASK_CANCELLED'), {}, params([{ qid: 'q0', question: 'Pick', choices: ['A'] }]), signal), {})
  assert.deepEqual(await askHermesClarify(cancelled('ASK_ABORTED'), {}, params([{ qid: 'q0', question: 'Pick', choices: ['A'] }]), signal), {})
  assert.equal('answers' in await askHermesClarify(cancelled('ASK_CANCELLED'), {}, params([{ qid: 'q0', question: 'Pick', choices: ['A'] }]), signal), false)
})

test('an answer naming an option Hermes never offered is refused', async () => {
  const service = { ask: async () => ({ answers: [{ id: 'q0', selected: ['invented'] }] }) }
  await assert.rejects(askHermesClarify(service, {}, params([{ qid: 'q0', question: 'Pick', choices: ['A'] }]), signal), /offered|Invalid/)
})

test('a service failure that is not a cancellation surfaces as an error', async () => {
  const service = { ask: async () => { throw Object.assign(new Error('no provider'), { code: 'NO_PROVIDER' }) } }
  await assert.rejects(askHermesClarify(service, {}, params([{ qid: 'q0', question: 'Pick', choices: ['A'] }]), signal), /no provider/)
})

test('an answer for the wrong question id is refused rather than misapplied', async () => {
  const service = { ask: async () => ({ answers: [{ id: 'other', selected: ['A'] }] }) }
  await assert.rejects(askHermesClarify(service, {}, params([{ qid: 'q0', question: 'Pick', choices: ['A'] }]), signal), /Invalid|wrong/)
})

const approval = (request_id, choices, extra = {}) => ({ session_id: 'native', request_id, command: 'rm -rf /tmp/x', description: '', choices, ...extra })

test('an approval offers exactly the choices Hermes proposed', async () => {
  let request
  const result = await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'pshermes-approval:req-1', selected: ['once'] }] }
  } }, { id: 'view' }, approval('req-1', ['once', 'deny'], { description: 'Delete a directory' }), signal)
  assert.deepEqual(request.questions[0].options, [{ label: 'once' }, { label: 'deny' }])
  assert.deepEqual(request.questions[0].intent, { kind: 'approval', approve: 'once', reject: 'deny' })
  // A fenced block keeps the composer's Markdown renderer from eating the command's own characters.
  assert.equal(request.questions[0].detail, '```\nrm -rf /tmp/x\n```')
  assert.equal(request.questions[0].question, 'Delete a directory')
  assert.deepEqual(result, { choice: 'once' })
})

test('an approval omits the session grant and keeps the always action', async () => {
  let request
  const result = await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'pshermes-approval:req-2', selected: ['always'] }] }
  } }, {}, approval('req-2', ['once', 'session', 'always', 'deny']), signal)
  assert.deepEqual(request.questions[0].options.map(o => o.label), ['once', 'always', 'deny'])
  assert.equal(request.questions[0].intent.always, 'always')
  assert.deepEqual(result, { choice: 'always' })
})

test('an approval dsh can express still carries the intent', async () => {
  let request
  await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'pshermes-approval:req-8', selected: ['always'] }] }
  } }, {}, approval('req-8', ['once', 'always', 'deny']), signal)
  assert.deepEqual(request.questions[0].options, [{ label: 'once' }, { label: 'always' }, { label: 'deny' }])
  assert.deepEqual(request.questions[0].intent, { kind: 'approval', approve: 'once', reject: 'deny', always: 'always' })
})

test('a denied approval answers deny and nothing else', async () => {
  const result = await askHermesApproval({ async ask() {
    return { answers: [{ id: 'pshermes-approval:req-3', selected: ['deny'] }] }
  } }, {}, approval('req-3', ['once', 'deny']), signal)
  assert.deepEqual(result, { choice: 'deny' })
})

test('a natively withdrawn approval answers nothing, because cancellation is not refusal', async () => {
  const withdrawn = new AbortController()
  withdrawn.abort()
  const service = { ask: async () => { throw Object.assign(new Error('ASK_ABORTED'), { code: 'ASK_ABORTED' }) } }
  assert.equal(await askHermesApproval(service, {}, approval('req-4', ['once', 'deny']), withdrawn.signal), undefined)
})

test('a locally dismissed approval surfaces so its native wait can be withdrawn', async () => {
  const service = { ask: async () => { throw Object.assign(new Error('dismissed'), { code: 'ASK_CANCELLED' }) } }
  // Hermes withdrew nothing here: its queue stays blocked until something answers. Throwing lets the
  // caller answer with an error frame, which Hermes retires as cancelled-not-denied.
  await assert.rejects(askHermesApproval(service, {}, approval('req-16', ['once', 'deny']), signal), /dismissed/)
})

test('an approval offering only once carries no intent, because dsh requires a reject action', async () => {
  let request
  const result = await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'pshermes-approval:req-5', selected: ['once'] }] }
  } }, {}, approval('req-5', ['once']), signal)
  assert.deepEqual(request.questions[0].options, [{ label: 'once' }])
  // dsh builds [approve, reject] for an approval intent and requires exactly those options;
  // a single-option set therefore fails BAD_INTENT unless the intent is dropped.
  assert.equal(request.questions[0].intent, undefined)
  assert.deepEqual(result, { choice: 'once' })
})

test('an approval with no command detail still renders, rather than carrying an invalid intent', async () => {
  let request
  await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'pshermes-approval:req-9', selected: ['deny'] }] }
  } }, {}, { session_id: 'native', request_id: 'req-9', description: 'Delete a directory', choices: ['once', 'deny'] }, signal)
  assert.deepEqual(request.questions[0].options, [{ label: 'once' }, { label: 'deny' }])
  assert.equal(request.questions[0].intent, undefined, 'an intent without detail would be refused')
})

test('a restricted approval never invents a deny action', async () => {
  let request
  await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'pshermes-approval:req-7', selected: ['once'] }] }
  } }, {}, approval('req-7', ['once', 'session']), signal)
  assert.deepEqual(request.questions[0].options, [{ label: 'once' }])
  assert.equal(request.questions[0].intent, undefined)
})

test('an approval answer outside the offered choices is refused', async () => {
  const service = { ask: async () => ({ answers: [{ id: 'pshermes-approval:req-6', selected: ['always'] }] }) }
  await assert.rejects(askHermesApproval(service, {}, approval('req-6', ['once', 'deny']), signal), /offered|Invalid/)
})

test('a hidden session grant is rejected even when Hermes originally offered it', async () => {
  const service = { ask: async ({ questions }) => ({ answers: [{ id: questions[0].id, selected: ['session'] }] }) }
  await assert.rejects(askHermesApproval(service, {}, approval('req', ['once', 'session', 'deny']), signal), /offered/)
})

test('a typed approval answer re-asks instead of failing the request', async () => {
  const answers = [{ id: 'pshermes-approval:req-10', selected: [], custom: 'looks risky' }, { id: 'pshermes-approval:req-10', selected: ['deny'] }]
  let calls = 0
  const result = await askHermesApproval({ async ask() { return { answers: [answers[calls++]] } } }, {},
    approval('req-10', ['once', 'deny']), signal)
  // The stock composer always offers a free-text row, so weak input is expected rather than exceptional;
  // reporting a service failure would make Hermes withdraw the approval entirely.
  assert.equal(calls, 2)
  assert.deepEqual(result, { choice: 'deny' })
})

test('a skipped approval re-asks instead of abandoning a still-pending native wait', async () => {
  const answers = [{ id: 'pshermes-approval:req-11', selected: [], custom: '' }, { id: 'pshermes-approval:req-11', selected: ['deny'] }]
  let calls = 0
  const result = await askHermesApproval({ async ask() { return { answers: [answers[calls++]] } } }, {},
    approval('req-11', ['once', 'deny']), signal)
  // Skipping the card withdraws nothing natively: Hermes' approval queue stays blocked until
  // something answers it. Silently returning would leave the request waiting out its deadline.
  assert.equal(calls, 2)
  assert.deepEqual(result, { choice: 'deny' })
})

test('skipping an approval every time yields no answer rather than a fabricated one', async () => {
  const result = await askHermesApproval({ async ask() { return { answers: [{ id: 'pshermes-approval:req-14', selected: [], custom: '' }] } } }, {},
    approval('req-14', ['once', 'deny']), signal)
  // Exhausting the retries must not invent a choice; the caller writes no frame.
  assert.equal(result, undefined)
})

test('an approval with no choices is refused before presenting an unanswerable card', async () => {
  let asked = false
  await assert.rejects(askHermesApproval({ async ask() { asked = true; return { answers: [] } } }, {},
    { session_id: 'native', request_id: 'req-12', description: 'x', choices: [] }, signal), /no choices|unsupported/i)
  assert.equal(asked, false)
})

test('a command containing its own fence is still delimited correctly', async () => {
  let request
  const command = ['cat > README.md <<EOF', '```sh', 'npm test', '```', 'EOF'].join('\n')
  await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'pshermes-approval:req-15', selected: ['deny'] }] }
  } }, {}, approval('req-15', ['once', 'deny'], { command }), signal)
  const detail = request.questions[0].detail
  // A fixed triple-backtick wrapper is closed early by the command's own fence and the rest becomes
  // Markdown. The delimiters must be longer than any run inside the command.
  assert.match(detail, /^`{4,}\n/, 'the opening fence must outrun every backtick run in the command')
  assert.match(detail, /\n`{4,}$/)
  assert.ok(detail.includes('```sh'), 'the command text itself must be preserved verbatim')
  assert.ok(detail.includes('npm test'))
})

test('a command that looks like Markdown is shown literally', async () => {
  let request
  await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'pshermes-approval:req-13', selected: ['deny'] }] }
  } }, {}, approval('req-13', ['once', 'deny'], { command: 'echo `date` and *glob*' }), signal)
  // The composer renders detail as Markdown, so a bare command loses its backticks and strays.
  assert.match(request.questions[0].detail, /`echo `date` and \*glob\*`|```[\s\S]*echo `date` and \*glob\*[\s\S]*```/)
})
