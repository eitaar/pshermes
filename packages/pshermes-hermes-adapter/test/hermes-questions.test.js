import assert from 'node:assert/strict'
import { test } from 'node:test'
import { askHermesClarify } from '../src/hermes-questions.js'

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
  assert.deepEqual(await askHermesClarify(cancelled('ASK_CANCELLED'), {}, params([{ qid: 'q0', question: 'Pick', choices: ['A'] }]), signal),
    { answers: null })
  assert.deepEqual(await askHermesClarify(cancelled('ASK_ABORTED'), {}, params([{ qid: 'q0', question: 'Pick', choices: ['A'] }]), signal),
    { answers: null })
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
