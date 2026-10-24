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
  then writes `pending: false` plus
  `abandoned: { at, reason: 'abandoned by user', checkpoint? }`.
- The stored fingerprint is re-baselined to the native history observed at discard
  time so this conversation can continue. The write is a single atomic `put`
  after the session flush. A crash before the index commit keeps the turn pending;
  after commit the discard is effective even if its HTTP response was lost.
- `readSettings` now reports `discarded` (with its own retained `checkpoint`) for an
  abandoned view, and the client renders it as **破棄済み — 未確認のターンです。
  自動再送はしていません** with the same escaped, scrolled prefix.
- Abandoned text lives inside `abandoned.checkpoint`, separate from the current
  turn's `checkpoint`. Later streamed output and settlement cannot overwrite it.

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
- The original checkpoint-retention claim was incomplete: a streamed follow-up
  overwrote the shared checkpoint slot. The safety follow-up below fixes it.
- Pi discard exists too (see the Pi section below); it shares the same closure and
  refusal rules.
- No automatic recovery, no transcript replay, and no central approval change.

## Pi discard (2026-10-24)

The same owner action now exists for Pi-owned views. `POST /api/pshermes/pi/discard`
is registered by the shared conversation installer, the runtime exposes `discard`,
and the client renders the button for both owned runtimes. The local closure moved
into `src/session-close.js` so Hermes and Pi use one implementation.

Pi specifics:

- Start-up normally refuses a pending view before opening the child. Discard passes
  a recovery flag so the child reopens, verifies the same native session id, idle
  state, model and thinking level, and only then proceeds. The fingerprint check is
  skipped deliberately, because discard re-baselines it afterwards.
- Settlement used to write `{ storedId, fingerprint, pending }` and thereby drop the
  abandoned record on the next completed turn. It now preserves it, retiring only
  the active checkpoint.
- Pi records `tool/call` and `tool/result` together at settlement, so a crash during
  a running tool leaves no local tool evidence; discard then closes an ordinary
  text turn and invents no tool row. An assistant message that advertises a tool
  call with no local start is still refused, as for Hermes.

Verification:

- Unit regressions: prefix retention through a streamed follow-up and a second
  runtime instance; refusal without an unknown outcome and while a turn runs; no
  fabricated tool result after a mid-tool crash; advertised-only refusal.
- Client regression: the Pi recovery panel offers the button and posts to
  `/api/pshermes/pi/discard`.
- Live, isolated profile (own `DSH_HOME`, real Pi 1.4.0 child over RPC): display
  `session-pshermes-pi-2dbb2408-84bb-4e8e-9677-da4be735cafd`, native
  `6e4d1faa-11d2-4fd5-ab62-3430390ddcab`. The Host was killed mid-reply with a
  445-character checkpoint; after restart the view showed **結果未確定** with the
  button, discard closed the turn as `aborted`, the 445-character prefix stayed
  visible and byte-identical through a streamed follow-up and completion, and the
  follow-up reused the same native session id. Earlier settled steps of that same
  turn (a tool call and two assistant messages) were preserved unchanged.
- Combined installed-SDK / authenticated-browser suite: **159/159**, zero skips.

Limits: the recorded reason is still the fixed string, only the latest abandonment
is kept, and a Pi discard still requires the orphaned native turn to be idle
before it succeeds (retrying after the child settles is expected).

## Safety follow-up (2026-10-24)

The previous #8 status comment overstated the evidence: no crash-during-discard
regression existed, and the retention test completed the follow-up without any
streamed delta. Adding one delta reproduced loss of the original prefix.
The follow-up separates archived text from the active checkpoint and adds real
process-kill regressions against the pinned Host storage implementations.

### Repairs and compatibility

- `abandoned.checkpoint` is bounded and schema-validated just like active text.
  Settings and the UI show the archived prefix even when a later turn is pending.
  Older idle records with an abandonment and top-level checkpoint are normalized
  on read and persisted in the new shape on their next write. Text already lost
  or overwritten by the old implementation cannot be reconstructed.
- Discard always flushes before clearing pending, including a retry whose closure
  is already in memory after a failed flush. The old conditional flush incorrectly
  treated in-memory `turn/end` as proof of persistence.
- A partial log with an unresolved `tool/call` is refused **before any append**.
  Closing its step would violate the SDK's lifecycle relationships. No synthetic
  tool result is invented. This text-focused discard slice therefore does not
  recover every possible mid-tool crash; #8 stays open for that case.

## Tool-call recovery (2026-10-24)

The pinned SDK exposes `ToolCallRecovery` and `interruptedTurnClosers` from
`@deepseek-ai/dsh-session`, which is how its own agent loop and cold reads close a
crash tail. Discard now uses that published seam instead of refusing every tool
prefix:

- Started calls (a recorded `tool/call` with no `tool/result`) receive the SDK's
  exact `TOOL_OUTCOME_UNKNOWN` repair: an error result, the model-visible text
  *"Its outcome is unknown … Do not retry blindly"*, and `sourceEventSeqs` citing
  the original call. Nothing claims the call failed or was never executed.
- A call that was only **advertised** by an assistant message (no local
  `tool/call`) is still refused. The SDK's `TOOL_NOT_STARTED` repair asserts the
  call never started; for a remote runtime pshermes cannot prove that, and using
  its text would invite a blind retry of a possibly executed action.
- Earlier `tool/result` rows are preserved byte-for-byte; only the missing tail is
  appended. The pinned V4 validator accepts the result.

Verified with real SDK storage: started-call prefixes (alone and after an earlier
result), the advertised refusal (alone and mixed with a completed call), and
process kills during a tool-prefix discard at before-flush, after the appended
tool result, after flush, before the index commit, and after it. dsh's own UI
renders the recovered row as `Read` with the unknown-outcome sentence.

A live Hermes mid-tool kill revealed the practical shape of this case: Hermes
executes tools natively, and the adapter records `tool/call`/`tool/result` only at
settlement, so a crash during a running tool leaves **no local tool evidence at
all**. Discard then succeeds as a normal text case, and the tool card never
appears. The started-call repair covers the narrow window between the settled
assistant message and its tool records.

Live evidence on the isolated profile: display
`session-pshermes-hermes-3e5d7877-b44d-4cc1-ad9f-fe203c208f33`, native
`20261024_105539_62351e`; the Host was killed 15 s into a 45 s tool. The first
discard correctly refused while Hermes was still running, and the same click
succeeded after the tool finished. Follow-up completed, endings are
`aborted / completed`, and no tool row was fabricated (`localTools: 0`).

Combined suite after this change: **155/155**, zero skips.

### Automated crash verification

`test/discard-persistence.test.js` runs the production runtime and mapping module
in children with real installed `Session`, JSONL/zstd persistence, DomainFacility
and atomic JSON storage, all under new temporary roots. Only the native gateway
is a deterministic test double; these are not native-inference crash tests.
The parent waits for an IPC barrier and kills the child without cleanup:

| Kill point | State on disk | Retry / follow-up |
| --- | --- | --- |
| Before session flush | Pending; original open turn and prefix | Explicit discard works; no replay |
| After session flush | Pending; aborted turn already persisted | No duplicate closure; explicit discard works |
| Before index commit | Pending; valid aborted turn | Explicit discard works |
| After index commit / before response | Not pending; prefix archived | No second discard needed; next prompt works |
| Persisted `step/end` prefix | Pending; step closed, turn open | Exactly one `turn/end`, then new input |
| Persisted unresolved tool call | Pending; valid open tool lifecycle | Closed with the SDK `TOOL_OUTCOME_UNKNOWN` result |
| Persisted advertised-only tool call | Pending; no local call start | Refused; log and mapping unchanged |

Each successful case reopens from disk and passes the installed
`restoreReleasedV4Artifact` validator, with `aborted / completed` endings,
unchanged native identity, one intentional new submission and no replay/create/
interrupt. A separate regression fails the first flush and retries in the same
Host, requiring a second flush before unblocking.

### Real browser and native inference

A dedicated `DSH_HOME` at `%TEMP%/pshermes-discard-ui-sShWHz/home` isolates all
view logs and indexes from the user's existing profile. Hermes is attached through
its normal native gateway; only this dedicated Host was killed, not Hermes.
No user session log was moved, deleted or rewritten during this follow-up.

- Display identity: `session-pshermes-hermes-fd97b694-d91f-47c2-b8ec-f7ddb08f1382`.
- Native identity: `20261024_093701_764dc1` (unchanged).
- Killed the dedicated Host during a real reply with 585 characters checkpointed.
- Reopened, clicked the real discard button and submitted exactly one follow-up.
- Follow-up produced `DISCARD-FRESH-CA71`; the original 585-character prefix
  remained byte-for-byte equal after streamed output, settlement and another Host
  restart. The retained banner and prefix were checked through the rendered DOM.
- Native SQLite read-only counts: two user messages and two assistant messages;
  display: two user messages, one assistant message. The native reply completed
  while disconnected but is not falsely imported or described as undelivered.
- Decoded all zstd frames; the installed V4 validator accepts the artifact and
  endings are `aborted / completed`, with pending false and no active checkpoint.

Final combined installed-SDK / authenticated-browser suite: **147/147**, zero
skips. Source and new fixture/test syntax checks and `git diff --check` pass
(apart from Git's LF/CRLF conversion warnings). All eight changed-JavaScript LSP
probes timed out; this is not evidence of clean LSP diagnostics.

Local evidence: `%TEMP%/pshermes-discard-live-safety.mjs`,
`pshermes-discard-ui-launch.mjs`, `pshermes-discard-ui-sShWHz/verification.json`,
`pshermes-discard-safety-after-restart.png`, and
`pshermes-discard-safety-tests.log`. The scratch verification JSON contains the
prefix and stays local. LSP probes are inconclusive when they time out; no clean
LSP claim is made. Power-loss durability and arbitrary byte-level disk corruption
are not established by process termination at awaited barriers.
