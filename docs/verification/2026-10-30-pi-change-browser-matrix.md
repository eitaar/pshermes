# Pi change browser matrix and tool-call consistency repair

## Latest local fix and verification

The reproduced argument-consistency defect is **fixed locally, not committed or
installed in the owner profile**. A fresh isolated capture now survives a real
cold Host restart. The original failing logs below remain preserved unchanged;
this does not repair or migrate already-invalid display histories.

`src/projection.js` now aligns each advertised tool-call block and its saved
argument delta with the tool's final arguments immediately before settlement.
Only already-verified rich-card conversions change those arguments; unverified
and no-op calls keep their original shape, and native tool execution, content,
error/partial status, history fingerprint and recovery guards are unchanged.
No SDK validator is relaxed, and no previously saved event is rewritten.

The existing real-Pi pipeline regression now invokes the installed SDK's
`assertReleasedV4Relationships` and checks saved stream arguments against the
settled advertisement, covering create/overwrite/edit/no-op, revert, partial
abort and same-file parallel calls. Before the fix it failed in about one second
with the same `tool/call ... does not match one advertised tool call` error;
afterwards it passes. The focused Pi/Hermes/adapter suite passes **73/73**.

Fresh fixture root: `%TEMP%/pshermes-change-web-S9NbqS`, base `d377960` plus the
local projection fix. Its `source-checkpoint.json` records the source hash.

- Initial six-case browser run, including page reload: **1/1 passed**.
- Stopped initial Host **25564** and launched separate Host **6668**, with a
  fresh private log. Real stored-log restoration and fixture readiness return
  200, with no adapter activation failure.
- Re-authenticated the browser and ran `PSHERMES_CHANGE_REPLAY=1`: **1/1 passed**,
  covering all six views plus another reload, without prompt/command submission.
  Native/view identities, visible stock cards/counts/reasons, retained Review
  hunks and independent current-file previews remain correct.
- `matrix-result.json` is `verified-restart`; screenshots include the initial
  and restart variants. Selection now waits for workspace/session rows and
  scrolls the overflow row before clicking, avoiding the sticky account menu.
- All **six new native transcripts** are byte-identical across cold replay;
  all **six original native transcripts** in the failing root are still
  byte-identical too. Hash results are in `verified-native-hashes.json`.
- Fresh default suite: **302 total, 291 passed, 0 failed, 11 opt-in browser
  skips, 0 TODO**. The browser passes above are separate opt-ins, not those skips.
  Log: `%TEMP%/pshermes-pi-call-consistency-all.log`.
- Four changed/new JavaScript files pass `node --check`; `git diff --check`
  passes. Active LSP probes on all four are inconclusive, not confirmed clean.

The fresh fixture Host and automation browser were stopped after verification;
its logs/screenshots/stores remain. The live owner profile, Host, package pointers
and all preexisting histories were not changed. This repair is not a claim that
all Issue #9 acceptance gates pass: fresh native aggregate recording, hostile
races/custom tools/permission composition, crash-safe publication and independent
review remain. Existing invalid-log recovery needs a separate safety decision.

## Historical result and boundary before the fix

**Partial verification, not acceptance.** Six offline cases pass through the real
browser, including a page reload. A separate Host restart reproducibly rejects
the saved display history with `SessionPersistenceCorruptionError` /
`SessionFormatError`. The opt-in restart regression is **red (0/1)**. No
production runtime change, live-profile restart or owner-conversation operation
was performed to hide or fix the failure.

The verified source checkpoint is merged `main` at `d377960`. New local files:
`fixtures/pi-change-web.mjs` and `test/pi-change-matrix-browser.test.js` under
`packages/pshermes-hermes-adapter/`. They are verification-only and uncommitted.

## Composition and isolation

- Pinned installed dsh `0.2.1-rc.3`, Pi `1.4.0`, real browser, session storage,
  schema validation, retained change storage/provider, isolated native changes
  bridge and unmodified stock summary/diff/file-viewer routes/client.
- A copied scratch adapter keeps its real client and bridge; only its Host entry
  composes the real Pi path without a Hermes backend. This is not full Hermes
  or production-extension-stack acceptance.
- The existing `pi-change-fixture.js` supplies deterministic model-issued native
  write/edit calls, policy denial and filesystem faults. Each native child
  reports `networkRequests:0` through the actual command composer.
- Separate `DSH_HOME`, workspace, Pi agent/config and native-session directory
  under `%TEMP%/pshermes-change-web-XbEZdH`. Outside-workspace and junction
  operations still point inside this explicitly owned scratch root.
- Fixture-only `set_auto_compaction {enabled:false}` prevents the large-input
  case from consuming the scripted provider during compaction. An earlier
  attempt (`pshermes-change-web-w4ElRI`) exposed that setup error and is retained,
  not counted as passing evidence. Its Host was stopped.
- Disabling the Host entry in the first setup also disabled client activation;
  the corrected setup uses a copied package entry, not a production patch. That
  unused scratch Host was stopped without submitting a turn.

## Six cases and actual UI assertions

| Case | Verified before restart and after page reload |
| --- | --- |
| `basic` | Create +3/-0, overwrite +1/-1 and disjoint edit +2/-2 stock inline diffs; fourth no-op has no diff or guessed additions, with the no-change notice; net turn is one file +3/-0 |
| `revert` | Both edits have +1/-1 inline diffs, but no net-change announcement or false turn-tail entry |
| `failed` | Exact-text failure remains a failed tool card, with no diff, guessed counts or change announcement |
| `denied` | Fixture policy denial stays failed, with no applied-diff card or change announcement |
| `limits` | Eight real calls cover binary, oversized-before/after, outside/junction, invalid UTF-8, directory error and capture-read fault; outcomes and exclusion reasons remain, without guessed counts or summary |
| `abort` | Applied write remains failed/partial, not successful; stock error card shows `Partial file change`; retained +1/-0 and real applied hunk open in standard Review |

The stock failed-call component shows error text rather than an inline hunk;
partial evidence remains in tool metadata and the turn-tail Review. No custom
viewer or false-success conversion was introduced to change that behavior.

After all writes, the test explicitly changes only today's `sample.txt` to
`CURRENT CONTENT DIFFERS`. Review still shows retained `ALPHA/beta/OMEGA`, while
the separate authorized current-file preview shows the new text. The partial
write's current and historical preview also open. Every tool card is asserted
visibly expanded; native/view identities and result counts are checked.

The initial full six-case/reload run passed **1/1**, zero skips. All six children
reported zero provider network requests. Read-only inspection after capture
recorded zero prompt/command sends, including after reload. Mutation capture
identities are saved before inspection; an incomplete capture is never
implicitly resent on a rerun.

## Cold restart failure and precise evidence

Stopped only the verified scratch Host PID **11568**, then launched a separate
Host PID **15440** with a new private log. Startup reaches the web server, but
adapter restoration fails and the fixture route returns **404**, not ready.
The restart opt-in fails that readiness assertion; no browser mutation follows.

The private activation log reports:

```text
SessionPersistenceCorruptionError: stored log is corrupt:
SessionFormatError: tool/call pi:1:basic-1-0 does not match one advertised tool call
```

Reading the real zstd display log (without modifying it) isolates the mismatch:

- `assistant/message`, sequence 7, advertises `write` with
  `{"path":"sample.txt","content":"alpha\nbeta\nomega\n"}` in both its stream
  and settled message.
- `tool/call`, sequence 8, uses the same call identity, but its arguments have
  been converted to `{"file_path":"<scratch-workspace>/sample.txt",...}`.

These are different serialized argument contracts. The live session/browser
accepted them, but the real persisted-log relationship validator rejects them
on cold restoration. The advertised-vs-settled adaptation is the concrete
repair target; no runtime fix or weakened validator is part of this check.
A source fix must first prove a fresh capture/restart, not silently rewrite this
already-invalid display log. Recovery/migration of existing affected logs is a
separate safety decision; canonical native history must not be replayed.

**All six native Pi transcript files remained byte-identical across this Host
restart.** This evidence is a display-log restoration failure, not proof of
native history loss. No pending reset, rebaseline, discard, automatic resend,
history rewrite or deletion was attempted.

## Local artifacts and replay

The scratch root retains `matrix-result.json` (`verified-reload`, exact six view
and native IDs), six `*-initial.png` screenshots, real native/display histories,
`native-before-restart.json`, `restart-advertised-tool-evidence.json` and both
Host private logs. `%TEMP%/pshermes-change-matrix-restart-red.log` records the
failing opt-in. Never publish private login URLs, cookies or raw private logs.

Set `PSHERMES_DSH_ENTRY` to installed dsh `lib/bin.js` and `PSHERMES_PI_CLI` to
pinned Pi `dist/bundle/cli.js`. Run `fixtures/pi-change-web.mjs setup`, then
`start <returned-root>` in a separate call. Recover the current private login
URL from that root's fresh owner log and authenticate a dedicated browser.
The helper's process launch is not a readiness assertion; verify its exact
fixture endpoint before executing any mutation.

Enable the browser test only with `PSHERMES_PI_CHANGE_BROWSER=1`,
`PSHERMES_CHANGE_FIXTURE_ROOT`, `PSHERMES_AGENT_BROWSER_ENTRY` and
`PSHERMES_BROWSER_SESSION`. A fresh root needs no precreated conversation.
`PSHERMES_CHANGE_VIEW` optionally supplies the exact preflight `basic` view
from the same scratch endpoint. After `stop <root>`, a separate `start <root>`
and re-authentication, add `PSHERMES_CHANGE_REPLAY=1` to require a different Host
PID and read-only replay. The existing captured root reproduces the readiness
failure without re-executing tools.

## Other checks and cleanup

Fresh default adapter/session/deletion suite: **302 total, 291 passed, 0 failed,
11 opt-in browser skips, 0 TODO**. This includes the new matrix only as a skip;
it is not a green cold-restart result. Both new JavaScript files pass
`node --check`, and `git diff --check` passes. Active LSP probes report no
errors but are inconclusive for both files, not confirmed clean.

The failed-startup scratch Host was stopped only after checking its recorded PID,
exact dsh `--profile matrix` command and ownership of its logged port. The named
automation browser was closed too. `cleanup.json` records that stop; all scratch
histories, screenshots and failure logs remain available. The live owner Host
and its ownership pointer were not changed.

## Remaining boundary after the local fix

The original cold-restart failure and the local fresh-capture fix are recorded
separately above. Neither default-suite skips nor the old one-creation-turn
report supersede the fresh six-case cold replay. The fix/fixtures/report remain
uncommitted and undeployed; old invalid display logs remain invalid, not silently
migrated. Fresh native aggregate, hostile races/custom-tool/permission composition,
crash-safe publication and independent review remain unverified. Issue #9 stays
open with its acceptance checklist unchanged.
