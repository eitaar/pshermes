# Pi change-presentation wiring checkpoint

## What is now implemented

- `src/pi-change-evidence.js` — evidence to native shapes: `nativeToolArgs`,
  `changeMeta` (3-line-context hunks, `create`/`update`), `turnChanges`
  (first-before/last-after, revert = zero), `failures`.
- `src/pi-change-extension.js` — loaded only in pshermes-owned Pi children
  (`pi-rpc.js` passes `--extension`). Captures inside the standard write/edit
  operations, bounded to the workspace, 1 MiB per side, 8 MiB per turn.
- `src/projection.js` / `src/pi-runtime.js` — `tool/result` now carries `meta`
  and write/edit calls are recorded with the native argument keys the stock
  client requires (`file_path`, `content`, `old_string`, `new_string`).
- `src/pi-changes-store.js` — bounded per-turn retention keyed by session and
  event sequence (8 MiB encoded cap; refuses rather than truncates).
- `src/pi-changes-service.js` — retains evidence under its `workspace/changes`
  event sequence, serves `summary`/`diff`, and delegates other sessions to the
  native observer. When the next sequence is unavailable, it currently appends
  before storing under the actual sequence; crash-safe publication is not proven.
- `src/changes-bridge.js` + `dsh-layer.yml` — the official observer is isolated
  into the named realm `pshermes-native-changes`; the bridge republishes it as
  `pshermesNativeChanges`; the adapter provides root `workspaceChanges`.

## Verified

- Unit/integration tests: package suite **201 tests, 195 pass, 0 fail, 6 skipped**
  (5 authenticated browser cases + the opt-in Pi question fixture).
- Real Host activation, `dsh --profile pshermes-poc --port 0 --no-open`:
  no "entries did not activate" warning; `/api/changes.summary` answers 404 for
  unknown evidence (not 500) and `/api/present.host` answers 200. The test Host
  was stopped afterwards.
- Two wiring defects found only by that real launch, both fixed: the bridge row
  needs the same `isolate` entry (otherwise it waits at root forever), and this
  Cordis has no optional inject, so the adapter reads the bridge with
  `ctx.get('pshermesNativeChanges')`.

## Remaining acceptance

- Live overwrite/edit/no-op and failure/limit presentation through the deployed
  browser path, beyond the one verified creation turn.
- A new native dsh turn's aggregate change summary through the installed bridge;
  historical native per-tool cards are covered below, not live Git recording.
- Custom-tool shadowing, permission composition and hostile-filesystem races
  beyond the isolated fixtures.
- Aggregate encoded RPC overflow with multiple bounded calls is now a confirmed
  blocker; the [production failure matrix](2026-10-26-pi-change-failure-matrix.md)
  records the passing cases and the explicitly unfinished whole-record boundary.
- Crash-safe publication when the real event sequence is not known beforehand.
- Sending a new turn in the restored verification view is not tested. Its false
  idle-recovery gate was subsequently fixed and readiness verified without a
  resend; see [idle restoration](2026-10-26-pi-idle-restore.md).

The live profile configures no Pi model route (`modelRoutes` is absent), so an
end-to-end turn needs either a temporary `--patch` overlay supplying one or a
route selected through the UI. No owner configuration was changed.

## End-to-end turn, and Host-restart replay

A real Pi turn now runs through the installed profile with a temporary `--patch`
overlay (a Pi `modelRoutes` entry for `zai-org/GLM-5.3-Flash`) and a disposable
workspace; no owner configuration was changed.

- The Pi child needs its own provider id. dsh calls it `river`, the Pi config
  calls it `custom-river-ai`; with dsh's id the runtime stays `unavailable`.
- The turn ran and wrote `note.txt`; the Pi transcript carried
  `details.pshermesChange` from the production observer.
- `/api/changes.summary` returned
  `{"turn":1,"files":[{"path":"note.txt","added":1,"deleted":0}],...}` and
  `/api/changes.diff` returned the applied hunk `+hello pi changes`.
- A **separate Host process** then served the same summary and diff for that
  session and sequence, i.e. the evidence is durable, not observer state.

Two defects were found only by this run and are fixed with regressions: the
per-turn collector never received the evidence (so nothing was announced), and a
Session that does not expose its event list needed the evidence re-keyed to the
real sequence.

## Authenticated browser and reload verification

Reopened the same retained Pi view without another model call:
`session-pshermes-pi-6a5d5dbe-ea87-4c1c-9bc4-ee63b44298ec`, summary seq 25.

- Expanded `Completed in ...`, then `Wrote files`, then the `Write` disclosure.
  The stock `[data-tool="write"]` card shows `note.txt`, `+1 -0` and a visible
  `[data-diff]` containing `hello pi changes`.
- The turn tail shows `Edited note.txt`, `+1` and `-0`.
- Clicking `View changes to note.txt` opens stock `Review · turn 1`: the retained
  historical hunk and `Created in this turn` are visible in the right pane.
- The separate current-file link opens the actual `note.txt` in the normal file
  viewer. It is not substituted for the historical diff.
- Reloading the page preserves the exact selected session, counts, tool diff and
  both preview actions. Summary route response is also checked against seq 25.
- Stopped only the positively identified test Host PID, launched another Host
  with a temporary model-route overlay, re-authenticated the same named browser
  session, and repeated both browser regressions successfully.
- The same Host still renders the existing native dsh conversation's per-tool
  `Edit index.html +1 -1` and `Write CONTEXT.md +8 -2` cards. That check is
  read-only; it is not a new native turn or proof of live aggregate delegation.
- Fetch instrumentation observed no `/api/session/prompt` or command-execute
  requests during the browser checks. No additional model turns were submitted.

Regression: `packages/pshermes-hermes-adapter/test/pi-change-browser.test.js`.
It uses an already-authenticated named browser and the existing verification
views; it does not create conversations, alter workspace contents or clear
recovery state. Enable it with `PSHERMES_AGENT_BROWSER_ENTRY`,
`PSHERMES_BROWSER_SESSION`, `PSHERMES_CHANGE_VIEW`, `PSHERMES_CHANGE_SEQ` and,
for the native historical-card case, `PSHERMES_NATIVE_CHANGE_VIEW`.

Focused browser result after the explicit Host restart: **2 passed, 0 failed,
0 skipped**, about 13.5 seconds. Adapter package suite with the installed dsh/Pi
opt-ins: **205 tests, 197 passed, 0 failed, 8 skipped**, about 24.4 seconds.
The eight skips are the five older authenticated-browser cases, these two new
cases (run separately above), and the opt-in Pi question browser fixture.
`node --check` and `git diff --check` pass. Active LSP checking of the new test
is unconfirmed on a silent recheck, not proof of cleanliness.

Local screenshots (no login tokens):

- `C:/Users/eitab/AppData/Local/Temp/pshermes-change-browser-MyKeyK/before-reload.png`
- `C:/Users/eitab/AppData/Local/Temp/pshermes-change-browser-MyKeyK/native-dsh.png`
- `C:/Users/eitab/AppData/Local/Temp/pshermes-change-browser-OioqlV/after-host-restart.png`

The last image shows the recovery gate observed at that checkpoint. A later
[idle-restoration fix](2026-10-26-pi-idle-restore.md) traced it to untouched Plan
Mode shutdown metadata: the original view then reported ready with the same
native identity and unchanged messages. No new prompt or screenshot was taken.
Do not interpret the historical browser proof as a completed sending,
interruption or full feature matrix.
