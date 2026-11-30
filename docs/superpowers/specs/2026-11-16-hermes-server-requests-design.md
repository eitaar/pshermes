# Answer Hermes server→client requests (clarify and approval)

Issue: #63 (first slice). Parent tracker: #58.

Path note: `PS/` is this repository's `packages/pshermes-hermes-adapter/src/`, `H/` is the
installed Hermes tree `%LOCALAPPDATA%/hermes/hermes-agent/`, and `D/` is the installed dsh
`node_modules/@deepseek-ai/`.

## Intent and why

Hermes' gateway may ask *the client* a question and block until it is answered. Two
native features use that half of JSON-RPC: `clarify` (the `clarify` tool) and
`approval` (a dangerous command awaiting a decision). pshermes' gateway client only
handles responses to requests it sent itself and `method: 'event'` notifications
(`PS/gateway.js:126-138`). It never advertises the capability either, so Hermes treats
the connection as a client that cannot answer and, per
`H/tui_gateway/server_requests.py:184` (`_unanswerable`), returns `None` without even
writing the frame.

The user-visible result today: a Hermes command that needs approval shows nothing in
the WebUI, and the agent waits out its own approval deadline or is denied. The clarify
tool silently degrades to "nobody answered". This is a live defect, not a missing
convenience.

Pi already answers questions: `PS/agent.js:148-149` mounts `pi-questions.js` on dsh's
`userQuestions` service. This slice gives Hermes the same outcome through Hermes'
own contract, without sharing Pi's text-format parser (which exists only to reverse
a third-party extension's flattened dialog strings and would corrupt Hermes'
structured payloads).

## Goals

- A Hermes `clarify` request reaches dsh's question composer and its answer returns to
  the same native request.
- A Hermes `approval` request reaches dsh's question composer and its decision returns
  to the same native request, with the command redacted exactly as Hermes sends it.
- Timeout, cancellation, interrupt and Stop remove the card rather than leaving a
  stale one, and never invent an answer.

## Non-goals

- Permission profiles, approval floors, sandbox or YOLO policy (#63's third part). The
  tracker's own precondition ("pin supported question/permission contracts … a tool
  veto is not an OS sandbox") is unresolved and belongs in its own issue.
- `approval.received` acknowledgement and `all` (resolve-all). The queue hands out one
  entry at a time; single resolution is sufficient and avoids a second control surface.
- Window-owned bridges (`preview.*`, `terminal.*`, `window.*`, `tour`), `setup_beat`,
  and the one-string prompts (`sudo`, `secret`, vault, MCP consent). They are not
  questions a WebUI conversation should answer, and each needs its own decision.
- Reconnect replay of open requests (`session.resume` → `open_requests`). Deliberately
  deferred: see "Known limits".

## Constraints

- Do not modify Hermes, Pi or dsh core. Both halves are public contracts.
- The tracker's honesty rule: a displayed control is complete only when native
  behaviour works; missing evidence must not become invented state.
- The adapter must not become a second authority on approval. Hermes' approval queue
  owns the timeout and the withdrawal; pshermes only relays.

## The native contracts (verified in source)

### Capability advertisement (required, easy to miss)

`H/tui_gateway/methods_voice.py:442-450`: `client.capabilities {server_requests: true}`
calls `server_requests.advertise(transport, true)`. Without it `_unanswerable()`
returns `True` and `send()` returns `None` before writing a frame
(`H/tui_gateway/server_requests.py:149-154,184`). The reply echoes the supported
methods.

The `transport` identity is per-connection, so the advertisement must be sent on the
gateway socket itself, immediately after the upgrade, before any session is activated.

### clarify

- Request: `clarify` with `{session_id, questions: [{qid, question, choices|null,
  multi_select}]}` (`H/tui_gateway/contracts/server_requests.py:31-56`).
  `answers` appears only on a reconnect replay.
- Result: `{answers: {qid: string|null}}`, or a result without `answers` meaning
  cancel-all (`:45-52`). The distinction is the *presence of the key*, not its value:
  `H/tui_gateway/server_requests.py:291-300` merges whatever `answers` holds and reports
  `outcome: "submitted"`, and reports `cancelled` only when the key is absent. A local
  cancel therefore answers `{}`, never `{answers: null}`.
- 1–5 questions per request.
- Answer encoding, per `H/tools/clarify_tool.py:36-47` and
  `H/tools/clarify_gateway.py:160-206`:
  - no `choices` → free text; the skip word `skip` means skipped, any other text is the
    answer;
  - single-select → an exact choice label, or free text when the entry awaits text;
  - multi-select → a JSON array **string** of choice labels;
  - a skipped question is `null`.
- Early locks go through a separate `clarify.lock` RPC. We do not use it: dsh's
  composer answers a batch in one submission.

### approval

- Request: `approval` with `{session_id, request_id, command, description, choices,
  allow_permanent, allow_session, smart_denied, tool_name, ...}`
  (`H/tui_gateway/contracts/server_requests.py:150-191`).
- `choices` is a subset of `once | session | always | deny`, derived by
  `_approval_request_payload` (`H/tui_gateway/server.py:764-777`), which also redacts
  the command server-side. **Render the payload as sent**; never re-derive choices or
  re-redact.
- Result: `{choice, all?}` with `choice` one of those four.
- The wait is owned by the approval queue, not by the request: any resolution from any
  surface withdraws the request with a `request.cancel` notification
  (`H/tui_gateway/server.py:818-838`). A client that cannot answer gets a withdrawal,
  not a deny.

### Withdrawal

`request.cancel {id, method, reason}` is emitted once per request that times out or is
cancelled (`H/tui_gateway/server_requests.py:1-20,157-158`). The reason distinguishes
`timeout`, `interrupted`, `session_closed`, `resolved`.

## Design

### 1. `gateway.js`: answer, don't just ask

`GatewayClient` gains a small server-request surface:

- `#dispatch` recognises a frame carrying `method` and an `id` that is **not** one of
  its own pending ids, and hands `{id, method, params}` to a registered handler.
  A response frame (an id in `#pending`) keeps priority; a notification
  (`method === 'event'`) keeps its current path.
- `onServerRequest(handler)` registers that handler and returns a disposer, mirroring
  `onEvent`.
- `respond(id, result)` and `respondError(id, code)` write the response frame.
- `advertiseServerRequests()` sends `client.capabilities {server_requests: true}` and
  resolves with the echoed method list.

One handler at a time is enough: a session has one owner. An unsupported method is never
answered with `-32601`: Hermes turns a unanimous decline into `{value: "<error json>"}`, and
its `secret`/`sudo` callbacks save any non-empty string as the credential. Window-owned
methods are declined with `4404` so another Desktop window can still answer; every other
unsupported method is left unanswered to wait out its native deadline, which cannot
fabricate an answer.

### 2. `hermes-questions.js`: two contracts, two mappers

A new module with two exported functions, each taking the dsh question service, the
owned agent and the abort signal — the same shape `askPiQuestion` has.

**`askHermesClarify(service, agent, params, signal)`**

- Map each `question` to a dsh `AskUserQuestionItem`:
  `{id: qid, question, options: choices?.map(label => ({label})), multiSelect}`.
  With no choices, no `options` — dsh already offers free text.
- Ask once with the whole batch (dsh supports the same small batch shape).
- Encode back into `{answers: {qid: string|null}}`:
  - no `choices` → `selected[0]` if present, else `custom`, else `null`;
  - single-select → the selected label, else `custom`, else `null`;
  - multi-select → `JSON.stringify(selected)` with `custom` appended as an extra
    element when provided, else `null` when nothing was selected.
- Reject an answer naming an option the native request did not offer (same guard
  `pi-questions.js` already applies).
- A cancelled ask (dsh `ASK_CANCELLED`/`ASK_ABORTED`, or an aborted signal) answers
  `{}` — cancel-all, which is a legitimate Hermes outcome, not an invented choice.

**`askHermesApproval(service, agent, params, signal)`**

- One dsh question, `id: params.request_id`, question text from `params.description`
  or the command, `detail: params.command`, one option per native `choices` entry,
  labelled with the native choice word (`once`/`session`/`always`/`deny`) and described
  in the UI's own words.
- Attach `intent: {kind: 'approval', approve, reject, always?}` only when dsh can express
  the whole choice set. dsh requires the intent's action labels to equal the question's
  options exactly — no extra option, no missing one
  (`D/dsh-user-questions/src/index.ts:303-336`, `BAD_INTENT`). Hermes' `session` grant has
  no dsh slot, so the common `once/session/always/deny` set cannot carry the intent; it is
  dropped and the card renders as the generic option list, which still returns the exact
  chosen word. Dropping an option to fit the intent is never acceptable: that would hide a
  permission Hermes offered.
- Answer `{choice}` from the selected label. A cancelled ask answers **nothing**; the
  caller withholds the response frame so the queue's own withdrawal stands. pshermes
  must not translate a cancel into `deny`: those are different events and the payload
  distinguishes them (`H/tui_gateway/server.py:832-838`).

### 3. `runtime.js`: wire it to the live session

- On `start()`, after the socket is up and **before** `session.resume`/`session.create`,
  advertise the capability. If Hermes does not echo `clarify`/`approval`, log it and
  continue — an older gateway simply never asks.
- Register one server-request handler for the client's lifetime.
- Handler:
  - ignore requests whose `session_id` is not this runtime's native session (a
    different view's request must not be answered here);
  - `clarify` → `askHermesClarify`, then `respond`;
  - `approval` → `askHermesApproval`, then `respond`, unless cancelled;
  - a window-owned method → `respondError(id, 4404)`;
  - anything else → no response at all (see the credential note above).
- Parent the dsh question to the owned Agent so it appears in the right conversation.
- Serialise handler invocations: dsh's composer shows one question at a time, and
  Hermes can have a `clarify` and an `approval` open together. Queue them.
- `request.cancel` for a request we are currently displaying must dismiss that card.
  dsh's answer path already resolves on abort, so the disposition is: abort the
  in-flight ask for that id and let the cancel path produce no response frame.

### 4. Tests

Native-free, following `test/gateway.test.js`'s socket harness:

- `gateway.test.js`: a server-initiated frame reaches the handler; a response frame for
  our own id still resolves; an event still dispatches; `respond` writes a frame the
  fake socket reads; a window-owned method gets `4404` and a credential prompt gets no reply; `advertiseServerRequests`
  resolves with the echo and rejects a refusal.
- `hermes-questions.test.js` (new): clarify with choices / without choices /
  multi-select / batch of two; skip yields `null`; a selection not offered is refused;
  cancel yields `{}`; approval maps only the native choices offered,
  returns the exact choice word, and a cancel produces no response.
- `runtime.js` wiring: a fake gateway asserting advertisement precedes `session.resume`,
  foreign-session requests are ignored, and `request.cancel` aborts the in-flight ask.

No real Hermes, no inference, no browser.

## Approaches considered

1. **Share `pi-questions.js` by generalising its walker** — rejected: the walker exists
   to reverse a third-party extension's flattened *text*; Hermes sends structure. A
   shared parser would have to be a union of both and would silently mis-handle
   multi-select.
2. **Answer through Hermes' `request.answer` proxy RPC instead of the response frame** —
   rejected: the frame is the norm; `request.answer` exists for a window answering a
   request it never received, which is a different situation, and it cannot express
   "no handler".
3. **Response frame + capability advertisement (chosen)** — one branch in `#dispatch`,
   one handler, both features. Smallest complete change and the only one that makes
   Hermes' own withdrawal semantics work.

## What is left to the builder

- Exact dsh `ask()` call shape for `intent: {kind: 'approval'}` — confirm the option
  labels dsh expects and whether `reject` must be present.
- Whether `clarify`'s optional `answers` replay field ever needs handling in this
  adapter (this design assumes not).
- Whether to log unmatched methods once or per occurrence.
- Test-file split if `hermes-questions.test.js` grows past the existing convention.

## Known limits (state these plainly, do not paper over)

- **No reconnect replay in this slice.** Hermes re-delivers unanswered requests via
  `session.resume`/`session.events.since` as `open_requests`
  (`H/tui_gateway/server_requests.py:1-20`). pshermes resumes sessions and would ignore
  them, so an approval that was open across a reconnect stays invisible until it times
  out. This is strictly better than today (where it was never visible) but it is not
  complete; it needs its own slice.
- **A question blocks the turn.** That is native Hermes behaviour, not a defect.
- **The command is whatever Hermes already redacted.** pshermes displays it verbatim
  and does not attempt its own redaction.
- **No browser acceptance in this slice.** The stock question composer is already
  exercised by the Pi path; this work proves the transport and the mapping.
