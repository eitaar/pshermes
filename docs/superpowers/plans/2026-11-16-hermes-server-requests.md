# Hermes Server Requests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the WebUI answer Hermes `clarify` and `approval` requests, so a Hermes question or dangerous-command prompt reaches dsh's question composer and its answer returns to the same native request.

**Architecture:** Three changes in one direction of flow. `gateway.js` learns the other half of JSON-RPC — a peer can now ask *us* — and advertises the capability Hermes requires before it will ask at all. A new `hermes-questions.js` maps Hermes' two structured request shapes onto dsh's `userQuestions` service and back. `runtime.js` wires that handler to the live session, advertising before `session.resume` and refusing to answer another session's request.

**Tech Stack:** Node.js ESM, `node:test` + `node:assert/strict`, raw RFC 6455 WebSocket (already implemented in `gateway.js`), dsh `userQuestions` service.

**Spec:** `docs/superpowers/specs/2026-11-16-hermes-server-requests-design.md`

**Path prefixes used below:** `PS/` = `packages/pshermes-hermes-adapter/`. `H/` = `%LOCALAPPDATA%/hermes/hermes-agent/`. `D/` = the installed dsh `node_modules/@deepseek-ai/`.

## Global Constraints

- Do not modify Hermes, Pi or dsh core. Both sides of this protocol are public contracts.
- The command text is displayed exactly as Hermes sent it. Hermes redacts server-side (`H/tui_gateway/server.py:774-777`); pshermes performs no redaction and no re-derivation of `choices`.
- A cancelled approval is **not** a `deny`. Withhold the response frame and let Hermes' queue withdraw the request.
- A window-owned server-request method is declined with JSON-RPC `4404`. Any other unsupported method
  is left unanswered, because Hermes' secret/sudo callbacks store a unanimous-decline error string as
  the credential.
- Every new test is native-free: no real Hermes, no inference, no browser.
- `approval.received`, `all`/resolve-all, permission profiles, `setup_beat`, sudo/secret/vault prompts and window-owned bridges are out of scope.
- Reconnect replay of open requests is out of scope for this plan and is recorded as a known limit in the spec.

## Review Focus

- **A request for a different session arrives.** Two views of different conversations are open. Answering the wrong one must not happen; the handler ignores requests whose `session_id` is not this runtime's native session.
- **`clarify` with no `choices`.** The tool is asking for free text. The card must offer a text answer, and the reply must be the typed text, not a fabricated option label.
- **`clarify` multi-select that also carries typed text.** dsh allows selecting labels *and* typing an "Other" answer; Hermes wants one JSON array string. Both parts must survive.
- **Approval cancelled by Stop or interrupt.** The card must disappear and no `choice` may be written, because a written `deny` would tell Hermes the user refused a command they never saw.
- **`choices` limited by `allow_session`/`smart_denied`.** Hermes may offer only `once` and `deny`. The card must show exactly those; offering `always` would let the user grant a permission the queue never proposed.
- **A response frame arrives for an id we already answered.** Late answers after timeout must not throw or crash the socket loop.

---

### Task 1: Answer server→client requests in the gateway client

**Files:**
- Modify: `PS/src/gateway.js:126-152` (`#dispatch`, `#listeners`, `onEvent`)
- Test: `PS/test/gateway.test.js` (append)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `GatewayClient.onServerRequest(handler: (request: {id: string|number, method: string, params: object}) => void): () => void` — the disposer removes the handler.
  - `GatewayClient.respond(id: string|number, result: object): void`
  - `GatewayClient.respondError(id: string|number, code: number, message?: string): void`
  - `GatewayClient.request(method, params)` unchanged.

- [ ] **Step 1: Write the failing test**

Append to `PS/test/gateway.test.js`. The existing `gateway(t, handleRequest)` helper opens a fake socket and returns `{client, socket}`; `frame(payload)` encodes a server frame.

```js
test('a server-initiated request reaches the handler, and its response frame is written back', async t => {
  const { client, socket } = await gateway(t, (request, response) => response.end('{}'))
  const seen = []
  const dispose = client.onServerRequest(request => seen.push(request))
  t.after(dispose)
  socket.write(frame({ jsonrpc: '2.0', id: 'srq-abc123', method: 'clarify',
    params: { session_id: 'native', questions: [{ qid: 'q0', question: 'Which?', choices: ['A', 'B'] }] } }))
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(seen, [{ id: 'srq-abc123', method: 'clarify',
    params: { session_id: 'native', questions: [{ qid: 'q0', question: 'Which?', choices: ['A', 'B'] }] } }])
  client.respond('srq-abc123', { answers: { q0: 'A' } })
  const written = await readFrame(socket)
  assert.deepEqual(JSON.parse(written), { jsonrpc: '2.0', id: 'srq-abc123', result: { answers: { q0: 'A' } } })
})

test('gateway request routing keeps own responses, events and server requests apart', async t => {
  const { client, socket } = await gateway(t, (request, response) => response.end('{}'))
  const events = []
  const requests = []
  t.after(client.onEvent((type, payload) => events.push([type, payload])))
  t.after(client.onServerRequest(request => requests.push(request.method)))
  // An event notification is not a server request.
  socket.write(frame({ jsonrpc: '2.0', method: 'event', params: { type: 'session.info', payload: { model: 'm' }, session_id: 'native' } }))
  // A response to a request we sent is not a server request either.
  const pending = client.request('session.history', { session_id: 'native' })
  const askId = JSON.parse(await readFrame(socket)).id
  socket.write(frame({ jsonrpc: '2.0', id: askId, result: { count: 0, messages: [] } }))
  await pending
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(events, [['session.info', { model: 'm' }]])
  assert.deepEqual(requests, [])
})

test('an unknown server method is answered with -32601 rather than a result', async t => {
  const { client, socket } = await gateway(t, (request, response) => response.end('{}'))
  client.onServerRequest(request => client.respondError(request.id, -32601, 'method not found'))
  socket.write(frame({ jsonrpc: '2.0', id: 'srq-zzz999', method: 'preview.read', params: { session_id: 'native' } }))
  const written = JSON.parse(await readFrame(socket))
  assert.deepEqual(written, { jsonrpc: '2.0', id: 'srq-zzz999', error: { code: -32601, message: 'method not found' } })
})

test('a server request carrying no method is ignored instead of answered', async t => {
  const { client, socket } = await gateway(t, (request, response) => response.end('{}'))
  const seen = []
  client.onServerRequest(request => seen.push(request))
  socket.write(frame({ jsonrpc: '2.0', id: 'srq-nomethod' }))
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(seen, [])
})

test('a late answer to a request already settled does not crash or reach a handler', async t => {
  const { client, socket } = await gateway(t, (request, response) => response.end('{}'))
  const seen = []
  client.onServerRequest(request => seen.push(request))
  // The user answered, then Hermes cancelled the same request and the card's answer lands anyway.
  socket.write(frame({ jsonrpc: '2.0', id: 'srq-late', result: { choice: 'once' } }))
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(seen, [])
  // The socket is still usable: a real request afterwards is still delivered.
  socket.write(frame({ jsonrpc: '2.0', id: 'srq-next', method: 'clarify', params: { session_id: 'native', questions: [] } }))
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(seen.map(request => request.method), ['clarify'])
})
```

`readFrame(socket)` is a new local helper in the test file; add it beside `frame`:

```js
function readFrame(socket) {
  return new Promise(resolve => {
    const onData = chunk => { socket.off('data', onData); resolve(unmask(Buffer.from(chunk))) }
    socket.on('data', onData)
  })
}
```

The client masks every frame it writes, so `unmask` must undo the mask. Write it with the existing knowledge that byte 0 is `0x80 | opcode`, byte 1 carries `0x80 | length` for short frames, and the next four bytes are the mask.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/gateway.test.js`
Expected: FAIL — `client.onServerRequest is not a function`.

- [ ] **Step 3: Implement the dispatch branch and the three methods in `PS/src/gateway.js`**

In `#dispatch`, after the existing `#pending` branch and before the `event` check, add a branch that triggers only when the frame carries a `method` string. A frame with an `id` but no `method` is not a server request (it is a malformed response) and is ignored. Notify handlers with `{id: message.id, method: message.method, params: message.params ?? {}}`.

Add a `#serverRequestHandlers = new Set()` field next to `#listeners`, and:

```js
/** Subscribe to server-initiated requests; return a disposer for this handler. */
onServerRequest(handler) {
  this.#serverRequestHandlers.add(handler)
  return () => { this.#serverRequestHandlers.delete(handler) }
}

/** Answer an open server request. */
respond(id, result) { this.#writeReply({ jsonrpc: '2.0', id, result }) }

/** Refuse an open server request without settling it; 4404 is Hermes' own "not shown here" decline. */
respondError(id, code, message) {
  this.#writeReply({ jsonrpc: '2.0', id, error: { code, ...(message === undefined ? {} : { message }) } })
}

#writeReply(payload) { this.#write(0x1, Buffer.from(JSON.stringify(payload), 'utf8')) }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/gateway.test.js`
Expected: PASS, and the pre-existing canonical-history tests in that file still pass.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/gateway.js packages/pshermes-hermes-adapter/test/gateway.test.js
git commit -m "feat(pshermes-hermes-adapter): answer Hermes server-initiated requests"
```

---

### Task 2: Advertise the capability Hermes requires before it asks

**Files:**
- Modify: `PS/src/gateway.js` (add one method)
- Test: `PS/test/gateway.test.js` (append)

**Interfaces:**
- Consumes: `respond`/`request` from Task 1.
- Produces: `GatewayClient.advertiseServerRequests(): Promise<string[]>` — resolves with the method list Hermes echoes; rejects when Hermes refuses the advertisement.

- [ ] **Step 1: Write the failing test**

```js
test('advertising server requests reports the methods Hermes will ask', async t => {
  const { client, socket } = await gateway(t, (request, response) => response.end('{}'))
  const advertising = client.advertiseServerRequests()
  const sent = JSON.parse(await readFrame(socket))
  assert.deepEqual(sent, { jsonrpc: '2.0', id: sent.id, method: 'client.capabilities', params: { server_requests: true } })
  socket.write(frame({ jsonrpc: '2.0', id: sent.id,
    result: { server_requests: ['approval', 'clarify'] } }))
  assert.deepEqual(await advertising, ['approval', 'clarify'])
})

test('a refused advertisement rejects instead of claiming the capability', async t => {
  const { client, socket } = await gateway(t, (request, response) => response.end('{}'))
  const advertising = client.advertiseServerRequests()
  const sent = JSON.parse(await readFrame(socket))
  socket.write(frame({ jsonrpc: '2.0', id: sent.id, error: { code: -32601, message: 'unknown method' } }))
  await assert.rejects(advertising, /unknown method/)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/gateway.test.js`
Expected: FAIL — `client.advertiseServerRequests is not a function`.

- [ ] **Step 3: Implement it in `PS/src/gateway.js`**

```js
/**
 * Tell Hermes this connection answers server→client requests. Hermes silently sends nothing to a
 * client that never advertised (`_unanswerable`), so this must complete before a session can ask.
 * @returns the request methods Hermes will use on this connection.
 */
async advertiseServerRequests() {
  const reply = await this.request('client.capabilities', { server_requests: true })
  const methods = reply?.server_requests
  if (!Array.isArray(methods) || methods.some(method => typeof method !== 'string')) {
    throw new Error('Hermes did not confirm the server-request capability')
  }
  return methods
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/gateway.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/gateway.js packages/pshermes-hermes-adapter/test/gateway.test.js
git commit -m "feat(pshermes-hermes-adapter): advertise Hermes server-request capability"
```

---

### Task 3: Map a clarify request onto the dsh question composer

**Files:**
- Create: `PS/src/hermes-questions.js`
- Test: `PS/test/hermes-questions.test.js` (new)

**Interfaces:**
- Consumes: a dsh question service with `ask({agent, questions, signal}) → {answers: [{id, selected: string[], custom?: string}]}` — the same shape `PS/src/pi-questions.js:83` already uses.
- Produces: `askHermesClarify(service, agent, params, signal) → {answers: Record<string, string|null>} | {}`. `{}` (no `answers` key) means cancel-all; `{answers: null}` would be read by Hermes as an empty submitted batch.

- [ ] **Step 1: Write the failing test**

```js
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
    {})
  assert.deepEqual(await askHermesClarify(cancelled('ASK_ABORTED'), {}, params([{ qid: 'q0', question: 'Pick', choices: ['A'] }]), signal),
    {})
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/hermes-questions.test.js`
Expected: FAIL — cannot resolve `../src/hermes-questions.js`.

- [ ] **Step 3: Implement `askHermesClarify` in `PS/src/hermes-questions.js`**

Follow `PS/src/pi-questions.js` for style: a module doc comment naming the native contract, then exported async functions. Build the dsh question list from `params.questions` (omit `options` entirely when `choices` is not a non-empty array; set `multiSelect: true` only when the native request said so and choices exist). Ask once with the whole list.

Reject a result whose `answers.length` does not match the question count, or whose ids are not exactly the requested ids.

Encode per question:
- no choices → `custom` when non-empty, else `null`;
- multi-select → `JSON.stringify([...selected, ...(custom?.trim() ? [custom] : [])])`, or `null` when that array is empty;
- single-select → `custom?.trim()` when non-empty, else `selected[0]` when it is one of the offered labels, else `null`.

Reject any `selected` entry that is not one of the offered labels for that question. Treat `ASK_CANCELLED`/`ASK_ABORTED`, or `signal.aborted`, as `{}` (no `answers` key — Hermes reads a present key as a submitted batch). Let every other error propagate.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/hermes-questions.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/hermes-questions.js packages/pshermes-hermes-adapter/test/hermes-questions.test.js
git commit -m "feat(pshermes-hermes-adapter): map Hermes clarify onto dsh questions"
```

---

### Task 4: Map an approval request onto the dsh question composer

**Files:**
- Modify: `PS/src/hermes-questions.js` (add one export)
- Test: `PS/test/hermes-questions.test.js` (append)

**Interfaces:**
- Consumes: the same service shape as Task 3.
- Produces: `askHermesApproval(service, agent, params, signal) → { choice: 'once'|'session'|'always'|'deny' } | undefined`. `undefined` means cancelled — the caller must not write a response frame.

- [ ] **Step 1: Write the failing test**

```js
test('an approval offers exactly the choices Hermes proposed', async () => {
  let request
  const result = await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'req-1', selected: ['once'] }] }
  } }, { id: 'view' }, { session_id: 'native', request_id: 'req-1', command: 'rm -rf /tmp/x',
    description: 'Delete a directory', choices: ['once', 'deny'] }, signal)
  assert.deepEqual(request.questions[0].options, [{ label: 'once' }, { label: 'deny' }])
  assert.deepEqual(request.questions[0].intent, { kind: 'approval', approve: 'once', reject: 'deny' })
  assert.equal(request.questions[0].detail, 'rm -rf /tmp/x')
  assert.deepEqual(result, { choice: 'once' })
})

test('an unrestricted approval also offers session and always, and the card names always', async () => {
  let request
  const result = await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'req-2', selected: ['always'] }] }
  } }, {}, { session_id: 'native', request_id: 'req-2', command: 'curl x', description: '',
    choices: ['once', 'session', 'always', 'deny'] }, signal)
  assert.deepEqual(request.questions[0].intent, { kind: 'approval', approve: 'once', reject: 'deny', always: 'always' })
  assert.deepEqual(result, { choice: 'always' })
})

test('a denied approval answers deny and nothing else', async () => {
  const result = await askHermesApproval({ async ask() {
    return { answers: [{ id: 'req-3', selected: ['deny'] }] }
  } }, {}, { session_id: 'native', request_id: 'req-3', command: 'x', description: '', choices: ['once', 'deny'] }, signal)
  assert.deepEqual(result, { choice: 'deny' })
})

test('a cancelled approval answers nothing, because cancelling is not refusing', async () => {
  const cancelled = code => ({ ask: async () => { throw Object.assign(new Error(code), { code }) } })
  assert.equal(await askHermesApproval(cancelled('ASK_CANCELLED'), {},
    { session_id: 'native', request_id: 'req-4', command: 'x', description: '', choices: ['once', 'deny'] }, signal), undefined)
})

test('an approval whose choices omit deny is still built from what was offered', async () => {
  let request
  await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'req-5', selected: ['once'] }] }
  } }, {}, { session_id: 'native', request_id: 'req-5', command: 'x', description: '', choices: ['once'] }, signal)
  assert.deepEqual(request.questions[0].options, [{ label: 'once' }])
  assert.deepEqual(request.questions[0].intent, { kind: 'approval', approve: 'once', reject: 'deny' })
})

test('an approval that offers no deny choice omits reject from the intent', async () => {
  let request
  await askHermesApproval({ async ask(value) {
    request = value
    return { answers: [{ id: 'req-7', selected: ['once'] }] }
  } }, {}, { session_id: 'native', request_id: 'req-7', command: 'x', description: '', choices: ['once', 'session'] }, signal)
  assert.deepEqual(request.questions[0].options, [{ label: 'once' }, { label: 'session' }])
  assert.deepEqual(request.questions[0].intent, { kind: 'approval', approve: 'once' })
})

test('an approval answer outside the offered choices is refused', async () => {
  const service = { ask: async () => ({ answers: [{ id: 'req-6', selected: ['always'] }] }) }
  await assert.rejects(askHermesApproval(service, {},
    { session_id: 'native', request_id: 'req-6', command: 'x', description: '', choices: ['once', 'deny'] }, signal), /offered|Invalid/)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/hermes-questions.test.js`
Expected: FAIL — `askHermesApproval` is not exported.

- [ ] **Step 3: Implement `askHermesApproval` in `PS/src/hermes-questions.js`**

One dsh question with `id: params.request_id`, `question` from `params.description` when non-empty else `params.command`, `detail` set to the command wrapped in a fence longer than the longest backtick run it contains (the composer renders `detail` as Markdown), and one option per entry of `params.choices` in the order Hermes sent them, each labelled with the literal choice word.

Build `intent` **only when dsh can express the whole choice set**: `{kind:'approval', approve:'once', reject:'deny', always:'always'}` for exactly `once/always/deny`; `{kind:'approval', approve:'once', reject:'deny'}` for exactly `once/deny`; otherwise omit `intent` entirely — a set without `deny` has no reject action, so dsh refuses it. dsh requires the intent's action labels to equal the options exactly and refuses any mismatch with `BAD_INTENT` (`D/dsh-user-questions/src/index.ts:303-336`), and it has no slot for Hermes' `session` grant. Never drop an option to make the intent fit.

Return `{choice: selected[0]}` when it is one of `params.choices`. Return `undefined` on cancellation, exactly as Task 3 detects it. Reject an answer outside the offered choices.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/hermes-questions.test.js`
Expected: PASS, including all Task 3 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/hermes-questions.js packages/pshermes-hermes-adapter/test/hermes-questions.test.js
git commit -m "feat(pshermes-hermes-adapter): map Hermes approval onto dsh questions"
```

---

### Task 5: Wire the handler to the live Hermes session

**Files:**
- Modify: `PS/src/runtime.js` — imports near the top, `start()` at `:65-92`
- Test: `PS/test/hermes-questions-wiring.test.js` (new)

**Interfaces:**
- Consumes: `advertiseServerRequests`, `onServerRequest`, `respond`, `respondError` (Tasks 1-2); `askHermesClarify`, `askHermesApproval` (Tasks 3-4).
- Produces: `createServerRequestHandler(options) → (request: {id, method, params}) => Promise<void>` exported from `PS/src/runtime.js`, where `options` is `{ client, askClarify, askApproval, sessionId }`:
  - `client` — a gateway client with `respond`/`respondError`.
  - `askClarify(params, signal)` and `askApproval(params, signal)` — bound callbacks that own the dsh service and agent, so the handler never needs to know how a question reaches the composer.
  - `sessionId()` — returns the current native session id, or `undefined` before one exists.
  - The returned handler writes the response and resolves; it never throws.

- [ ] **Step 1: Write the failing test**

Use a fake client recording `respond`/`respondError` calls, and fake `askClarify`/`askApproval` that record the signal they were given. Test names and assertions:

- `'the capability is advertised before any session is resumed'` — with a fake client whose `request` records call order and whose `advertiseServerRequests` resolves to `['approval','clarify']`, assert the advertisement happens before the first `session.resume`.
- `'a clarify for this session reaches the composer and its answer is written back'` — `sessionId()` returns `'native'`, the request names `'native'`, `askClarify` resolves `{answers: {q0: 'A'}}`; assert `respond` was called with `(id, {answers: {q0: 'A'}})`.
- `'a request addressed to another session is not answered'` — request names `'another'`; assert neither `respond` nor `respondError` was called and `askClarify` was not invoked.
- `'a window-owned server request is declined with 4404'` — method `'preview.read'`; assert `respondError(id, 4404, 'not shown here')`. Credential prompts write nothing at all.
- `'a cancelled approval writes no response frame'` — `askApproval` resolves `undefined`; assert `respond` was not called.
- `'request.cancel withdraws the card that is currently asking'` — start a clarify whose `askClarify` never resolves but records its signal; deliver `request.cancel` for that id; assert the recorded signal aborted.
- `'questions are asked one at a time even when two arrive together'` — fire two clarifies without awaiting; assert `askClarify` was invoked once until the first settles, then twice.
- `'a failing ask is reported as an error response, not an exception'` — `askClarify` rejects; assert `respondError` was called with a non-`-32601` code and the handler resolved.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/hermes-questions-wiring.test.js`
Expected: FAIL — the exported handler builder does not exist.

- [ ] **Step 3: Implement the wiring in `PS/src/runtime.js`**

Export `createServerRequestHandler({ client, askClarify, askApproval, sessionId, log })` returning an async handler. Inside: return early when `params.session_id !== sessionId()`; chain onto a per-handler promise so only one ask is open at a time; dispatch `clarify`→`askClarify`, `approval`→`askApproval`; a member of `WINDOW_OWNED` (`preview.read`, `preview.act`, `terminal.read`, `window.read`, `tour`, `theme.apply`) → `respondError(id, 4404, 'not shown here')`; every other unsupported method → **no response at all**, because Hermes turns a unanimous decline into a non-empty `value` its credential callbacks save to `.env`. Wrap the ask in `try/catch`: on a local dismissal or a failure while the native request is still live, answer `respondError(id, -32000, message)` so Hermes' `withdraw_gateway_approval` retires it as cancelled-not-denied (`H/tui_gateway/server.py:832-841`); on a native withdrawal (`request.cancel`) write nothing. Write `respond` only when the mapper returned a value.

The handler also needs to expose the per-request abort: have it keep a `Map` from id to `AbortController` created for the in-flight ask, and return that map's abort function through a second property on the returned function (for example `handler.cancel(id)`) so `start()` can wire `request.cancel` to it without re-deriving state.

In `start()`, after `client` is assigned and **before** `prepare()` can issue `session.resume`: call `await client.advertiseServerRequests()`. If it rejects, log a warning through `log` and continue — an older gateway that lacks the capability never asks, and refusing to start would break conversations that never needed a prompt.

Then build the handler with `askClarify`/`askApproval` bound to `ctx.userQuestions` scoped to the owned dsh Agent (mirror how `agent.js:148-149` obtains `scoped.userQuestions`), register it with `client.onServerRequest(handler)`, and register an `onEvent` listener that calls `handler.cancel(payload.id)` when `type === 'request.cancel'`. Dispose both alongside the existing `stopInfo` listener.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/hermes-questions-wiring.test.js`
Expected: PASS.
- [ ] **Step 5: Run the package suite**

Run: `cd packages/pshermes-hermes-adapter && node --test test/`
Expected: no new failures relative to the pre-change baseline. Record the exact counts.

- [ ] **Step 6: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/runtime.js packages/pshermes-hermes-adapter/test/hermes-questions-wiring.test.js
git commit -m "feat(pshermes-hermes-adapter): answer Hermes questions and approvals in the WebUI"
```

---

### Task 6: Record the known limits where the next reader will look

**Files:**
- Modify: `docs/STATUS.md` (new section at the top, above the first dated heading)

**Interfaces:**
- Consumes: the verified outcome of Task 5's suite run.
- Produces: nothing code depends on.

- [ ] **Step 1: Write the section**

State plainly: what now works (a Hermes `clarify` or `approval` reaches the dsh question composer and its answer returns to the same native request); what was verified (the transport and mapping tests, with the exact counts from Task 5); and what was **not** (no browser acceptance, no real Hermes round trip, no inference). Include the reconnect limit verbatim from the spec's "Known limits": an approval open across a reconnect is not re-delivered because pshermes ignores `open_requests`, so it stays invisible until it times out. Note that permission profiles, resolve-all and the one-string prompts remain out of scope.

- [ ] **Step 2: Verify the links and the claims resolve**

Run: `git grep -n "2026-11-16-hermes-server-requests-design" -- docs`
Expected: the spec path referenced from the new section exists.

- [ ] **Step 3: Commit**

```bash
git add docs/STATUS.md
git commit -m "docs: record the Hermes question and approval bridge"
```
