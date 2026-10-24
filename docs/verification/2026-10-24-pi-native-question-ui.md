# Pi dialogs use dsh's standard question composer

Date: 2026-10-24
Scope: replace the adapter's custom Pi question form, reusing the existing Pi RPC question/answer path.

## Change

- `src/client.js`: removes `PiDialog` and its settings-panel form. The stock
  `@deepseek-ai/dsh-client-ui-user-questions` composer owns the questions instead.
- `src/agent.js`: a Pi-only scoped plugin declares `inject: ['userQuestions']`
  and calls `ctx.userQuestions.ask` with the exact registered live Agent.
  No global question listener or native dsh factory replacement is installed.
- `src/pi-questions.js`: recognises the walker's flattened dialog shape. A
  numbered `select` shows clean labels (its bare free-text row is dropped, since
  dsh offers one) and answers with the exact offered line. Pi's leading
  bracketed header becomes dsh's own question header instead of staying inside
  the title, so the card reads `Drink` above `Which drink would you like?`.
  Option previews, which the walker appends to the title as
  `--- N. Label preview ---` blocks, become that option's description so the
  question text stays a question; an unrecognised block stays in the text rather
  than being dropped. A numbered `input`
  with the walker's fixed multi-select placeholder becomes a native
  `multiSelect` question, answered with 1-based option numbers plus an optional
  `; text` suffix. Anything unrecognised stays an ordinary question. Custom text
  is supported; confirmation requires an offered Yes or No, never inferred assent.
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
| Check two boxes of a multi-select, Submit | `kind: multi` with those two labels; encoding is `1,3` |
| Pick an option that carries a preview | Title stays `Pick a preview`; the ASCII preview appears under its option and returns as `selected preview:` |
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

## Model-driven question turn in the ordinary preview

Beyond the fixture, one real Pi model turn on the ordinary preview Host asked two
questions through the installed tool (no verification extension loaded):

- View `session-pshermes-pi-a97a3d3c-58c3-472f-a30d-fbd06ff10dfa`, model
  `zai-org/GLM-5.3-Flash`, thinking level `off`.
- The first question rendered the stock radio card with `Tea` and `Coffee` and no
  duplicate free-text row; the second rendered three real checkbox rows for
  `Milk`, `Sugar`, `Lemon`.
- Answering Coffee, then Milk, made the model continue with the single line
  `Coffee with milk.`, so both answers crossed `extension_ui_response` into the
  model's tool result.
- Verifying that the walker asks one question at a time: the second card appeared
  only after the first settled, and `Next question` stayed disabled.

This used one small paid turn; no other test in this document requires model
inference.

## Tests

- `test/pi-questions.test.js`: selection, exact owner/signal, native text, No,
  skip/cancellation, typed alternative, flattened single-select labels, flattened
  multi-select checkbox encoding, unrecognised shapes, malformed answers, missing
  providers and editor original-text retention.
- `test/pi.test.js`: no automatic answer, existing RPC replies, duplicate
  rejection, native typed alternatives, expiry, exit, disposal, Stop and
  unavailable-answerer failure. These tests exercise the same runtime entry
  point as real Pi dialog events.
- `test/agent.test.js`: native question service gets the exact registered owner.
- Full installed-SDK plus ordinary preview browser run: **201 passed, 0 failed,
  1 skipped**, out of 202. The one skip is the isolated question fixture below.
- Separate `test/pi-question-browser.test.js` run against the isolated real-Pi
  fixture: **1 passed, 0 failed, 0 skipped**, covering the seven interactions
  above including multi-select checkboxes. It is opt-in via
  `PSHERMES_PI_QUESTION_VIEW` plus the normal browser entry and session
  environment variables. All 202 distinct tests therefore passed across the two
  environments; no claim of a single zero-skip suite is made.
- The first combined run exposed a pre-existing browser-fixture budget of 16s
  for Pi cold startup. The child subsequently became ready; the fixture now
  allows the same 90s startup budget as the existing RPC transport. No production
  startup timeout was relaxed.
- Syntax/diff checks are separate from LSP coverage. Active LSP probes were
  inconclusive; auxiliary style findings are not a clean language-server result.

## Limits

- Pi's RPC walker asks batch questions one at a time: a two-question tool call
  shows two successive cards, never one tabbed batch. A multi-select question
  settles only when the owner presses Submit, so checking boxes alone does not
  send an answer.
- Flattened-dialog recognition is pinned to the installed extension's numbered
  text. A wording change upstream degrades to a plain text question rather than
  misreporting an answer.
- dsh's composer has no side-by-side preview pane, so a preview is rendered as
  plain text under its option label instead of a monospace pane. The selection
  still returns Pi's `selected preview:` value unchanged.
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
