# Pi dialogs use dsh's standard question composer

Date: 2026-10-24
Scope: replace the adapter's custom Pi question form, reusing the existing Pi RPC question/answer path.

## Change

- `src/client.js`: removes `PiDialog` and its settings-panel form. The stock
  `@deepseek-ai/dsh-client-ui-user-questions` composer owns the questions instead.
- `src/agent.js`: a Pi-only scoped plugin declares `inject: ['userQuestions']`
  and calls `ctx.userQuestions.ask` with the exact registered live Agent.
  No global question listener or native dsh factory replacement is installed.
- `src/pi-questions.js`: maps Pi's `select`, `confirm`, `input` and `editor`
  requests to standard questions, then maps explicit answers back to Pi's
  existing `value`, `confirmed` or `cancelled` response. Custom text is supported;
  confirmation requires an offered Yes or No, never inferred assent.
- `src/pi-runtime.js`: dispatches existing dialog records to that presentation
  callback. Each request has its own cancellation lifetime. Stop sends a
  cancelled response; timeout, child exit, settlement and disposal remove the
  matching question. Late or duplicate responses cannot answer it again.
  The retained legacy HTTP response route still validates offered select values;
  only the native question service can return a typed alternative.
- A missing answerer is reported as an error and the Pi dialog is cancelled,
  never approved automatically. Pi still owns inference and tool execution.

## Primary interfaces checked

- Pi 1.4.0 `docs/rpc-extension-ui.md`: dialog requests already travel as
  `extension_ui_request` / `extension_ui_response`; `ctx.ui.custom()` is not a
  portable RPC rendering API.
- Installed `dsh-user-questions/lib/types/index.d.ts`: `ask({ agent, questions,
  signal })` is the public scoped answerer service and requires an exact live
  root Agent.
- Installed `dsh-client-ui-user-questions/lib/client.js`: its forwarded
  `user-questions/request` listener presents `QuestionComposer` through the
  existing `conversation.composer` slot. No custom React question form is needed.
- Installed `@juicesharp/rpiv-ask-user-question/rpc-fallback.ts`: the Pi tool
  already uses the supported select/input primitives in RPC mode. That existing
  path is unchanged.

## Real UI verification

Used an isolated `DSH_HOME` and `question-check` profile, copied adapter sources,
separate workspace and the named browser `pshermes-question-check`. No user
conversation, global Pi extension installation or model configuration was edited.

A temporary Pi CLI wrapper loaded a verification extension with `-ne -e`.
That extension registered a private `/pshermes-question-test` command and captured
and invoked the installed question tool's actual `execute` function through
`registerAskUserQuestionTool`. This exercises the real tool's RPC fallback and
Pi's real extension UI transport without requesting model inference. Other
command arguments exercised the real confirm/input/timeout primitives.
The fixture is not installed into the ordinary preview.

On dedicated view `session-pshermes-pi-47c63afd-ba73-47b8-894e-71a7209fa0fa`:

| Action in stock dsh composer | Native Pi result |
| --- | --- |
| Select `Second`, Submit | `kind: option`, `answer: Second` |
| Type `My own answer`, Submit | `kind: custom`, exact typed answer |
| Dismiss all questions | `cancelled: true` |
| Select No on confirmation | `false`, not approval |
| Submit `Native free text` | Exact text |
| Let a 3-second dialog expire | `undefined` (fixture reports null), card removed |

The browser regression asserts the exact selected view, the stock
`QuestionComposer.module.css` owner, native radio controls, disappearance of the
question after settlement, and absence of `[data-pshermes-pi-dialog]`. It checks
new result cards, not an old matching paragraph.

After all six interactions the isolated Session Index row for that view
(`storedId e26394c1-f76e-4ae0-963e-027fdd2643cf`) still has `pending: false`, so
answering questions created no uncertain turn and no resend was attempted. The
verification Host was then stopped by its recorded PID after checking its
profile, and its private browser session was closed.

## Tests

- `test/pi-questions.test.js`: selection, exact owner/signal, native text, No,
  skip/cancellation, typed alternative, malformed answers, missing providers and
  editor original-text retention.
- `test/pi.test.js`: no automatic answer, existing RPC replies, duplicate
  rejection, native typed alternatives, expiry, exit, disposal, Stop and
  unavailable-answerer failure. These tests exercise the same runtime entry
  point as real Pi dialog events.
- `test/agent.test.js`: native question service gets the exact registered owner.
- Full installed-SDK plus ordinary preview browser run: **196 passed, 0 failed,
  1 skipped**, out of 197. The one skip is the isolated question fixture below.
- Separate `test/pi-question-browser.test.js` run against the isolated real-Pi
  fixture: **1 passed, 0 failed, 0 skipped**, covering the six interactions above.
  It is opt-in via `PSHERMES_PI_QUESTION_VIEW` plus the normal browser entry and
  session environment variables. All 197 distinct tests therefore passed across
  the two environments; no claim of a single zero-skip suite is made.
- The first combined run exposed a pre-existing browser-fixture budget of 16s
  for Pi cold startup. The child subsequently became ready; the fixture now
  allows the same 90s startup budget as the existing RPC transport. No production
  startup timeout was relaxed.
- Syntax/diff checks are separate from LSP coverage. Active LSP probes were
  inconclusive; auxiliary style findings are not a clean language-server result.

## Limits

- Pi's RPC questionnaire walker remains sequential. It still turns multi-select
  into a text/numbers prompt; this change does not reconstruct tabbed question
  batches or add native checkbox semantics.
- Standard dsh questions expose no editor default-value API. Pi editor prefill
  remains visible as supporting detail, not prefilled or automatically submitted.
- The live fixture invokes the real installed tool without a model. A new
  model-produced question turn was not needed or run for this presentation change.
- Pending dialogs are ephemeral, not replayed after a Host crash. Existing
  unknown-outcome protection remains authoritative; no answer or approval is
  invented during recovery.
- The isolated Pi child produced no on-disk session JSONL for its command-only
  session, so durable native evidence here is the tool result rendered in the UI
  plus the unchanged `pending: false` index row; no transcript file is claimed.
