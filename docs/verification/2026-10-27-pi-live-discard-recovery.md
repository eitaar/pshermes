# Focused Pi discard recovery in the installed preview

## Scope

The owner reported a stuck `Pi · 結果未確定` panel and
`No unknown-outcome pi turn was discarded`, then explicitly authorized
**applying the recovery repair and discarding that uncertain turn without resend**.

The original target was the `こんにちは！` conversation in the `tes` workspace:

- Display ID: `session-pshermes-pi-38181bd0-e74a-4675-b0b6-67393494e71d`
- Native Pi ID: `3bab1cf4-33dc-4384-8abe-fbd029109624`

CUA screenshots and accessibility inspection of the real Helium window confirmed
the original panel and refusal. During the later recovery Helium was displaying a
**different** LP conversation, so no discard button on that other conversation
was clicked. The authorized original target was discarded by its exact ID through
the authenticated owner API, once.

## Diagnosis and isolated verification

The installed runtime retained a 600,000 ms total turn deadline and reused a
cached startup promise after its RPC child had closed. Private-copy testing of
the old runtime reproduced all six selected deadline/reconnection regressions.
The existing worktree repair passed all six.

Reading every concatenated frame of the original display log established that
turn 3 was already closed as `aborted / abandoned` at
`2026-10-27T17:58:07.735Z`, but its mapping still had `pending: true` and no
abandonment record. A failed discard can therefore leave local closure persisted
without committing the final abandonment. The later `go` visible in the reported
UI was absent from both canonical native input and durable display user events.
It was not replayed.

## Focused deployment

A private copy of the **installed** adapter was tested after only these changes
to `src/pi-runtime.js`:

1. Explicit discard waits for startup to settle, closes the prior client, clears
   the cached client/startup promise and reconnects in recovery mode to the same
   native identity before local closure.
2. Remove the total-turn timer; elapsed time alone no longer terminates a healthy
   task or a human question wait. Existing question expiry and RPC control
   deadlines were not changed.

All **9 targeted recovery/deadline/safety tests passed**, including checkpoint
retention, mismatched-model refusal and advertised-only tool refusal with the
installed dsh SDK. Syntax checking passed.

Only this patched runtime file was applied. The repository runtime already had
other uncommitted changes, so it was **not** copied wholesale. No RPC record cap,
prompt-acknowledgement policy, projection, change observer or command-output
handling was deployed by this recovery. Runtime and native/display/index backups
are private under `%TEMP%/pshermes-pi-recovery-cy4kGe`.

The previous recorded Host was no longer running. Port 50808 was checked free
before starting one replacement Host with the same profile and existing temporary
model overlay. Activation completed without failed entries. A fresh authenticated
settings read still reported recovery-required before the discard.

## Verified live result

`POST /api/pshermes/pi/discard` for the exact original display ID returned
HTTP **200** and `{ "discarded": true }`. Subsequent independent checks confirmed:

- `pending: false`, with `abandoned.reason: 'abandoned by user'`.
- Settings report `status: 'ready'`, without `recoveryRequired: true`.
- Native stored ID is unchanged.
- All native message records are byte-equivalent after JSON decoding; the native
  user-message count remains **3**.
- Existing display messages and lifecycle events are unchanged; turn 3 has only
  one closing event. No new user turn or assistant answer was fabricated.
- Other Pi mappings and all view records are unchanged.

The different LP conversation shown later in Helium was not discarded or resumed.

## Remaining boundaries

No follow-up inference was sent, and no completed new response is claimed. The
original conversation's post-discard banner was not visually verified in Helium;
that browser had switched to another conversation and unrelated tabs. Recovery
is proven by the exact authenticated API and durable-state checks above, not by
claiming that every visible recovery panel disappeared.

A broader run of the current worktree's Pi/client/conversation suites reported
**85 passed / 1 failed**: the separate command-output truncation test lacks its
expected `Command output truncated` notice. This is not a clean whole-worktree
release. That unrelated worktree failure and the aggregate-RPC issue were not
included in this focused installed-preview repair.
