# Pi question waits and discard reconnection (2026-10-27)

## Scope and cause

`src/pi-runtime.js` used one 600,000 ms wall-clock deadline for an entire
turn, including native questions awaiting a human response. It also retained
`opening` after the child closed or startup rejected. Explicit discard then
reused that promise instead of establishing a usable recovery connection.
The HTTP owner route returned its generic discard refusal for the underlying
closed-RPC error.

## Changes

- The ten-minute turn deadline is removed, not paused during questions. Long
  tools, silent turns and human question waits have no adapter turn deadline.
  Native per-question expiry and bounded RPC control requests remain effective;
  prompt acknowledgement has no timeout because an extension command may not
  acknowledge until its handler finishes.
- Explicit discard waits for any startup attempt to settle, closes its old
  connection, clears the cached connection/startup promise and starts recovery
  against the existing native session ID. Existing identity, model and idle
  checks run before local lifecycle closure. Failed recovery remains pending;
  it does not submit a prompt, create a replacement conversation or replay work.
- Local aborted closure is still flushed before abandonment is committed.
  Checkpoints remain separate from retained abandoned text.
- The Pi test double now rejects requests after closure, as `connectPi` does;
  previously it concealed the failed-discard path.
- Stop cannot rely on native `abort` to cancel an extension command's awaited
  handler. If Stop is acknowledged while prompt acknowledgement is still
  outstanding, the adapter rejects that wait as outcome unknown and closes the
  child connection. Pending remains set, late replies cannot clear it, and
  explicit discard is required before another input; nothing is replayed.

## Verification

The investigation reproduced discard after live child loss rejecting with
`Pi RPC is closed` and a question wait exhausting the old turn deadline.
Current runtime coverage verifies rejected-startup recovery, rejection of a
reconnected model mismatch without changing saved state or local events,
checkpoint/native-identity retention, no replay, multiple questions, invalid
answers, question expiry, delayed answers and long/silent turns without a
turn deadline. Stop coverage includes an extension handler that never resolves,
late replies after cancellation and explicit discard without replay. The real
Pi case uses an isolated offline child and the production RPC transport.

The counts below are historical investigation results, not a current-tree
verification result. Commands from `packages/pshermes-hermes-adapter`:

- `node --test test/pi.test.js`: **41 passed, 0 failed, 1 skipped**.
- `npm test`: **190 passed, 0 failed, 39 skipped, 1 existing TODO**.
- `PSHERMES_DSH_ENTRY='C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js' npm test`:
  **212 passed, 0 failed, 17 skipped, 1 existing TODO**. This includes installed
  SDK persistence/crash cases and the Pi advertised-only tool refusal.
- `git diff --check`: passes, apart from Git's LF/CRLF conversion warnings.
- Active LSP probes for both changed JavaScript files reported no diagnostics
  but were **inconclusive**, not confirmed clean.

## Stop regression verification (2026-10-29)

The new runtime regression first failed because Stop did not end the command
wait when native abort emitted no settlement.
After the fix, `test/pi-command-stop.test.js` also passes against real Pi 1.4.0:
a native extension handler waits indefinitely, native `get_state` is idle,
and Stop ends the adapter wait without an `agent_settled` event. Pending and
native identity remain intact, recovery is required, and another command is
refused rather than replayed. The unit case additionally checks a late reply
and explicit discard without a second prompt.

Full adapter/session/deletion-plugin suite with installed dsh and Pi opt-ins:
**298 tests, 289 passed, 0 failed, 9 browser skips, 0 TODO**. Long/silent turns,
question expiry, ordinary Stop, command completion and recovery remain covered.
`git diff --check` and all four changed JavaScript syntax checks pass. Active
LSP checks confirm three files clean; one is inconclusive, not confirmed clean.

## Boundaries

No deployment, live Host restart, live discard, inference or resend was
performed. The screenshot's existing session and pending marker were not
modified. Its recovery still requires deploying the fix and an explicit owner
discard; a new prompt must not be treated as safe to replay automatically.
No new authenticated-browser or real-Pi end-to-end recovery is claimed.
There is no active-time budget for question or non-question work. Native
per-question expiry remains effective. The new offline Pi Stop regression is
not a live WebUI or owner-profile check; skipped browser cases are not resolved
by it. The old aggregate-RPC blocker is superseded by PR #12's transport and
full-history evidence-budget changes, not by discard reconnection.
