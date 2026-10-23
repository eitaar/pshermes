# Discarding an unknown-outcome Hermes turn (2026-10-23)

Owner-approved scope for #8 is discard-only: no continue, no resend, no rebind.
The cached prefix and the `pending` gate stay exactly as they were; one explicit
action records the uncertain turn as abandoned and lets the same conversation
accept new input.

## What was added

- `POST /api/pshermes/hermes/discard` with exactly `{ sessionId }`; anything else
  is a `400`, an unowned/native id is a `404`, and a view that is not
  recovery-required is a `409`. The route refuses non-JSON bodies and sets
  `cache-control: no-store`.
- `runtime.discard()` refuses while the adapter is busy or while an owned view has
  no unknown outcome. Otherwise it resumes the stored native session, requires the
  same `storedId` and an idle session (no running turn, streaming inflight,
  auto-continue or queue), closes the still-open durable turn as **aborted**
  (`step/end` then `turn/end`, reason `{ kind: 'aborted', reason: { kind: 'abandoned' } }`),
  then writes `pending: false` plus `abandoned: { at, reason: 'abandoned by user' }`.
- The stored fingerprint is re-baselined to the native history observed at discard
  time so this conversation can continue. The write is a single `put` after the
  session flush, so a Host crash during discard leaves the turn pending.
- `readSettings` now reports `discarded` (with the retained `checkpoint`) for an
  abandoned view, and the client renders it as **破棄済み — 未確認のターンです。
  自動再送はしていません** with the same escaped, scrolled prefix.
- A settled turn no longer deletes the checkpoint when the view was abandoned: an
  abandoned turn has no durable message, so that text is the only record left.

This never writes a completed or failed turn for the abandoned turn, never sends
a prompt, and never creates a replacement conversation. `abandoned by user` is a
user declaration, not native proof of non-delivery (ADR-0130).

## Real verification

Overlay/Host procedure as in `docs/verification/2026-10-23-active-host-crash.md`.
Tokens and native transcript text are not copied here.

| Check | Result |
| --- | --- |
| Recovery panel on a crashed view | **結果未確定** warning, 6,894-character escaped prefix, one discard button |
| Discard through the button | Banner switches to **破棄済み**, no alert, no new prompt submitted |
| Durable turn closed honestly | `turn/end` appended as `aborted` for the crashed turn; no assistant message fabricated |
| Valid session artifact | Installed `restoreReleasedV4Artifact` passes; endings `completed / aborted / completed` |
| Same native conversation | `storedId 20261023_225503_e75f0d` unchanged; exactly 3 native user submissions and 2 replies |
| Works again afterwards | Follow-up prompt completed with a new 15,970-character assistant message |
| Survives reload | The 破棄済み label is still shown after a full page reload |
| Already-settled turn | A view whose turn had settled as `error` but stayed pending discarded cleanly with no duplicate `turn/end` |
| Refusals | Malformed body, native/unowned id, active turn, and unknown-outcome-free view change nothing (unit-covered) |
| Combined suite | 140/140 pass with installed dsh SDK and authenticated browser, zero skips |

Local artefacts: `%TEMP%/pshermes-discard-verify2.mjs`,
`pshermes-discard-inspect.mjs`, `pshermes-discard-tests.log`.

## Defect found and fixed during this slice

The first discard implementation cleared `pending` but left the crashed turn open
in the durable log. The next prompt then opened a new turn while the previous one
was still open, which dsh rejects (`turn/start does not open the expected turn`);
on the following Host start the whole adapter refused to activate with
`SessionPersistenceCorruptionError` for that view. Discard now closes the open turn
(aborted) before recording abandonment, and the ordering is covered by a unit test.

The one corrupted verification log produced before the fix was moved to
`%TEMP%/pshermes-corrupt-log-backup` and removed from `~/.dsh/sessions` because dsh
refuses to load it; the session had no durable assistant message and its evidence
is recorded above.

## Remaining limits

- The recorded reason is the fixed string `abandoned by user`; there is no field
  for a user-supplied explanation, and no list of past abandoned turns.
- Re-baselining adopts the native history as it exists at discard time. If the
  provider did answer while the Host was down, that reply is never displayed in
  this view; the abandonment record does not claim it was undelivered.
- Checkpoint retention past a later settlement is unit-covered only; the real
  browser run that kept a prefix predates that change.
- Pi has the same unknown-outcome gate but no discard action yet; the button is
  rendered for Hermes views only.
- No automatic recovery, no transcript replay, and no central approval change.
