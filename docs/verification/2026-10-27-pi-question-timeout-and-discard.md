# Pi question waits and discard reconnection (2026-10-27)

## Scope and cause

`src/pi-runtime.js` used one 600,000 ms wall-clock deadline for an entire
turn, including native questions awaiting a human response. It also retained
`opening` after the child closed or startup rejected. Explicit discard then
reused that promise instead of establishing a usable recovery connection.
The HTTP owner route returned its generic discard refusal for the underlying
closed-RPC error.

## Changes

- The turn retains a ten-minute active budget. Opening a native question pauses
  it; answering, cancelling or expiring the last question resumes the unused
  budget. An invalid answer does not resume it, and overlapping questions keep
  it paused until all are removed. A completed turn retires its timer hook.
- Explicit discard waits for any startup attempt to settle, closes its old
  connection, clears the cached connection/startup promise and starts recovery
  against the existing native session ID. Existing identity, model and idle
  checks run before local lifecycle closure. Failed recovery remains pending;
  it does not submit a prompt, create a replacement conversation or replay work.
- Local aborted closure is still flushed before abandonment is committed.
  Checkpoints remain separate from retained abandoned text.
- The Pi test double now rejects requests after closure, as `connectPi` does;
  previously it concealed the failed-discard path.

## Verification

Both primary regressions were run red before the corresponding production
change: discard after live child loss rejected with `Pi RPC is closed`; a
question wait exhausted the turn deadline. Both pass after the changes.

Additional runtime coverage verifies rejected-startup recovery, rejection of a
reconnected model mismatch without changing saved state or local events,
checkpoint/native-identity retention, no replay, cumulative active-time expiry,
multiple questions, invalid answers, question expiry, delayed native question
answers, successful completion and a fresh budget on the next turn.

Commands from `packages/pshermes-hermes-adapter`:

- `node --test test/pi.test.js`: **41 passed, 0 failed, 1 skipped**.
- `npm test`: **190 passed, 0 failed, 39 skipped, 1 existing TODO**.
- `PSHERMES_DSH_ENTRY='C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js' npm test`:
  **212 passed, 0 failed, 17 skipped, 1 existing TODO**. This includes installed
  SDK persistence/crash cases and the Pi advertised-only tool refusal.
- `git diff --check`: passes, apart from Git's LF/CRLF conversion warnings.
- Active LSP probes for both changed JavaScript files reported no diagnostics
  but were **inconclusive**, not confirmed clean.

## Boundaries

No deployment, live Host restart, live discard, inference or resend was
performed. The screenshot's existing session and pending marker were not
modified. Its recovery still requires deploying the fix and an explicit owner
discard; a new prompt must not be treated as safe to replay automatically.
No new authenticated-browser or real-Pi end-to-end recovery is claimed.
Non-question tools still count toward the active deadline. Native per-question
expiry remains effective. Skipped browser/native-Pi tests and the existing
aggregate-RPC-size TODO are not resolved by this change.
