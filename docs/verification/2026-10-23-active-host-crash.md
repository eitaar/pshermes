# Active Host crash — failure and cached-output fix (2026-10-23)

**Original result at `d2af544`: FAIL. The follow-up below fixes the lost visible
Hermes text with a non-authoritative checkpoint. Unknown outcomes still block
native continuation; this is not automatic canonical-history reconciliation.**

## Controlled run

Tested unchanged commit `d2af544` (implementation `54aabb3`) through the existing
`pshermes-poc` overlay and authenticated real WebUI. The first, highest-risk
case used a **new model-routed Hermes view**, solar/nous. Native dsh fault
injection was not reached because this case failed the acceptance check.

- Display ID: `session-pshermes-model-cf2d9adc-aaa8-433c-99b3-30116e3eebda`.
- Native stored ID: `20261023_162853_29bc24`.
- One short first turn completed and was flushed before the fault. The model
  omitted a requested hyphen (`CRASH-BASEF42087BA`); the driver initially timed
  out on its stricter expectation. The completed stored reply was inspected
  and adopted as the baseline. **That prompt was not resent.**
- One second prompt requested long numbered output. The real UI showed the
  assistant prefix **`CRASHACTIVEF42087BA\n1`**, with Stop generating still
  present. The durable index already had `pending: true`.
- The exact owned Host PID/command line was checked against the profile and
  overlay, then PID **30688** was force-stopped while that output was active.
  Only that Host was targeted, not the shared external Hermes process.
- The same overlay/storage was restarted and authenticated at a new local
  origin. The exact display ID was reopened, with no prompt replay or native
  resume action used to repair it.

There were exactly **two intentional inference submissions**, not a retry loop.
Both prompts requested no tools, but native Hermes nevertheless invoked
`execute_code` once to generate/print the numbered lines. The recorded code
only built a list and printed it. Prompt wording is not a tool-policy boundary;
this run makes no approval-enforcement claim.

## Observed after restart

| Check | Result |
| --- | --- |
| Same display ID | Pass |
| Same stored native ID | Pass |
| Previously completed reply still visible | Pass |
| Visible in-flight assistant prefix restored | **FAIL — missing** |
| Pending outcome retained | Pass — `pending: true` |
| Owner settings endpoint | `503 {"status":"unavailable"}` |
| Additional persisted native user message | None; read-only SQLite query counted two |
| Global Hermes configuration | Unchanged hash |
| Native dsh default | Unchanged provider `river` / DeepSeek-V4.1-Flash-1017, no explicit effort |

Decoding all concatenated zstd frames showed two `turn/start` events but only
the first `turn/end`. Completed earlier work and a settled tool step remained;
there was **no durable assistant text containing the observed live prefix**.
The native dsh V4 validator accepted the artifact, but accepting an open turn
is not proof that the missing live text is recoverable.

A read-only query of Hermes's `state.db` found two user messages, two assistant
messages and one tool result at inspection time. The earlier completed reply
was present, but the observed in-flight prefix was not in the stored assistant
content there either. No replacement native session was created to reconcile
this gap. The existing pending marker was not cleared or fabricated as success.

As a bounded cleanup check, a session-specific interrupt was attempted using
the original live gateway ID. Hermes returned **`session not found`**. No resume,
recreation, retry, global backend stop or manual index edit followed. That old
live handle cannot be assumed reattachable; the stored ID is still retained.

## Why this is a blocker

`src/projection.js` accumulates streaming chunks/blocks in memory and emits
transient `agent/assistant-stream` frames. Its durable `assistant/message` is
appended only when the step settles. Killing the Host bypasses that settlement,
so live text is not part of the cached durable view.

`src/runtime.js` correctly writes `pending: true` before native dispatch and
refuses prepare/resume for that unresolved outcome. This prevents unsafe
continuation, but it does **not** restore the previously observed prefix or
provide explicit reconciliation. The existing unknown-outcome regression still
passes; that guard must not be weakened to make the view look recovered.

A candidate follow-up is a bounded **non-authoritative cached-view checkpoint**
for active output, restored as **outcome unknown**, plus explicit recovery.
This must preserve the distinction from canonical Hermes history, maintain
writer/flush ordering and avoid duplicate messages/tool effects. It must never
solve the gap by resubmitting the prompt, creating another native session,
inventing a completed turn or merely clearing `pending`. No such recovery
change was implemented in this verification-only run.

## Regression status and handoff

The post-crash combined SDK/browser suite ran **117 tests: 116 passed, 1 failed,
zero skips**. The failure was the existing read-only settings browser fixture
at `test/client-browser.test.js:120`, waiting for an expanded workspace containing
both a manual Hermes row and an ordinary native row. It failed during fixture
row discovery, before settings assertions; it does not prove a new settings
implementation regression. It is nevertheless **not a green full-suite run**.
No product code or fixture was changed to conceal either failure.

Temporary driver/results and the regression log are under
`%TEMP%/pshermes-active-crash-*`. Authentication URLs/tokens, database bodies
and global configuration contents are excluded from this note. The previous
117/117 idle-restart result remains historical evidence for that narrower path.

The original run stopped here without a push. The owner then authorized the
checkpoint fix and the focused repeat below.

## Follow-up implementation

`projection.js` exposes only the active step's text and turn as a display
snapshot. `runtime.js` serializes native events, persists that snapshot **before
publishing its live frames**, and flushes a settled cached assistant message
before dropping its snapshot. Normal completion/Stop still commits once and
clears the snapshot. Write failure closes as an error and retains the uncertain
outcome rather than claiming delivery success.

The optional `{turn, text}` checkpoint lives in the existing v1 session mapping.
Its text is capped at **1,000,000 JavaScript string characters**. The pinned
storage-domain SDK validates records on reopen, not write; `openMappings.put`
therefore validates before writing too, so an oversized value cannot poison
future startup. There is one active-step snapshot per view, not an unbounded
stream log or a copy of tool arguments/provider reasoning. Unresolved snapshots
are retained rather than silently evicted; general projection retention/quotas
remain outside this narrowly scoped operational checkpoint.

On a restored pending view, the settings GET returns HTTP 200 with
`status: unavailable`, `recoveryRequired: true`, and its saved checkpoint if one
exists. This reads the local cache without native session resume. The UI shows
**結果未確定 — 自動再送しません** and escaped, scrollable cached text near the
composer. It does not splice it into canonical history, manufacture a completed
turn, clear `pending`, or claim permission/model settings are ready. Views that
crashed before the fix can show the warning but cannot recover text never saved.

Regression tests exercise a copied durable state taken **before graceful
teardown**, delayed writes before visible deltas, serialized settlement without
duplicate replies, write failure with pending retained, pre-write size checking,
and escaped/session-scoped UI recovery text. The browser fixture now reveals
successive recent-session pages until both required rows exist; one Show more
click does not reveal every historical session.

## Repeat of the original fault after the fix

A **fresh** dedicated Hermes view was used; the old uncertain prompt was not
repeated or moved into another session.

| Check | Follow-up result |
| --- | --- |
| Display ID | `session-pshermes-model-816b1032-7035-4aec-a100-1ae38a140bdf` |
| Native stored ID | `20261023_170434_4790cf`, unchanged after replacement |
| First completed reply | `CHECKPOINTBASEE3408101`, retained |
| In-flight visible prefix | `CHECKPOINTLIVEE3408101` |
| Checkpoint before fault | Present on disk before Host kill |
| Reopened text | Contains the captured checkpoint prefix; explicit outcome-unknown warning |
| Submitted/pending outcome | `pending: true`; no invented completion or native resume |
| Native persisted user messages | Exactly two, no extra persisted submission |
| Native tool results | Zero in this repeat |
| Settings GET | HTTP 200; unavailable + recoveryRequired + checkpoint |
| Durable view validation | Native V4 validator accepted; original second turn intentionally remains unclosed |
| Global Hermes config/native dsh default | Unchanged |

Only the owned Host was force-stopped, after visible text and a persisted
checkpoint were verified. Two actual inference prompts were used: the short
baseline and a long story stopped by Host loss. No tool loop, retry, manual
rebind, global Hermes stop or index edit was used. The snapshot was restored
read-only instead of forcing the unknown native outcome to look successful.

The combined installed-SDK and authenticated real-browser suite passed
**121/121, zero skips**, including the repaired fixture. Active LSP probes of
four changed source files reported zero diagnostics but all four timed out;
this is **not confirmed LSP clean**. The temporary follow-up driver/results are
`%TEMP%/pshermes-checkpoint-crash-*`; screenshot:
`%TEMP%/pshermes-checkpoint-recovered.png`.

### Remaining limits

This fixes preservation/display of the observed **Hermes text prefix**, not
resumption of uncertain work. New input remains blocked until explicit native
identity/history/outcome reconciliation is implemented. Snapshot persistence
adds local writes; this is not a latency optimization or a power-loss/fsync
guarantee. Native dsh active-crash, mid-tool/provider-reasoning snapshots,
repeated outages and plugin HMR remain unverified. Delegation and further
latency work stay deferred.
